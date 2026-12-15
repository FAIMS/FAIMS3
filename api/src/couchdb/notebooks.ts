// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: index.ts
 * Description:
 *   This module provides functions to access notebooks from the database
 */

import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
import SecurityPlugin from 'pouchdb-security-helper';
PouchDB.plugin(PouchDBFind);
PouchDB.plugin(SecurityPlugin);

import {
  Action,
  APINotebookList,
  effectiveRolesForProject,
  ExistingProjectDocument,
  file_attachments_to_data,
  file_data_to_attachments,
  getDataDB,
  isListingViewRow,
  ListingSearch,
  ListingSearchPointer,
  listingViewPrefixRange,
  NotebookDefinition,
  NotebookUiSpecificationInput,
  ProjectDBFields,
  ProjectDocument,
  ProjectID,
  PROJECTS_AUTH_META_BY_ID,
  PROJECTS_BY_TEAM_ID,
  PROJECTS_LISTING_BY_PROJECT_ID,
  PROJECTS_LISTING_BY_TEAM_ID,
  PROJECTS_LISTING_BY_TEMPLATE_ID,
  projectListingViewAndPrefix,
  projectSearchViewAndPrefix,
  ProjectListItem,
  ProjectListStatus,
  ProjectStatus,
  PutUpdateNotebookMetadataInput,
  PutUpdateNotebookOfflineMapRegionInput,
  PutUpdateNotebookUiSpecificationInput,
  queryListingPage,
  queryListingSearchPage,
  Resource,
  resourceRoles,
  setAttachmentDumperForType,
  setAttachmentLoaderForType,
  slugify,
  toPaginatedList,
  userCanDoAction,
  NotebookUiSpec,
  normalizeNotebookUiSpecification,
  normalizeRootDescriptionForStore,
  notebookUiSpecificationValidationMessage,
  CompiledNotebookUiSpec,
  compileUiSpecConditionals,
  buildUiSpecProperties,
} from '@faims3/data-model';
import {assertUiSpecIfMatch} from '../utils/uiSpecIfMatch';
import {
  getDataDb,
  getNanoDataDb,
  initialiseDataDb,
  localGetProjectsDb,
  registerDataDbAtCurrentVersion,
  unregisterDataDbMigration,
} from '.';
import {
  attachContextualLayers,
  unlinkMapAssetsForProject,
} from './mapAssets/store';
import {config} from '../buildconfig';
import * as Exceptions from '../exceptions';
import {logError} from '../logging';
import {assertTeamIdNotArchived, assertTeamNotArchived} from './teams';
import {nowIso} from '../time';

/**
 * Migrate legacy notebook JSON when needed, validate as {@link NotebookDefinition},
 * and map failures to {@link Exceptions.ValidationException}.
 */
export function normalizeUiSpecificationOrThrow(
  raw: unknown
): NotebookDefinition {
  try {
    return normalizeNotebookUiSpecification(raw);
  } catch (error) {
    throw new Exceptions.ValidationException(
      notebookUiSpecificationValidationMessage(error)
    );
  }
}

/**
 * Gets project IDs by teamID (who owns it)
 * @returns an array of template ids
 */
export const getProjectIdsByTeamId = async ({
  teamId,
}: {
  teamId: string;
}): Promise<string[]> => {
  const projectsDb = localGetProjectsDb();
  try {
    const resultList = await projectsDb.query<ProjectDBFields>(
      PROJECTS_BY_TEAM_ID,
      {
        key: teamId,
        include_docs: false,
      }
    );
    return resultList.rows
      .filter(res => {
        return !res.id.startsWith('_');
      })
      .map(res => {
        return res.id;
      });
  } catch (error) {
    throw new Exceptions.InternalSystemError(
      'An error occurred while reading projects by team ID from the Project DB.'
    );
  }
};

/**
 * Gets a single project document from DB
 */
export const getProjectById = async (
  id: string
): Promise<ExistingProjectDocument> => {
  try {
    return await localGetProjectsDb().get(id);
  } catch (e) {
    // Could not find the project
    throw new Exceptions.ItemNotFoundException(
      `Failed to find the project with ID ${id}.`
    );
  }
};

/**
 * Puts a single project document
 */
export const putProjectDoc = async (doc: ProjectDocument) => {
  try {
    return await localGetProjectsDb().put(doc);
  } catch (e) {
    throw new Exceptions.InternalSystemError(
      'Could not put document into Projects DB.'
    );
  }
};

/**
 * Returns project (survey) IDs whose directory document references the given
 * template (`templateId` on the project document).
 */
export const getProjectIdsReferencingTemplate = async (
  templateId: string
): Promise<string[]> => {
  try {
    const result = await localGetProjectsDb().query<ProjectListItem>(
      PROJECTS_LISTING_BY_TEMPLATE_ID,
      {...listingViewPrefixRange([templateId]), include_docs: false}
    );
    return result.rows.filter(isListingViewRow).map(row => row.id);
  } catch (error) {
    throw new Exceptions.InternalSystemError(
      'An error occurred while reading projects by template ID from the Project DB.'
    );
  }
};

/**
 * Clears `templateId` on all project documents that reference the template.
 * Used when permanently deleting a template so surveys do not keep stale
 * references.
 */
export const clearTemplateIdFromProjectsReferencingTemplate = async (
  templateId: string
): Promise<void> => {
  const projectIds = await getProjectIdsReferencingTemplate(templateId);
  const projectsDb = localGetProjectsDb();
  for (const projectId of projectIds) {
    const doc = await projectsDb.get(projectId);
    if (doc.templateId !== templateId) {
      continue;
    }
    const updated: ProjectDocument = {...doc};
    delete updated.templateId;
    await putProjectDoc(updated);
  }
};

/** Stamp the public Couch URL so listing clients can open the data DB. */
export function stampListingCouchUrl<T extends ProjectListItem>(project: T): T {
  if (!project.dataDb) {
    return project;
  }
  return {
    ...project,
    dataDb: {
      ...project.dataDb,
      base_url: config.couchdbPublicUrl,
    },
  };
}

/**
 * Lists every project via the listing view (no `uiSpecification`).
 * Stamps `dataDb.base_url` so field-app directory clients can open Couch.
 */
export const getAllProjectsListing = async (): Promise<ProjectListItem[]> => {
  const projectsDb = localGetProjectsDb();
  try {
    const resultList = await projectsDb.query<ProjectListItem>(
      PROJECTS_LISTING_BY_PROJECT_ID,
      {include_docs: false}
    );
    return resultList.rows
      .filter(isListingViewRow)
      .map(row => stampListingCouchUrl({...row.value}));
  } catch (error) {
    throw new Exceptions.InternalSystemError(
      'An error occurred while reading the project listing from the Project DB.'
    );
  }
};

/**
 * How many projects {@link getUserProjectsPage} and the admin-stats
 * snapshot resolve per batch when computing each project's `byteCount` (and,
 * for stats, scanning the data DB). Each `byteCount` costs one CouchDB
 * `info()` call, so this caps concurrent `info()` round-trips and stops a
 * user/team with many notebooks from opening one connection per project at once
 * and exhausting CouchDB's connection limits.
 */
export const BYTE_COUNT_BATCH_SIZE = 10;

/** Filters for {@link getUserProjectsListing}. */
export type GetUserProjectsListingOptions = {
  teamId?: string;
  includeArchived?: boolean;
};

/**
 * Every notebook the user can read, as lean listing rows. Unbounded on
 * purpose: `GET /api/directory` must return the complete catalogue because
 * the field app treats a missing survey as deleted. `GET /api/notebooks`
 * pages with {@link getUserProjectsPage} instead. Uses listing views
 * (`include_docs: false`) so the form payload is never loaded.
 */
/** Minimal project auth metadata read from {@link PROJECTS_AUTH_META_BY_ID}. */
export type ProjectAuthMeta = {
  status?: ProjectStatus;
  ownedByTeamId?: string;
};

/**
 * Batch-fetches `{status, ownedByTeamId}` for up to N project IDs in a single
 * CouchDB view query without loading `uiSpecification`.
 */
export const getProjectsAuthMetaByIds = async (
  projectIds: string[]
): Promise<Map<string, ProjectAuthMeta>> => {
  const uniqueIds = [...new Set(projectIds)];
  const map = new Map<string, ProjectAuthMeta>();
  if (uniqueIds.length === 0) {
    return map;
  }
  const projectsDb = localGetProjectsDb();
  const result = await projectsDb.query<ProjectAuthMeta>(
    PROJECTS_AUTH_META_BY_ID,
    {
      keys: uniqueIds,
      include_docs: false,
    }
  );
  for (const row of result.rows) {
    if (row.id && row.value && typeof row.value === 'object') {
      map.set(row.id, {
        status: row.value.status,
        ownedByTeamId: row.value.ownedByTeamId,
      });
    }
  }
  return map;
};

/** Returns `ownedByTeamId` for a single project without loading `uiSpecification`. */
export const getProjectOwnedByTeamId = async (
  projectId: string
): Promise<string | undefined> => {
  try {
    const meta = await getProjectsAuthMetaByIds([projectId]);
    return meta.get(projectId)?.ownedByTeamId;
  } catch {
    return undefined;
  }
};

export const getUserProjectsListing = async (
  user: Express.User,
  options: GetUserProjectsListingOptions = {}
): Promise<APINotebookList[]> => {
  const {teamId, includeArchived = false} = options;
  const projectsDb = localGetProjectsDb();

  let resultList;
  try {
    resultList = teamId
      ? await projectsDb.query<ProjectListItem>(PROJECTS_LISTING_BY_TEAM_ID, {
          ...listingViewPrefixRange([teamId]),
          include_docs: false,
        })
      : await projectsDb.query<ProjectListItem>(
          PROJECTS_LISTING_BY_PROJECT_ID,
          {
            include_docs: false,
          }
        );
  } catch (error) {
    throw new Exceptions.InternalSystemError(
      'An error occurred while reading projects from the Project DB.'
    );
  }

  const userProjects = resultList.rows
    .filter(isListingViewRow)
    .map(row => stampListingCouchUrl({...row.value}))
    .filter(project => {
      if (!includeArchived && project.status === ProjectStatus.ARCHIVED) {
        return false;
      }
      return userCanDoAction({
        action: Action.READ_PROJECT_METADATA,
        resourceId: project._id,
        ownedByTeamId: project.ownedByTeamId,
        user,
      });
    })
    .map(project => ({
      ...project,
      effectiveRoles: effectiveRolesForProject({
        user,
        projectId: project._id,
        ownedByTeamId: project.ownedByTeamId,
      }),
    }));

  return attachContextualLayers(userProjects);
};

/** `byteCount` for each project, at most {@link BYTE_COUNT_BATCH_SIZE} at once. */
async function withByteCounts<T extends {_id: string}>(
  projects: T[]
): Promise<(T & {byteCount: number})[]> {
  const detailed: (T & {byteCount: number})[] = [];
  for (let p = 0; p < projects.length; p += BYTE_COUNT_BATCH_SIZE) {
    const batch = projects.slice(p, p + BYTE_COUNT_BATCH_SIZE);
    detailed.push(
      ...(await Promise.all(
        batch.map(async project => ({
          ...project,
          byteCount: await getByteCount(project._id),
        }))
      ))
    );
  }
  return detailed;
}

/** One GET /api/notebooks page: readable notebooks plus optional `nextStartKey`. */
export type PaginatedNotebookList = {
  notebooks: APINotebookList[];
  nextStartKey?: string;
};

/**
 * Page of lean notebook rows the user can read, newest `updatedAt` first.
 * `limit` counts rows after the `READ_PROJECT_METADATA` check. Paging, the
 * exclusive JSON cursor and the scan cap come from the shared
 * `queryListingPage`. `byteCount` is opt-in and costs one Couch `info()` per
 * row of the returned page only.
 *
 * With `search`, the page holds the active surveys whose name matches, in
 * word order; the caller must not combine it with another `status`.
 */
export const getUserProjectsPage = async (
  user: Express.User,
  {
    teamId,
    templateId,
    status,
    includeByteCount = false,
    search,
    limit,
    startKey,
  }: {
    teamId?: string;
    templateId?: string;
    status: ProjectListStatus;
    includeByteCount?: boolean;
    search?: ListingSearch;
    limit: number;
    startKey?: string;
  }
): Promise<PaginatedNotebookList> => {
  const projectsDb = localGetProjectsDb();
  const include = (project: ProjectListItem) => {
    // The template range is not keyed by team; filter the team here.
    if (templateId && teamId && project.ownedByTeamId !== teamId) {
      return false;
    }
    return userCanDoAction({
      action: Action.READ_PROJECT_METADATA,
      resourceId: project._id,
      ownedByTeamId: project.ownedByTeamId,
      user,
    });
  };

  let page;
  try {
    if (search) {
      const {view, prefix, listingView} = projectSearchViewAndPrefix({
        teamId,
        templateId,
      });
      page = await queryListingSearchPage<ProjectListItem>({
        query: (name, options) =>
          projectsDb.query<ListingSearchPointer>(name, options),
        view,
        prefix,
        search,
        loadRows: keys =>
          projectsDb.query<ProjectListItem>(listingView, {
            keys,
            include_docs: false,
          }),
        limit,
        startKey,
        include,
      });
    } else {
      page = await queryListingPage<ProjectListItem>({
        query: (view, options) =>
          projectsDb.query<ProjectListItem>(view, options),
        ...projectListingViewAndPrefix({teamId, templateId, status}),
        limit,
        startKey,
        include,
      });
    }
  } catch (error) {
    throw new Exceptions.InternalSystemError(
      'An error occurred while reading projects from the Project DB.'
    );
  }

  const projects = page.items.map(project => ({
    ...stampListingCouchUrl(project),
    effectiveRoles: effectiveRolesForProject({
      user,
      projectId: project._id,
      ownedByTeamId: project.ownedByTeamId,
    }),
  }));
  return toPaginatedList(
    {
      ...page,
      items: await attachContextualLayers(
        includeByteCount ? await withByteCounts(projects) : projects
      ),
    },
    'notebooks'
  );
};

/** Survey count and data-DB size for a team's surveys in one status. */
export type TeamNotebookStorageBucket = {count: number; byteCount: number};

/**
 * Count and total `byteCount` of the team's surveys the user can read,
 * overall and per status. Walks every survey the team owns server-side so a
 * client never has to page-sum a storage total.
 */
export const getTeamNotebookStorage = async (
  user: Express.User,
  teamId: string
): Promise<{
  total: TeamNotebookStorageBucket;
  byStatus: Record<ProjectStatus, TeamNotebookStorageBucket>;
}> => {
  const projectsDb = localGetProjectsDb();
  let rows;
  try {
    rows = (
      await projectsDb.query<ProjectListItem>(PROJECTS_LISTING_BY_TEAM_ID, {
        ...listingViewPrefixRange([teamId]),
        include_docs: false,
      })
    ).rows.filter(isListingViewRow);
  } catch (error) {
    throw new Exceptions.InternalSystemError(
      'An error occurred while reading projects from the Project DB.'
    );
  }
  const readable = rows
    .map(row => row.value)
    .filter(project =>
      userCanDoAction({
        action: Action.READ_PROJECT_METADATA,
        resourceId: project._id,
        ownedByTeamId: project.ownedByTeamId ?? teamId,
        user,
      })
    );

  const total: TeamNotebookStorageBucket = {count: 0, byteCount: 0};
  const byStatus: Record<ProjectStatus, TeamNotebookStorageBucket> = {
    [ProjectStatus.OPEN]: {count: 0, byteCount: 0},
    [ProjectStatus.CLOSED]: {count: 0, byteCount: 0},
    [ProjectStatus.ARCHIVED]: {count: 0, byteCount: 0},
  };
  for (const project of await withByteCounts(readable)) {
    total.count += 1;
    total.byteCount += project.byteCount;
    const bucket = byStatus[project.status as ProjectStatus];
    if (bucket) {
      bucket.count += 1;
      bucket.byteCount += project.byteCount;
    }
  }
  return {total, byStatus};
};

/**
 * Generate a good project identifier for a new project
 * @param projectName the project name string
 * @returns a suitable project identifier
 */
const generateProjectID = (projectName: string): ProjectID => {
  return `${Date.now().toFixed()}-${slugify(projectName)}`;
};

/**
 * Create notebook databases and initialise them with required contents
 *
 * @param projectName Human readable project name
 * @param uispec A project Ui Specification
 * @param metadata A metadata object with properties/values
 * @returns the project id
 */
export const createNotebook = async ({
  projectName,
  uiSpecification,
  description = '',
  templateId,
  teamId,
  createdBy,
}: {
  projectName: string;
  uiSpecification: NotebookDefinition | NotebookUiSpecificationInput;
  description?: string;
  templateId?: string;
  teamId?: string;
  createdBy: string;
}) => {
  await assertTeamIdNotArchived(teamId);
  const normalizedUiSpecification =
    normalizeUiSpecificationOrThrow(uiSpecification);
  const projectId = generateProjectID(projectName);
  const dataDBName = `data-${projectId}`;
  const now = nowIso();
  const storedDescription = normalizeRootDescriptionForStore(description);
  const projectDoc = {
    _id: projectId,
    name: projectName.trim(),
    ...(storedDescription !== undefined
      ? {description: storedDescription}
      : {}),
    templateId,
    dataDb: {
      db_name: dataDBName,
    },
    status: ProjectStatus.OPEN,
    ownedByTeamId: teamId,
    createdBy,
    createdAt: now,
    updatedAt: now,
    uiSpecification: normalizedUiSpecification,
    uiSpecProperties: await buildUiSpecProperties(normalizedUiSpecification),
  } satisfies ProjectDocument;

  try {
    await registerDataDbAtCurrentVersion({
      project: projectDoc,
      launchedBy: createdBy,
    });
  } catch (error) {
    console.error(
      `Failed to register data DB migration for new survey ${projectId}:`,
      error
    );
    throw new Exceptions.InternalSystemError(
      `Failed to register data DB migration for new survey ${projectId}.`
    );
  }

  try {
    // first add an entry to the projects db about this project
    const projectsDB = localGetProjectsDb();
    await projectsDB.put(projectDoc);
  } catch (error) {
    console.log('Error creating project entry in projects database:', error);
    return undefined;
  }

  // Design/security setup record is written here, alongside the version
  // document registered above.
  await initialiseDataDb({
    projectId,
    project: projectDoc,
    force: true,
  });

  return projectId;
};

/**
 * Merges inconsequential root fields on an existing project
 * (name, description, disableQuickShare).
 */
export const updateProjectMetadata = async (
  projectId: string,
  payload: PutUpdateNotebookMetadataInput
): Promise<ExistingProjectDocument> => {
  const project = await getProjectById(projectId);
  const updated: ProjectDocument = {
    ...project,
    name: payload.name ?? project.name,
    description:
      payload.description !== undefined
        ? normalizeRootDescriptionForStore(payload.description)
        : project.description,
    updatedAt: nowIso(),
  };
  if (payload.disableQuickShare !== undefined) {
    updated.disableQuickShare = payload.disableQuickShare;
  }
  await putProjectDoc(updated);
  return getProjectById(projectId);
};

/**
 * Replaces the full uiSpecification bundle on a project.
 * Optional If-Match (uiSpec hash) refuses the write when the live design moved.
 */
export const updateProjectUiSpecification = async (
  projectId: string,
  uiSpecification:
    | PutUpdateNotebookUiSpecificationInput
    | NotebookUiSpecificationInput,
  options?: {ifMatchHeader?: string}
): Promise<ExistingProjectDocument> => {
  const normalizedUiSpecification =
    normalizeUiSpecificationOrThrow(uiSpecification);
  const project = await getProjectById(projectId);
  assertUiSpecIfMatch(project.uiSpecProperties.hash, options?.ifMatchHeader);
  const updated: ProjectDocument = {
    ...project,
    uiSpecification: normalizedUiSpecification,
    uiSpecProperties: await buildUiSpecProperties(normalizedUiSpecification),
    updatedAt: nowIso(),
  };
  await putProjectDoc(updated);
  return getProjectById(projectId);
};

/**
 * Sets or clears the recommended offline map region on a project document.
 *
 * Passing `offlineMapRegion: null` removes the field from CouchDB so GET
 * responses omit it rather than returning an explicit null.
 */
export const updateProjectOfflineMapRegion = async (
  projectId: string,
  input: PutUpdateNotebookOfflineMapRegionInput
): Promise<ExistingProjectDocument> => {
  const {offlineMapRegion} = input;
  const project = await getProjectById(projectId);
  const updated: ProjectDocument = {
    ...project,
    updatedAt: nowIso(),
  };
  if (offlineMapRegion == null) {
    delete updated.offlineMapRegion;
  } else {
    updated.offlineMapRegion = offlineMapRegion;
  }
  await putProjectDoc(updated);
  return getProjectById(projectId);
};

/**
 * Apply a lifecycle status change to an already-loaded project document.
 * Used by PUT /api/notebooks/:id/status after authorization.
 */
export const applyNotebookLifecycleStatus = async (
  project: ProjectDocument,
  targetStatus: ProjectStatus
): Promise<void> => {
  if (
    targetStatus === ProjectStatus.OPEN &&
    project.status === ProjectStatus.ARCHIVED
  ) {
    throw new Exceptions.InvalidRequestException(
      'Cannot open an archived survey. Restore it from the archive first.'
    );
  }

  if (project.status === targetStatus) {
    return;
  }

  await putProjectDoc({
    ...project,
    status: targetStatus,
    updatedAt: nowIso(),
  });
};

/**
 * Updates the team associated with a notebook. Omitting `teamId` removes
 * team ownership.
 */
export const changeNotebookTeam = async ({
  projectId,
  teamId,
}: {
  projectId: string;
  teamId?: string;
}) => {
  // get existing project record
  const project = await getProjectById(projectId);

  const updated = {...project, updatedAt: nowIso()};
  if (teamId) {
    await assertTeamNotArchived(teamId);
    updated.ownedByTeamId = teamId;
  } else {
    delete updated.ownedByTeamId;
  }
  await putProjectDoc(updated);
};

/**
 * deleteNotebook - DANGER!! Delete a notebook and all its data
 * @param project_id - project identifier
 */
export const deleteNotebook = async (project_id: string) => {
  // Get the projects DB
  const projectsDB = localGetProjectsDb();

  // If not found, 404
  if (!projectsDB) {
    throw new Exceptions.InternalSystemError(
      'Could not get the notebooks database. Contact a system administrator.'
    );
  }

  // Get the project document for given project ID
  const projectDoc = await projectsDB.get(project_id);

  if (!projectDoc) {
    throw new Exceptions.ItemNotFoundException(
      'Could not find the specified project. Are you sure the project id is correct?'
    );
  }

  // Drop layer–survey links first so a failed destroy can be retried
  // without leaving a tombstoned survey inflating `linkCount`.
  await unlinkMapAssetsForProject(project_id);

  const dataDB = await getDataDb(project_id);
  await dataDB.destroy();

  // remove the project from the projectsDB
  await projectsDB.remove(projectDoc);

  try {
    await unregisterDataDbMigration({project: projectDoc});
  } catch (error) {
    console.error(
      `Failed to remove migration document for deleted survey ${project_id}:`,
      error
    );
  }
};

/**
 * Gets the ready to use representation of the UI spec for a given project.
 *
 * @param projectId
 * @returns The decoded project UI model (not compiled)
 */
export const getUiSpecModel = async (
  projectId: string
): Promise<NotebookUiSpec> => {
  const project = await getProjectById(projectId);
  return project.uiSpecification.uiSpec;
};

/**
 * Gets the ready to use compiled ui specification for a given project.
 *
 * @param projectId
 * @returns The decoded project UI model (compiled)
 */
export const getCompiledUiSpecModel = async (
  projectId: string
): Promise<CompiledNotebookUiSpec> => {
  const uncompiled = await getUiSpecModel(projectId);
  compileUiSpecConditionals(uncompiled);
  return uncompiled as CompiledNotebookUiSpec;
};

/**
 * validateNotebookID - check that a project_id is a real notebook
 * @param project_id - a project identifier
 * @returns true if this is a valid project identifier
 */
export const validateNotebookID = async (
  project_id: string
): Promise<boolean> => {
  try {
    const projectsDB = localGetProjectsDb();
    if (projectsDB) {
      const projectDoc = await projectsDB.get(project_id);
      if (projectDoc) {
        return true;
      }
    }
  } catch (error) {
    return false;
  }
  return false;
};

/** Project-scoped roles from the permission model (not stored in Couch metadata DBs). */
export const getRolesForNotebook = () => {
  return resourceRoles[Resource.PROJECT];
};

export async function countRecordsInNotebook(
  project_id: ProjectID
): Promise<number> {
  const dataDB = await getDataDB(project_id);
  try {
    const res = await dataDB.query('index/recordCount');
    if (res.rows.length === 0) {
      return 0;
    }
    return res.rows[0].value;
  } catch (error) {
    console.log(error);
    return 0;
  }
}

/**
 * Returns the storage size in bytes of a notebook's data database.
 *
 * Uses CouchDB's GET /{db} info endpoint via nano (`sizes.active` is the live
 * data size shown in Fauxton). Returns `-1` when that call fails — connect
 * error, missing DB, or `info()` itself throwing — so listings can surface
 * "unknown" per notebook. (Use `sizes.file` instead if you want on-disk size
 * including view indexes and not-yet-compacted revisions.)
 */
export async function getByteCount(project_id: ProjectID): Promise<number> {
  try {
    const dataDb = await getNanoDataDb(project_id);
    const info = await dataDb.info();
    return info.sizes.active;
  } catch (error) {
    logError(error, `getByteCount failed for ${project_id}`);
    return -1;
  }
}

/*
 * For saving and loading attachment with type faims-attachment::Files
 */

setAttachmentLoaderForType('faims-attachment::Files', file_attachments_to_data);
setAttachmentDumperForType('faims-attachment::Files', file_data_to_attachments);
