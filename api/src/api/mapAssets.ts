// SPDX-License-Identifier: Apache-2.0
/**
 * Map layer library: upload, processing status, survey links, and
 * presigned download-url grants.
 */

import {
  Action,
  effectiveRolesForMapAsset,
  ExistingMapAssetLink,
  ExistingMapAsset,
  GetMapAssetDownloadUrlResponse,
  GetMapAssetListQuerySchema,
  GetMapAssetListResponse,
  GetMapAssetResponse,
  INPUT_LIMITS,
  mapAssetUploadTooLargeMessage,
  MapAssetDetailsSchema,
  ListingPage,
  ListingSearch,
  PostMapAssetLinkInputSchema,
  resolveListLimit,
  resolveListStartKey,
  Resource,
  roleGrantsAction,
  toPaginatedList,
  userCanDoMapAssetAction,
  virtualRolesGrantedBy,
} from '@faims3/data-model';
import {randomUUID} from 'crypto';
import express, {NextFunction, Request, Response} from 'express';
import {mkdir, rm} from 'fs/promises';
import multer from 'multer';
import {tmpdir} from 'os';
import path from 'path';
import {z} from 'zod';
import {
  attachLinkCount,
  attachLinkCounts,
  createMapAsset,
  deleteMapAsset,
  getMapAsset,
  linkMapAsset,
  getMapAssetsPage,
  getProjectMapAssetsPage,
  listLinkedAssetIds,
  listLinkProjectIds,
  presignNormalizedAttachment,
  replaceMapAssetFiles,
  scheduleStoreOriginals,
  unlinkMapAsset,
  updateMapAssetDetails,
} from '../couchdb/mapAssets/store';
import {assertMapUploadDiskAvailable} from '../couchdb/mapAssets/diskSpace';
import {
  assertUploadCompanions,
  primaryUploadFile,
  safeUploadFilename,
  UploadedMapFile,
} from '../couchdb/mapAssets/uploadRules';
import {
  getProjectOwnedByTeamId,
  getProjectsAuthMetaByIds,
} from '../couchdb/notebooks';
import {assertTeamIdNotArchived} from '../couchdb/teams';
import * as Exceptions from '../exceptions';
import {
  inviteAuditFromRequest,
  logMapAssetProcessing,
  withMapAssetProcessingWait,
} from '../logging';
import {requireAuthenticationAPI, userCanDo, userCanDoAsync} from '../middleware';
import validate from '../middleware/validate';
import {resolveListSearch} from './listSearch';
import patch from '../utils/patchExpressAsync';

patch();

type MapUploadRequest = Request & {
  mapUploadDir?: string;
  mapUploadId?: string;
};

/** Temp directory multer wrote this request's files into. */
function requestUploadDir(req: Request): string | undefined {
  return (req as MapUploadRequest).mapUploadDir;
}

/** Correlation id shared by multer staging and abort cleanup. */
function requestUploadId(req: Request): string | undefined {
  return (req as MapUploadRequest).mapUploadId;
}

/** Best-effort removal of this request's multer temp directory. */
async function cleanupRequestUpload(req: Request): Promise<void> {
  const dir = requestUploadDir(req);
  if (!dir) {
    return;
  }
  await rm(dir, {recursive: true, force: true}).catch(() => undefined);
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, callback) => {
      const existing = requestUploadDir(req);
      if (existing) {
        callback(null, existing);
        return;
      }
      const uploadId = requestUploadId(req) ?? `req-${randomUUID()}`;
      const dir = path.join(tmpdir(), 'faims-map-uploads', uploadId);
      mkdir(dir, {recursive: true})
        .then(() => {
          (req as MapUploadRequest).mapUploadDir = dir;
          callback(null, dir);
        })
        .catch(error => callback(error, dir));
    },
    filename: (_req, file, callback) => {
      try {
        callback(null, safeUploadFilename(file.originalname));
      } catch (error) {
        callback(error as Error, '');
      }
    },
  }),
  limits: {
    fileSize: INPUT_LIMITS.MAP_ASSET_UPLOAD_MAX_BYTES,
    files: INPUT_LIMITS.MAP_ASSET_UPLOAD_MAX_FILES,
  },
});

/**
 * Map a multer rejection to an API exception so file-size and file-count
 * limits surface as 400s with the same copy as later validation.
 */
function multerUploadError(error: unknown): Error {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return new Exceptions.InvalidRequestException(
        mapAssetUploadTooLargeMessage()
      );
    }
    if (error.code === 'LIMIT_FILE_COUNT') {
      return new Exceptions.InvalidRequestException(
        `Choose at most ${INPUT_LIMITS.MAP_ASSET_UPLOAD_MAX_FILES} files.`
      );
    }
    return new Exceptions.InvalidRequestException(error.message);
  }
  return error instanceof Error ? error : new Error('Upload was not accepted.');
}

/**
 * Express middleware: refuse the upload when disk is tight, then stream
 * `files` through multer. Cleans up the temp directory on abort or error.
 */
function acceptMapAssetFiles(req: Request, res: Response, next: NextFunction) {
  const uploadId = `req-${randomUUID()}`;
  (req as MapUploadRequest).mapUploadId = uploadId;
  req.once('aborted', () => {
    logMapAssetProcessing({
      event: 'upload.receive',
      outcome: 'failure',
      uploadId,
      userId: req.user?.user_id,
      reason: 'client aborted the upload',
      ...inviteAuditFromRequest(req),
    });
    void cleanupRequestUpload(req);
  });
  void (async () => {
    try {
      await assertMapUploadDiskAvailable();
      await withMapAssetProcessingWait(
        {
          event: 'upload.receive',
          uploadId,
          userId: req.user?.user_id,
          ...inviteAuditFromRequest(req),
        },
        () =>
          new Promise<void>((resolve, reject) => {
            upload.array('files', INPUT_LIMITS.MAP_ASSET_UPLOAD_MAX_FILES)(
              req,
              res,
              (error: unknown) => {
                if (error) {
                  reject(multerUploadError(error));
                  return;
                }
                resolve();
              }
            );
          })
      );
      next();
    } catch (error) {
      await cleanupRequestUpload(req);
      next(error as Error);
    }
  })();
}

/** Count, names, and total bytes for upload audit logs. */
function uploadedFileSummary(files: UploadedMapFile[]): {
  fileCount: number;
  filenames: string[];
  byteSize: number;
  filename: string;
} {
  return {
    fileCount: files.length,
    filenames: files.map(file => file.filename),
    byteSize: files.reduce(
      (sum, file) => sum + (file.size ?? file.bytes?.length ?? 0),
      0
    ),
    filename: files[0]?.filename ?? '',
  };
}

export const api: express.Router = express.Router();

/** Authenticated user, or 401 when the middleware left `req.user` unset. */
function requireUser(req: express.Request) {
  if (!req.user) {
    throw new Exceptions.UnauthorizedException();
  }
  return req.user;
}

/**
 * True when the user may create a layer. A `teamId` requires
 * {@link Action.CREATE_MAP_ASSET_IN_TEAM} on that team. Creating outside a
 * team requires {@link Action.CREATE_MAP_ASSET_OUTSIDE_TEAM} (Super User).
 */
function canUpload(user: Express.User, teamId?: string): boolean {
  if (teamId) {
    return userCanDo({
      user,
      action: Action.CREATE_MAP_ASSET_IN_TEAM,
      resourceId: teamId,
    });
  }
  return userCanDo({user, action: Action.CREATE_MAP_ASSET_OUTSIDE_TEAM});
}

type LinkedProjectRef = {projectId: string; ownedByTeamId?: string};

async function resolveLinkedProjects(
  user: Express.User,
  linkedProjectIds?: string[]
): Promise<LinkedProjectRef[] | undefined> {
  if (!linkedProjectIds || linkedProjectIds.length === 0) {
    return undefined;
  }
  if (user.teamRoles.length === 0) {
    return linkedProjectIds.map(projectId => ({projectId}));
  }
  const metaById = await getProjectsAuthMetaByIds(linkedProjectIds);
  return linkedProjectIds.map(projectId => ({
    projectId,
    ownedByTeamId: metaById.get(projectId)?.ownedByTeamId,
  }));
}

/**
 * Run a lazy map-asset auth check against this user, the asset, and optional
 * linked surveys that grant read access.
 */
function authorizeAsset(
  user: Express.User,
  asset: {createdBy: string; ownedByTeamId?: string; _id: string},
  action: Action,
  linkedProjects?: LinkedProjectRef[]
): boolean {
  return userCanDoMapAssetAction({
    user,
    action,
    asset,
    linkedProjects,
  });
}

function teamRoleGrantsMapAssetAction(
  user: Express.User,
  teamId: string,
  action: Action
): boolean {
  if (roleGrantsAction({roles: user.globalRoles, action})) {
    return true;
  }
  return user.teamRoles.some(
    tr =>
      tr.resourceId === teamId &&
      roleGrantsAction({
        roles: virtualRolesGrantedBy({
          role: tr.role,
          resourceType: Resource.MAP_ASSET,
        }),
        action,
      })
  );
}

/**
 * One page of team-owned layers from the Couch `assetsByTeam` view, newest
 * `updatedAt` first.
 */
export async function listReadableTeamMapAssetsPage(
  user: Express.User,
  teamId: string,
  {
    search,
    limit,
    startKey,
  }: {search?: ListingSearch; limit: number; startKey?: string}
): Promise<GetMapAssetListResponse> {
  const teamGrantsRead = teamRoleGrantsMapAssetAction(
    user,
    teamId,
    Action.READ_MAP_ASSET
  );
  return mapAssetListResponse(
    user,
    await getMapAssetsPage({
      teamId,
      search,
      limit,
      startKey,
      canRead: teamGrantsRead
        ? undefined
        : asset => authorizeAsset(user, asset, Action.READ_MAP_ASSET),
    })
  );
}

/** Page of assets as the list response body, with linked-survey counts and effectiveRoles. */
async function mapAssetListResponse(
  user: Express.User,
  page: ListingPage<ExistingMapAsset>,
  linkedProjects?: LinkedProjectRef[]
): Promise<GetMapAssetListResponse> {
  const withCounts = await attachLinkCounts(page.items);
  return toPaginatedList(
    {
      ...page,
      items: withCounts.map(asset => ({
        ...asset,
        effectiveRoles: effectiveRolesForMapAsset({
          user,
          asset,
          linkedProjects,
        }),
      })),
    },
    'assets'
  );
}

/** True when the user may view the layer, including via a survey link. */
async function canReadAsset(
  user: Express.User,
  asset: {createdBy: string; ownedByTeamId?: string; _id: string}
): Promise<boolean> {
  if (authorizeAsset(user, asset, Action.READ_MAP_ASSET)) {
    return true;
  }
  const linkedProjectIds = await listLinkProjectIds(asset._id);
  const linkedProjects = await resolveLinkedProjects(user, linkedProjectIds);
  return authorizeAsset(user, asset, Action.READ_MAP_ASSET, linkedProjects);
}

/** True when the user may change survey details (used to link/unlink layers). */
async function canAdministerProject(
  user: Express.User,
  projectId: string
): Promise<boolean> {
  return await userCanDoAsync({
    user,
    action: Action.UPDATE_PROJECT_DETAILS,
    resourceId: projectId,
  });
}

/** Validate name/description against {@link MapAssetDetailsSchema}. */
function parseDetails(
  name: string,
  description: string
): {
  name: string;
  description: string;
} {
  const parsed = MapAssetDetailsSchema.safeParse({name, description});
  if (!parsed.success) {
    throw new Exceptions.InvalidRequestException(
      parsed.error.issues[0]?.message ?? 'Map layer details are not valid.'
    );
  }
  return parsed.data;
}

/**
 * Multer files from the request, after count and total-size checks.
 * Throws 400 when the field is empty or a filename is not safe.
 */
function filesFromRequest(req: express.Request): UploadedMapFile[] {
  const uploaded = req.files;
  const list = Array.isArray(uploaded) ? uploaded : [];
  if (list.length === 0) {
    throw new Exceptions.InvalidRequestException(
      'Choose a map file to upload.'
    );
  }
  if (list.length > INPUT_LIMITS.MAP_ASSET_UPLOAD_MAX_FILES) {
    throw new Exceptions.InvalidRequestException(
      `Choose at most ${INPUT_LIMITS.MAP_ASSET_UPLOAD_MAX_FILES} files.`
    );
  }
  const total = list.reduce((sum, file) => sum + file.size, 0);
  if (total > INPUT_LIMITS.MAP_ASSET_UPLOAD_MAX_BYTES) {
    throw new Exceptions.InvalidRequestException(
      mapAssetUploadTooLargeMessage()
    );
  }
  try {
    return list.map(file => ({
      filename: safeUploadFilename(file.originalname),
      diskPath: file.path,
      size: file.size,
    }));
  } catch (error) {
    throw new Exceptions.InvalidRequestException(
      error instanceof Error ? error.message : 'Upload was not accepted.'
    );
  }
}

/**
 * Confirm companions and a primary file are present. Maps upload-rule
 * errors onto 400 responses.
 */
function assertFiles(files: UploadedMapFile[]): UploadedMapFile[] {
  try {
    assertUploadCompanions(files);
    primaryUploadFile(files);
  } catch (error) {
    throw new Exceptions.InvalidRequestException(
      error instanceof Error ? error.message : 'Upload was not accepted.'
    );
  }
  return files;
}

/**
 * GET list map layers — one page, newest `updatedAt` first. Cursor
 * pagination (`limit`, `startKey`, `nextStartKey`); omitting `limit` returns
 * the default page, never the whole library.
 *
 * `projectId` lists the layers linked to a survey (newest link first),
 * `teamId` lists a team's layers, and neither lists every layer the caller
 * can read. `linkableToProjectId` narrows that library list to ready layers
 * not yet linked to the survey.
 *
 * `q` searches the team's layers or the library (with or without
 * `linkableToProjectId`) by name and pages in word order. It is refused
 * with `projectId`: a survey's linked layers are not searchable.
 */
api.get(
  '/',
  requireAuthenticationAPI,
  validate({query: GetMapAssetListQuerySchema}),
  async (req, res: Response<GetMapAssetListResponse>) => {
    const user = requireUser(req);
    if (!userCanDo({user, action: Action.LIST_MAP_ASSETS})) {
      throw new Exceptions.UnauthorizedException();
    }
    const {teamId, projectId, linkableToProjectId} = req.query;
    const limit = resolveListLimit(req.query.limit);
    const startKey = resolveListStartKey(req.query.startKey);
    const search = resolveListSearch(req.query.q, {
      unavailable: projectId
        ? 'q cannot be combined with projectId.'
        : undefined,
    });

    if (projectId) {
      const ownedByTeamId =
        user.teamRoles.length > 0
          ? await getProjectOwnedByTeamId(projectId)
          : undefined;
      if (
        !userCanDo({
          user,
          action: Action.READ_PROJECT_METADATA,
          resourceId: projectId,
          ownedByTeamId,
        })
      ) {
        throw new Exceptions.UnauthorizedException();
      }
      const linkedProjects: LinkedProjectRef[] = [{projectId, ownedByTeamId}];
      res.json(
        await mapAssetListResponse(
          user,
          await getProjectMapAssetsPage({
            projectId,
            limit,
            startKey,
            canRead: asset =>
              authorizeAsset(
                user,
                asset,
                Action.READ_MAP_ASSET,
                linkedProjects
              ),
          }),
          linkedProjects
        )
      );
      return;
    }

    if (teamId) {
      if (
        !userCanDo({
          user,
          action: Action.VIEW_TEAM_DETAILS,
          resourceId: teamId,
        })
      ) {
        throw new Exceptions.UnauthorizedException();
      }
      res.json(
        await listReadableTeamMapAssetsPage(user, teamId, {
          search,
          limit,
          startKey,
        })
      );
      return;
    }

    // Layers already linked to the survey named by `linkableToProjectId`.
    // Which layers a survey links is survey metadata, so the caller must be
    // able to read the survey.
    let alreadyLinked: Set<string> | undefined;
    if (linkableToProjectId) {
      if (
        !(await userCanDoAsync({
          user,
          action: Action.READ_PROJECT_METADATA,
          resourceId: linkableToProjectId,
        }))
      ) {
        throw new Exceptions.UnauthorizedException();
      }
      alreadyLinked = await listLinkedAssetIds(linkableToProjectId);
    }

    // Library: walk every layer newest first and keep the ones this caller
    // can read. A global reader keeps every row; anyone else fills the page
    // with their own and their teams' layers inside the scan cap.
    const readsAll = roleGrantsAction({
      roles: user.globalRoles,
      action: Action.READ_MAP_ASSET,
    });
    const canRead = (asset: ExistingMapAsset) =>
      readsAll || authorizeAsset(user, asset, Action.READ_MAP_ASSET);
    const linked = alreadyLinked;
    res.json(
      await mapAssetListResponse(
        user,
        await getMapAssetsPage({
          search,
          limit,
          startKey,
          canRead: linked
            ? asset =>
                asset.status === 'ready' &&
                !linked.has(asset._id) &&
                canRead(asset)
            : readsAll
              ? undefined
              : canRead,
        })
      )
    );
  }
);

api.post(
  '/',
  requireAuthenticationAPI,
  acceptMapAssetFiles,
  async (req, res: Response<GetMapAssetResponse>) => {
    try {
      const user = requireUser(req);
      const name =
        typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const description =
        typeof req.body?.description === 'string' ? req.body.description : '';
      const teamIdRaw =
        typeof req.body?.teamId === 'string' &&
        req.body.teamId.trim().length > 0
          ? req.body.teamId.trim()
          : undefined;
      if (
        teamIdRaw !== undefined &&
        teamIdRaw.length > INPUT_LIMITS.ID_MAX_LENGTH
      ) {
        throw new Exceptions.InvalidRequestException('Team is not valid.');
      }
      const teamId = teamIdRaw;
      await assertTeamIdNotArchived(teamId);
      const details = parseDetails(name, description);
      if (!canUpload(user, teamId)) {
        throw new Exceptions.UnauthorizedException(
          'You do not have permission to upload a map layer here.'
        );
      }
      const files = assertFiles(filesFromRequest(req));
      const primary = primaryUploadFile(files);
      const summary = uploadedFileSummary(files);
      logMapAssetProcessing({
        event: 'upload.accept',
        outcome: 'started',
        uploadId: requestUploadId(req),
        userId: user.user_id,
        teamId,
        method: 'POST',
        filename: primary.filename,
        fileCount: summary.fileCount,
        filenames: summary.filenames,
        byteSize: summary.byteSize,
        ...inviteAuditFromRequest(req),
      });
      const asset = await createMapAsset({
        name: details.name,
        description: details.description,
        ownedByTeamId: teamId,
        createdBy: user.user_id,
        files,
        primaryFilename: primary.filename,
      });
      logMapAssetProcessing({
        event: 'upload.accept',
        outcome: 'success',
        assetId: asset._id,
        uploadId: requestUploadId(req),
        userId: user.user_id,
        teamId,
        method: 'POST',
        filename: primary.filename,
        fileCount: summary.fileCount,
        byteSize: summary.byteSize,
        ...inviteAuditFromRequest(req),
      });
      res.status(201).json({
        ...asset,
        linkCount: 0,
        effectiveRoles: effectiveRolesForMapAsset({user, asset}),
      });
      scheduleStoreOriginals(asset._id);
    } catch (error) {
      logMapAssetProcessing({
        event: 'upload.accept',
        outcome: 'failure',
        uploadId: requestUploadId(req),
        userId: req.user?.user_id,
        method: 'POST',
        reason: error instanceof Error ? error.message : String(error),
        ...inviteAuditFromRequest(req),
      });
      await cleanupRequestUpload(req);
      throw error;
    }
  }
);

api.get(
  '/:id/download-url',
  requireAuthenticationAPI,
  validate({params: z.object({id: z.string()})}),
  async (req, res: Response<GetMapAssetDownloadUrlResponse>) => {
    const user = requireUser(req);
    const asset = await getMapAsset(req.params.id);
    if (!(await canReadAsset(user, asset))) {
      throw new Exceptions.UnauthorizedException();
    }
    res.json(await presignNormalizedAttachment(asset._id));
  }
);

api.get(
  '/:id',
  requireAuthenticationAPI,
  validate({params: z.object({id: z.string()})}),
  async (req, res: Response<GetMapAssetResponse>) => {
    const user = requireUser(req);
    const asset = await getMapAsset(req.params.id);
    const linkedProjectIds = await listLinkProjectIds(asset._id);
    const linkedProjects = await resolveLinkedProjects(user, linkedProjectIds);
    if (
      !authorizeAsset(user, asset, Action.READ_MAP_ASSET, linkedProjects)
    ) {
      throw new Exceptions.UnauthorizedException();
    }
    res.json({
      ...asset,
      linkCount: linkedProjectIds.length,
      effectiveRoles: effectiveRolesForMapAsset({user, asset, linkedProjects}),
    });
  }
);

api.patch(
  '/:id',
  requireAuthenticationAPI,
  validate({
    params: z.object({id: z.string()}),
    body: MapAssetDetailsSchema,
  }),
  async (req, res: Response<GetMapAssetResponse>) => {
    const user = requireUser(req);
    const asset = await getMapAsset(req.params.id);
    if (!authorizeAsset(user, asset, Action.UPDATE_MAP_ASSET_DETAILS)) {
      throw new Exceptions.UnauthorizedException();
    }
    const updated = await updateMapAssetDetails({
      assetId: asset._id,
      name: req.body.name,
      description: req.body.description,
    });
    const withCount = await attachLinkCount(updated);
    res.json({
      ...withCount,
      effectiveRoles: effectiveRolesForMapAsset({user, asset: updated}),
    });
  }
);

api.put(
  '/:id',
  requireAuthenticationAPI,
  acceptMapAssetFiles,
  async (req, res: Response<GetMapAssetResponse>) => {
    try {
      const user = requireUser(req);
      const asset = await getMapAsset(req.params.id);
      if (!authorizeAsset(user, asset, Action.UPDATE_MAP_ASSET_FILES)) {
        throw new Exceptions.UnauthorizedException();
      }
      const files = assertFiles(filesFromRequest(req));
      const primary = primaryUploadFile(files);
      const summary = uploadedFileSummary(files);
      logMapAssetProcessing({
        event: 'upload.accept',
        outcome: 'started',
        assetId: asset._id,
        uploadId: requestUploadId(req),
        userId: user.user_id,
        teamId: asset.ownedByTeamId,
        method: 'PUT',
        filename: primary.filename,
        fileCount: summary.fileCount,
        filenames: summary.filenames,
        byteSize: summary.byteSize,
        ...inviteAuditFromRequest(req),
      });
      const replaced = await replaceMapAssetFiles({
        assetId: asset._id,
        files,
        primaryFilename: primary.filename,
      });
      logMapAssetProcessing({
        event: 'upload.accept',
        outcome: 'success',
        assetId: replaced._id,
        uploadId: requestUploadId(req),
        userId: user.user_id,
        teamId: asset.ownedByTeamId,
        method: 'PUT',
        filename: primary.filename,
        fileCount: summary.fileCount,
        byteSize: summary.byteSize,
        ...inviteAuditFromRequest(req),
      });
      const withCount = await attachLinkCount(replaced);
      res.json({
        ...withCount,
        effectiveRoles: effectiveRolesForMapAsset({user, asset: replaced}),
      });
      scheduleStoreOriginals(replaced._id);
    } catch (error) {
      logMapAssetProcessing({
        event: 'upload.accept',
        outcome: 'failure',
        assetId: req.params.id,
        uploadId: requestUploadId(req),
        userId: req.user?.user_id,
        method: 'PUT',
        reason: error instanceof Error ? error.message : String(error),
        ...inviteAuditFromRequest(req),
      });
      await cleanupRequestUpload(req);
      throw error;
    }
  }
);

api.delete(
  '/:id',
  requireAuthenticationAPI,
  validate({params: z.object({id: z.string()})}),
  async (req, res) => {
    const user = requireUser(req);
    const asset = await getMapAsset(req.params.id);
    if (!authorizeAsset(user, asset, Action.DELETE_MAP_ASSET)) {
      throw new Exceptions.UnauthorizedException();
    }
    await deleteMapAsset(asset._id);
    res.status(204).send();
  }
);

api.get(
  '/:id/links',
  requireAuthenticationAPI,
  validate({params: z.object({id: z.string()})}),
  async (req, res: Response<{projectIds: string[]}>) => {
    const user = requireUser(req);
    const asset = await getMapAsset(req.params.id);
    // Survey-link read is download-only. The full link list is library
    // access (owner, team, or global), not a layer seen on one survey.
    if (!authorizeAsset(user, asset, Action.READ_MAP_ASSET)) {
      throw new Exceptions.UnauthorizedException();
    }
    const projectIds = await listLinkProjectIds(asset._id);
    res.json({projectIds});
  }
);

api.post(
  '/:id/links',
  requireAuthenticationAPI,
  validate({
    params: z.object({id: z.string()}),
    body: PostMapAssetLinkInputSchema,
  }),
  async (req, res: Response<ExistingMapAssetLink>) => {
    const user = requireUser(req);
    const asset = await getMapAsset(req.params.id);
    // Survey-link read is download-only. Linking is from the caller's library
    // (owner, team, or global), not a layer they only see on another survey.
    if (!authorizeAsset(user, asset, Action.READ_MAP_ASSET)) {
      throw new Exceptions.UnauthorizedException(
        'You can only link layers from your library.'
      );
    }
    if (!(await canAdministerProject(user, req.body.projectId))) {
      throw new Exceptions.UnauthorizedException(
        'You do not have permission to add layers to this survey.'
      );
    }
    const link = await linkMapAsset({
      assetId: asset._id,
      projectId: req.body.projectId,
      linkedBy: user.user_id,
    });
    res.status(201).json(link);
  }
);

api.delete(
  '/:id/links/:projectId',
  requireAuthenticationAPI,
  validate({params: z.object({id: z.string(), projectId: z.string()})}),
  async (req, res) => {
    const user = requireUser(req);
    if (!(await canAdministerProject(user, req.params.projectId))) {
      throw new Exceptions.UnauthorizedException();
    }
    await unlinkMapAsset({
      assetId: req.params.id,
      projectId: req.params.projectId,
    });
    res.status(204).send();
  }
);
