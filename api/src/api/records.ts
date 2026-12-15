// SPDX-License-Identifier: Apache-2.0

/*
 * Stateless REST handlers for notebook record data, mounted at
 * `/api/notebooks/:id/records`.
 * Read routes are always registered: GET `…/metadata` (paginated, permission-filtered
 * metadata), GET `…/hydrated` (paginated metadata plus field values), and GET
 * `…/:recordId` (full form data). Mutation routes (POST create, POST
 * fork revision, PUT update, DELETE soft-delete) are compiled in but only registered
 * when {@link ENABLE_RECORDS_CRUD_MUTATIONS} is true.
 */

import {
  Action,
  DatabaseInterface,
  DataDocument,
  DataEngine,
  DeleteRecordQuerySchema,
  DocumentNotFoundError,
  GetListHydratedRecordsQuerySchema,
  GetListHydratedRecordsResponse,
  GetListRecordsQuerySchema,
  GetListRecordsResponse,
  GetRecordQuerySchema,
  GetRecordResponse,
  LIST_LIMIT_MAX,
  MalformedParentsError,
  newFormRecordSchema,
  NoHeadsError,
  PatchUpdateRecordInputSchema,
  PatchUpdateRecordResponse,
  PostCreateRecordInputSchema,
  PostCreateRecordResponse,
  PostCreateRevisionInputSchema,
  PostCreateRevisionResponse,
  RecordConflictError,
  RecordDeletedError,
  resolveListLimit,
  RevisionMismatchError,
  setRecordAsDeleted,
} from '@faims3/data-model';
import express, {Response} from 'express';
import {z} from 'zod';
import validate from '../middleware/validate';
import {config} from '../buildconfig';
import {getDataDb} from '../couchdb';
import {
  getCompiledUiSpecModel,
  getProjectOwnedByTeamId,
} from '../couchdb/notebooks';
import * as Exceptions from '../exceptions';
import {isAllowedToMiddleware, requireAuthenticationAPI} from '../middleware';
import {canDeleteRecord, canEditRecord, canReadRecord} from '../recordAuth';
import {parseUpdatedTimeFilterFromQuery} from './updatedTimeQuery';

/**
 * When `true`, registers mutation routes: POST `/` (create), POST `/:recordId/revisions` (fork),
 * PUT `/:recordId` (update), and DELETE `/:recordId` (soft-delete).
 * When `false`, only read routes are registered (GET `/metadata`, GET `/hydrated`, GET `/:recordId`).
 */
export const ENABLE_RECORDS_CRUD_MUTATIONS = false;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Notebook (project) id from the path. The router uses `mergeParams: true`, so
 * `id` comes from the parent `/api/notebooks/:id` mount.
 */
function projectIdFromReq(req: express.Request): string {
  const id = req.params.id;
  if (!id) {
    throw new Exceptions.InvalidRequestException('Missing project id');
  }
  return id;
}

/**
 * Translates data-model layer errors into HTTP-oriented API exceptions.
 * Callers that must surface 403 before this mapping should rethrow
 * {@link Exceptions.ForbiddenException} themselves (see get/update/delete handlers).
 * Any unrecognized error is rethrown unchanged.
 */
function mapDataModelError(err: unknown): never {
  if (err instanceof RecordDeletedError) {
    throw new Exceptions.InvalidRequestException(err.message);
  }
  if (err instanceof DocumentNotFoundError) {
    throw new Exceptions.ItemNotFoundException(err.message);
  }
  if (err instanceof RecordConflictError) {
    throw new Exceptions.ConflictException(
      `Record conflict: ${err.message}. Specify revisionId to resolve.`
    );
  }
  if (err instanceof NoHeadsError) {
    throw new Exceptions.InvalidRequestException(err.message);
  }
  if (err instanceof RevisionMismatchError) {
    throw new Exceptions.InvalidRequestException(err.message);
  }
  if (err instanceof MalformedParentsError) {
    throw new Exceptions.InvalidRequestException(err.message);
  }
  throw err;
}

// ---------------------------------------------------------------------------
// Router (mount at /:id/records so req.params.id = projectId)
// ---------------------------------------------------------------------------

export const recordsRouter: express.Router = express.Router({
  mergeParams: true,
});

if (ENABLE_RECORDS_CRUD_MUTATIONS) {
  /**
   * POST /api/notebooks/:id/records — create a new record and its first revision.
   * Body validated by {@link PostCreateRecordInputSchema}; `createdBy` defaults to the token user.
   */
  recordsRouter.post(
    '/',
    requireAuthenticationAPI,
    isAllowedToMiddleware({
      action: Action.CREATE_PROJECT_RECORD,
      getResourceId: req => req.params.id,
    }),
    validate({
      params: z.object({id: z.string().min(1)}),
      body: PostCreateRecordInputSchema,
    }),
    async (req, res: Response<PostCreateRecordResponse>) => {
      if (!req.user) throw new Exceptions.UnauthorizedException();
      const projectId = projectIdFromReq(req);
      const createdBy = req.body.createdBy ?? req.user.user_id;

      try {
        const dataDb = await getDataDb(projectId);
        const uiSpec = await getCompiledUiSpecModel(projectId);
        const engine = new DataEngine({
          dataDb: dataDb as unknown as DatabaseInterface<DataDocument>,
          uiSpec,
        });

        const validated = newFormRecordSchema.parse({
          formId: req.body.formId,
          createdBy,
          relationship: req.body.relationship,
        });
        const {record, revision} = await engine.form.createRecord(validated);
        res.status(201).json({
          recordId: record._id,
          revisionId: revision._id,
        });
      } catch (err) {
        mapDataModelError(err);
      }
    }
  );
}

/**
 * GET /api/notebooks/:id/records/metadata - List record metadata (permission-filtered).
 * Kept off GET /records so the legacy full export JSON handler on the notebooks router still runs.
 */
recordsRouter.get(
  '/metadata',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.READ_MY_PROJECT_RECORDS,
    getResourceId: req => req.params.id,
  }),
  validate({
    params: z.object({id: z.string().min(1)}),
    query: GetListRecordsQuerySchema,
  }),
  async (req, res: Response<GetListRecordsResponse>) => {
    if (!req.user) throw new Exceptions.UnauthorizedException();
    const projectId = projectIdFromReq(req);
    // Omitted or any value other than the string "false" keeps deleted records out.
    const filterDeleted = req.query.filterDeleted === 'false' ? false : true;
    const {formId, limit, startKey} = req.query;
    const updatedFilter = parseUpdatedTimeFilterFromQuery(req.query);
    // Always paginated: an omitted `limit` is one default page, never a dump.
    const limitNum = Math.min(LIST_LIMIT_MAX, resolveListLimit(limit));

    try {
      const dataDb = await getDataDb(projectId);
      const uiSpec = await getCompiledUiSpecModel(projectId);
      const engine = new DataEngine({
        dataDb: dataDb as unknown as DatabaseInterface<DataDocument>,
        uiSpec,
      });

      const ownedByTeamId =
        req.user.teamRoles.length > 0
          ? await getProjectOwnedByTeamId(projectId)
          : undefined;
      const result = await engine.query.listMinimalRecordMetadata({
        projectId,
        filterDeleted,
        filterFunction: rec =>
          canReadRecord({
            user: req.user!,
            projectId,
            ownedByTeamId,
            createdBy: rec.createdBy,
          }),
        limit: limitNum,
        startKey,
        formId,
        ...updatedFilter,
      });

      const records = result.records.map(r => ({
        ...r,
        // convert dates to ISO strings
        created: r.created.toISOString(),
        updated: r.updated.toISOString(),
      }));
      res.json({
        records,
        ...(result.nextStartKey !== undefined
          ? {nextStartKey: result.nextStartKey}
          : {}),
      });
    } catch (err) {
      mapDataModelError(err);
    }
  }
);

/**
 * GET /api/notebooks/:id/records/hydrated — paginated metadata stubs plus
 * hydrated form data (`data[fieldId] = { data, annotation?, attachments? }`).
 *
 * Same auth and listing semantics as GET `/metadata` (`READ_MY_PROJECT_RECORDS`
 * at the project gate, then `canReadRecord` per row). Not `EXPORT_PROJECT_DATA`
 * and not the legacy unpaginated dump on GET `/records/`.
 *
 * Registered before `/:recordId` so Express does not treat `hydrated` as an id.
 *
 * A failed hydrate omits that row (does not 500 the page) and lists
 * `{recordId, revisionId}` in optional `errors`. `nextStartKey` still
 * comes from the metadata listing. Time-window cursors are JSON
 * `[updatedMs, recordId]` — same as metadata.
 */
recordsRouter.get(
  '/hydrated',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.READ_MY_PROJECT_RECORDS,
    getResourceId: req => req.params.id,
  }),
  validate({
    params: z.object({id: z.string().min(1)}),
    query: GetListHydratedRecordsQuerySchema,
  }),
  async (req, res: Response<GetListHydratedRecordsResponse>) => {
    if (!req.user) throw new Exceptions.UnauthorizedException();
    const projectId = projectIdFromReq(req);
    const filterDeleted = req.query.filterDeleted === 'false' ? false : true;
    const {formId, limit, startKey} = req.query;
    const updatedFilter = parseUpdatedTimeFilterFromQuery(req.query);
    const pageLimit = config.recordsHydratedPageLimit;
    const rawLimit =
      limit !== undefined && limit !== '' ? parseInt(limit, 10) : NaN;
    if (Number.isFinite(rawLimit) && rawLimit > pageLimit) {
      throw new Exceptions.InvalidRequestException(
        `limit must be between 1 and ${pageLimit}`
      );
    }
    const limitNum =
      Number.isFinite(rawLimit) && rawLimit >= 1 ? rawLimit : pageLimit;

    try {
      const dataDb = await getDataDb(projectId);
      const uiSpec = await getCompiledUiSpecModel(projectId);
      const engine = new DataEngine({
        dataDb: dataDb as unknown as DatabaseInterface<DataDocument>,
        uiSpec,
      });

      const ownedByTeamId =
        req.user.teamRoles.length > 0
          ? await getProjectOwnedByTeamId(projectId)
          : undefined;
      const result = await engine.form.listHydratedRecords({
        projectId,
        filterDeleted,
        filterFunction: rec =>
          canReadRecord({
            user: req.user!,
            projectId,
            ownedByTeamId,
            createdBy: rec.createdBy,
          }),
        limit: limitNum,
        startKey,
        formId,
        ...updatedFilter,
      });

      const records = result.records.map(r => ({
        ...r,
        created: r.created.toISOString(),
        updated: r.updated.toISOString(),
      }));
      res.json({
        records,
        ...(result.nextStartKey !== undefined
          ? {nextStartKey: result.nextStartKey}
          : {}),
        ...(result.errors !== undefined && result.errors.length > 0
          ? {errors: result.errors}
          : {}),
      });
    } catch (err) {
      mapDataModelError(err);
    }
  }
);

if (ENABLE_RECORDS_CRUD_MUTATIONS) {
  /**
   * POST /api/notebooks/:id/records/:recordId/revisions
   * Fork a new head revision from an existing revision (same as FormOperations.createRevision).
   */
  recordsRouter.post(
    '/:recordId/revisions',
    requireAuthenticationAPI,
    isAllowedToMiddleware({
      action: Action.EDIT_MY_PROJECT_RECORDS,
      getResourceId: req => req.params.id,
    }),
    validate({
      params: z.object({id: z.string().min(1), recordId: z.string().min(1)}),
      body: PostCreateRevisionInputSchema,
    }),
    async (req, res: Response<PostCreateRevisionResponse>) => {
      if (!req.user) throw new Exceptions.UnauthorizedException();
      const projectId = projectIdFromReq(req);
      const {recordId} = req.params;
      const createdBy = req.body.createdBy ?? req.user.user_id;

      try {
        const dataDb = await getDataDb(projectId);
        const uiSpec = await getCompiledUiSpecModel(projectId);
        const engine = new DataEngine({
          dataDb: dataDb as unknown as DatabaseInterface<DataDocument>,
          uiSpec,
        });

        const ownedByTeamId =
          req.user.teamRoles.length > 0
            ? await getProjectOwnedByTeamId(projectId)
            : undefined;
        const record = await engine.core.getRecord(recordId);
        if (
          !canEditRecord({
            user: req.user,
            projectId,
            ownedByTeamId,
            createdBy: record.created_by,
          })
        ) {
          throw new Exceptions.ForbiddenException(
            'You do not have permission to edit this record.'
          );
        }

        const revision = await engine.form.createRevision({
          recordId,
          revisionId: req.body.revisionId,
          createdBy,
        });
        res.status(201).json({revisionId: revision._id});
      } catch (err) {
        if (err instanceof Exceptions.ForbiddenException) throw err;
        mapDataModelError(err);
      }
    }
  );
}

/**
 * GET /api/notebooks/:id/records/:recordId — full form data for one record.
 * Optional `revisionId` pins a specific revision; otherwise the engine resolves the head.
 * Record-level read permission is enforced after loading the record stub.
 */
recordsRouter.get(
  '/:recordId',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.READ_MY_PROJECT_RECORDS,
    getResourceId: req => req.params.id,
  }),
  validate({
    params: z.object({id: z.string().min(1), recordId: z.string().min(1)}),
    query: GetRecordQuerySchema,
  }),
  async (req, res: Response<GetRecordResponse>) => {
    if (!req.user) throw new Exceptions.UnauthorizedException();
    const projectId = projectIdFromReq(req);
    const {recordId} = req.params;
    const revisionId = req.query.revisionId;

    try {
      const dataDb = await getDataDb(projectId);
      const uiSpec = await getCompiledUiSpecModel(projectId);
      const engine = new DataEngine({
        dataDb: dataDb as unknown as DatabaseInterface<DataDocument>,
        uiSpec,
      });

      const ownedByTeamId =
        req.user.teamRoles.length > 0
          ? await getProjectOwnedByTeamId(projectId)
          : undefined;
      const record = await engine.core.getRecord(recordId);
      if (
        !canReadRecord({
          user: req.user,
          projectId,
          ownedByTeamId,
          createdBy: record.created_by,
        })
      ) {
        throw new Exceptions.ForbiddenException(
          'You do not have permission to read this record.'
        );
      }

      // If the chosen revision has multiple parent heads, pick one deterministically
      // instead of failing the request — appropriate for a read-only JSON API.
      const formData = await engine.form.getExistingFormData({
        recordId,
        revisionId,
        config: {conflictBehaviour: 'pickFirst'},
      });

      res.json(formData);
    } catch (err) {
      if (err instanceof Exceptions.ForbiddenException) throw err;
      mapDataModelError(err);
    }
  }
);

if (ENABLE_RECORDS_CRUD_MUTATIONS) {
  /**
   * PUT /api/notebooks/:id/records/:recordId — update via a new revision (AVP patch).
   * Body validated by {@link PatchUpdateRecordInputSchema}; `mode` defaults to `"parent"`.
   */
  recordsRouter.put(
    '/:recordId',
    requireAuthenticationAPI,
    isAllowedToMiddleware({
      action: Action.EDIT_MY_PROJECT_RECORDS,
      getResourceId: req => req.params.id,
    }),
    validate({
      params: z.object({id: z.string().min(1), recordId: z.string().min(1)}),
      body: PatchUpdateRecordInputSchema,
    }),
    async (req, res: Response<PatchUpdateRecordResponse>) => {
      if (!req.user) throw new Exceptions.UnauthorizedException();
      const projectId = projectIdFromReq(req);
      const {recordId} = req.params;

      try {
        const dataDb = await getDataDb(projectId);
        const uiSpec = await getCompiledUiSpecModel(projectId);
        const engine = new DataEngine({
          dataDb: dataDb as unknown as DatabaseInterface<DataDocument>,
          uiSpec,
        });

        const ownedByTeamId =
          req.user.teamRoles.length > 0
            ? await getProjectOwnedByTeamId(projectId)
            : undefined;
        const record = await engine.core.getRecord(recordId);
        if (
          !canEditRecord({
            user: req.user,
            projectId,
            ownedByTeamId,
            createdBy: record.created_by,
          })
        ) {
          throw new Exceptions.ForbiddenException(
            'You do not have permission to edit this record.'
          );
        }

        const updated = await engine.form.updateRevision({
          recordId,
          revisionId: req.body.revisionId,
          update: req.body.update,
          mode: req.body.mode ?? 'parent',
          updatedBy: req.user.user_id,
          bumpRevisionUpdatedAt: true,
          bumpRecordUpdatedAt: true,
        });
        res.json({revisionId: updated._id});
      } catch (err) {
        if (err instanceof Exceptions.ForbiddenException) throw err;
        mapDataModelError(err);
      }
    }
  );

  /**
   * DELETE /api/notebooks/:id/records/:recordId — soft-delete the record.
   * Query `revisionId` selects the base revision for the delete operation when required by the data layer.
   */
  recordsRouter.delete(
    '/:recordId',
    requireAuthenticationAPI,
    isAllowedToMiddleware({
      action: Action.DELETE_MY_PROJECT_RECORDS,
      getResourceId: req => req.params.id,
    }),
    validate({
      params: z.object({id: z.string().min(1), recordId: z.string().min(1)}),
      query: DeleteRecordQuerySchema,
    }),
    async (req, res: Response<void>) => {
      if (!req.user) throw new Exceptions.UnauthorizedException();
      const projectId = projectIdFromReq(req);
      const {recordId} = req.params;
      const {revisionId} = req.query;

      try {
        const dataDb = await getDataDb(projectId);
        const uiSpec = await getCompiledUiSpecModel(projectId);
        const engine = new DataEngine({
          dataDb: dataDb as unknown as DatabaseInterface<DataDocument>,
          uiSpec,
        });

        const ownedByTeamId =
          req.user.teamRoles.length > 0
            ? await getProjectOwnedByTeamId(projectId)
            : undefined;
        const record = await engine.core.getRecord(recordId);
        if (
          !canDeleteRecord({
            user: req.user,
            projectId,
            ownedByTeamId,
            createdBy: record.created_by,
          })
        ) {
          throw new Exceptions.ForbiddenException(
            'You do not have permission to delete this record.'
          );
        }

        await setRecordAsDeleted({
          dataDb,
          recordId,
          baseRevisionId: revisionId,
          userId: req.user.user_id,
        });
        res.status(204).send();
      } catch (err) {
        if (err instanceof Exceptions.ForbiddenException) throw err;
        mapDataModelError(err);
      }
    }
  );
}
