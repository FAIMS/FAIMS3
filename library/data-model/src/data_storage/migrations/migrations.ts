// SPDX-License-Identifier: Apache-2.0
import {Resource, ResourceRole, Role, RoleScope} from '../../permission';
import {
  AuthRecordV1ExistingDocumentSchema,
  AuthRecordV2ExistingDocumentSchema,
  AuthRecordV3ExistingDocumentSchema,
  AuthRecordV4ExistingDocument,
  AuthRecordV4ExistingDocumentSchema,
  AuthRecordV5ExistingDocumentSchema,
  RefreshRecordV2ExistingDocument,
} from '../authDB';
import {
  V1InviteDBFields,
  V2InviteDBFields,
  V3InviteDBFields,
  V4InviteDBFields,
} from '../invitesDB';
import {
  PeopleV1Document,
  PeopleV2Document,
  PeopleV3Document,
  PeopleV4Document,
  PeopleV5Document,
} from '../peopleDB';
import {
  ProjectStatus,
  ProjectStatusV2,
  ProjectV1Fields,
  ProjectV2Fields,
  ProjectV3Fields,
  ProjectV4Fields,
  ProjectV5Fields,
} from '../projectsDB';
import {
  TemplateV1Fields,
  TemplateV2Fields,
  TemplateV3Fields,
  TemplateV4Fields,
  TemplateV5Fields,
  TemplateV6Fields,
} from '../templatesDB/types';
import {buildUiSpecProperties} from '../../uiSpecification/uiSpecProperties';
import {
  DBTargetVersions,
  DatabaseType,
  IS_TESTING,
  MigrationBeforeDatabase,
  MigrationDetails,
  MigrationFunc,
} from './types';
import {
  buildSurveyNotebookDefinitionFromLegacy,
  deriveRootDescription,
  migrationTimestamps,
  readLegacyNotebookFromMetadataDb,
} from './uiSpecificationMigration';

import {
  LEGACY_INLINE_NOTEBOOK_DB_PREFIX,
  resolveMigrationCreatedBy,
} from './hooks';
import {
  ACL_ORPHAN_CREATOR,
  applyDataDocumentAclFields,
  ensureDataDbAclOverlay,
  projectIdFromDataDbName,
} from '../dataDB/acl';

/**
 * DATA DB v2 → v3 once-per-DB setup ({@link MigrationDetails.beforeDatabase}).
 *
 * Patches project-scoped `dbacl` onto an existing proxy-managed `_design/acl`
 * when present, and ensures FAIMS `_design/faims_acl_shape`. Does not invent
 * the proxy map / protocol `validate_doc_update` / `version`.
 *
 * Runs even for empty / design-doc-only DBs (the document migrator alone would
 * never fire). Does **not** warm the proxy — Conductor `initialiseDataDb` /
 * `ensureProjectDataDbAcl` (or ops `repair-data-db-acl --write`) must ping
 * via `COUCHDB_PUBLIC_URL` so `ACL_AUTO_INSTALL` can create `_design/acl`
 * before `dbacl` can be patched. `context.dbName` must be the logical name
 * `data-{projectId}` (or a remote Pouch URL ending in that form).
 */
export const dataV2toV3BeforeDatabase: MigrationBeforeDatabase =
  async context => {
    if (!context.db || !context.dbName) {
      return;
    }
    const projectId = projectIdFromDataDbName(context.dbName);
    if (!projectId) {
      return;
    }
    await ensureDataDbAclOverlay({db: context.db, projectId});
  };

/**
 * DATA DB v2 → v3 per-document migrator (project `data-{projectId}` DBs;
 * targetVersion 3).
 *
 * Populates `acl:creator` / `acl:inherit` on legacy docs for couch-auth-proxy
 * sync ACL via {@link applyDataDocumentAclFields}:
 * - `rec-*`: `acl:creator = created_by` (or {@link ACL_ORPHAN_CREATOR} if
 *   missing — fail-closed for guests; ALL roles still reach via `dbacl`)
 * - docs with `record_id` (frev/avp/att): `acl:creator` + `acl:inherit = record_id`
 * - Idempotent for docs that already have valid ACL fields; design docs skipped
 *
 * DB-scoped ACL overlay / `faims_acl_shape` lives in
 * {@link dataV2toV3BeforeDatabase}, registered on the migration entry.
 *
 * See also: docs Authorisation/SyncAccessControl.md,
 * Authorisation/CouchAuthProxyDeployment.md (migrate then `--check`).
 */
export const dataV2toV3Migration: MigrationFunc = doc => {
  const updated = applyDataDocumentAclFields(doc as Record<string, unknown>);
  if (!updated) {
    return {action: 'none'};
  }

  if (
    updated['acl:creator'] === ACL_ORPHAN_CREATOR &&
    !(typeof doc.created_by === 'string' && doc.created_by.length > 0) &&
    !IS_TESTING
  ) {
    console.warn(
      `[dataV2toV3Migration] Doc ${String(doc._id ?? '<unknown>')} has no created_by; ` +
        `setting acl:creator=${ACL_ORPHAN_CREATOR} (fail-closed for guests).`
    );
  }

  return {
    action: 'update',
    updatedRecord: updated as PouchDB.Core.ExistingDocument<any>,
  };
};

/**
 * Takes a v1 person and maps the global and resource roles into new permission
 * model
 * @returns Updated doc
 */
export const peopleV1toV2Migration: MigrationFunc = doc => {
  // Take input as v1 then output as v2
  const inputDoc = doc as unknown as PeopleV1Document;

  // Need to convert existing roles -> resource and global roles
  const globalRoles: Role[] = [];
  const resourceRoles: ResourceRole[] = [];

  // All users are general users
  globalRoles.push(Role.GENERAL_USER);

  for (const deprecatedRole of inputDoc.other_roles) {
    // these are old global roles
    if (deprecatedRole === 'cluster-admin') {
      globalRoles.push(Role.GENERAL_ADMIN);
    }
    if (deprecatedRole === 'notebook-creator') {
      globalRoles.push(Role.GENERAL_CREATOR);
    }
  }

  for (const [projectId, projectRoles] of Object.entries(
    inputDoc.project_roles
  )) {
    for (const projectRole of projectRoles) {
      if (projectRole === 'admin') {
        resourceRoles.push({role: Role.PROJECT_ADMIN, resourceId: projectId});
      } else if (['moderator', 'team', 'user'].includes(projectRole)) {
        resourceRoles.push({
          role: Role.PROJECT_CONTRIBUTOR,
          resourceId: projectId,
        });
      } else {
        if (!IS_TESTING) {
          console.warn(
            'The project role ' +
              projectRole +
              ' could not be mapped to a new role - ignoring...'
          );
        }
      }
    }
  }

  const outputDoc: PeopleV2Document = {
    _id: inputDoc._id,
    _rev: inputDoc._rev,
    emails: inputDoc.emails,
    name: inputDoc.name,
    user_id: inputDoc.user_id,
    profiles: inputDoc.profiles,
    globalRoles,
    resourceRoles,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Adds empty teams role
 * @returns Updated doc
 */
export const peopleV2toV3Migration: MigrationFunc = doc => {
  // Take input as v1 then output as v2
  const inputDoc = doc as unknown as PeopleV2Document;

  // Add empty team roles
  const outputDoc: PeopleV3Document = {
    _id: inputDoc._id,
    _rev: inputDoc._rev,
    emails: inputDoc.emails,
    name: inputDoc.name,
    profiles: inputDoc.profiles,
    user_id: inputDoc.user_id,

    // Global roles the same
    globalRoles: inputDoc.globalRoles,
    // Setup empty team roles
    teamRoles: [],
    // Setup empty template roles (previously ownership was not established)
    templateRoles: [],
    // convert resource roles -> project Roles
    projectRoles: inputDoc.resourceRoles,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Adds email verification
 * @returns Updated doc
 */
export const peopleV3toV4Migration: MigrationFunc = doc => {
  // Take input as v1 then output as v2
  const inputDoc = doc as unknown as PeopleV3Document;

  // Add empty team roles
  const outputDoc: PeopleV4Document = {
    ...inputDoc,
    emails: inputDoc.emails.map(email => ({email, verified: false})),
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Adds `disabled` for account soft-off; existing users default to active.
 */
export const peopleV4toV5Migration: MigrationFunc = doc => {
  const inputDoc = doc as unknown as PeopleV4Document;

  const outputDoc: PeopleV5Document = {
    ...inputDoc,
    // All pre-v5 accounts are active; disabling is applied only via the API after migration.
    disabled: false,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Migration from V2 to V3 of the Auth database
 *
 *  This is a no-op migration since V3 only adds a new document type
 * (verification challenges) which won't exist in the V2 database, and doesn't
 * modify the structure of existing types
 */
export const authV2toV3Migration: MigrationFunc = doc => {
  // Parse the document to ensure it's a valid V2 document
  try {
    AuthRecordV2ExistingDocumentSchema.parse(doc);
  } catch (e) {
    console.warn(
      `Auth v2 to v3 migration detected an unparseable document. Doc: ${doc}. Id: ${doc._id}. Error: ${e}.`
    );
  }
  return {action: 'none'};
};

/**
 * Migration from V3 to V4 of the Auth database
 */
export const authV3toV4Migration: MigrationFunc = doc => {
  const v3inputDoc = AuthRecordV3ExistingDocumentSchema.parse(doc);
  if (v3inputDoc.documentType === 'refresh') {
    // noop
    return {action: 'none'};
  } else if (v3inputDoc.documentType === 'verification') {
    // noop
    return {action: 'none'};
  } else {
    // email code
    return {
      action: 'update',
      updatedRecord: {
        ...v3inputDoc,
        // imagine it was created now
        createdTimestampMs: Date.now(),
      } satisfies AuthRecordV4ExistingDocument,
    };
  }
};

/**
 * Converts old invites into new ones based on mapping invites + renaming field
 * @returns new invite doc
 */
export const invitesV1toV2Migration: MigrationFunc = doc => {
  // Cast input document to V1 type
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<V1InviteDBFields>;

  // Map the old string roles to the new Role enum values
  let newRole: Role | null = null;
  const oldRole = inputDoc.role;

  if (oldRole === 'admin') {
    newRole = Role.PROJECT_ADMIN;
  } else if (['moderator', 'team', 'user'].includes(oldRole)) {
    newRole = Role.PROJECT_CONTRIBUTOR;
  } else {
    if (!IS_TESTING) {
      console.warn(
        'The project role ' +
          oldRole +
          ' could not be mapped to a new role - ignoring...'
      );
    }
  }

  if (newRole === null) {
    if (!IS_TESTING) {
      console.warn(
        'The invite contained a role that is not understood. Deleting.'
      );
    }
    return {action: 'delete'};
  }

  // Create the new V2 document structure
  const outputDoc: PouchDB.Core.ExistingDocument<V2InviteDBFields> = {
    _id: inputDoc._id,
    _rev: inputDoc._rev,
    projectId: inputDoc.project_id, // Rename field from project_id to projectId
    role: newRole,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Adds the status field, renames/removes other fields which were never
 * populated anyway
 */
export const projectsV1toV2Migration: MigrationFunc = doc => {
  // Cast input document to V1 type
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<ProjectV1Fields>;

  if (!inputDoc.data_db) {
    console.error(
      `The project document with ID: ${inputDoc._id} did not have a data_db entry. This project is broken! Recommend deletion but will mark record as migrated and leave this entry undefined.`
    );
  }
  if (!inputDoc.metadata_db) {
    console.error(
      `The project document with ID: ${inputDoc._id} did not have a metadata_db entry. This project is broken! Recommend deletion but will mark record as migrated and leave this entry undefined.`
    );
  }

  // Create the new V2 document structure
  const outputDoc: PouchDB.Core.ExistingDocument<ProjectV2Fields> = {
    // Basic couch db fields
    _id: inputDoc._id,
    _rev: inputDoc._rev,

    // basic name changes
    name: inputDoc.name,
    ownedByTeamId: inputDoc.ownedByTeamId,
    templateId: inputDoc.template_id,

    // default to open
    status: ProjectStatusV2.OPEN,

    // we check these to be defined above (just force the migration here - it is
    // probably the best option as deleting a project could result in data loss)
    dataDb: inputDoc.data_db ?? (undefined as any),
    metadataDb: inputDoc.metadata_db ?? (undefined as any),
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Projects DB v3: widens `status` from {@link ProjectStatusV2} to {@link ProjectStatus}
 * (adds ARCHIVED). Existing v2 OPEN/CLOSED strings are mapped to the same v3 values.
 */
export const projectsV2toV3Migration: MigrationFunc = doc => {
  const input =
    doc as unknown as PouchDB.Core.ExistingDocument<ProjectV2Fields>;

  const status: ProjectStatus =
    input.status === ProjectStatusV2.OPEN
      ? ProjectStatus.OPEN
      : input.status === ProjectStatusV2.CLOSED
        ? ProjectStatus.CLOSED
        : ProjectStatus.CLOSED;

  const outputDoc: PouchDB.Core.ExistingDocument<ProjectV3Fields> = {
    _id: input._id,
    _rev: input._rev,
    name: input.name,
    status,
    dataDb: input.dataDb,
    metadataDb: input.metadataDb,
    ...(input.ownedByTeamId !== undefined
      ? {ownedByTeamId: input.ownedByTeamId}
      : {}),
    ...(input.templateId !== undefined ? {templateId: input.templateId} : {}),
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Projects DB v4 — inlines metadata DB + `ui-specification` into
 * {@link ProjectV4Fields.uiSpecification}; drops `metadataDb`.
 */
export const projectsV3toV4Migration: MigrationFunc = async (doc, context) => {
  const input =
    doc as unknown as PouchDB.Core.ExistingDocument<ProjectV3Fields>;

  if (!input.metadataDb?.db_name) {
    throw new Error(
      `Project ${input._id} has no metadataDb; cannot migrate to projects DB v4.`
    );
  }

  if (!context?.getDbById) {
    throw new Error(
      `projectsV3toV4Migration requires MigrationContext.getDbById (project ${input._id}).`
    );
  }

  const metaDB = await context.getDbById({
    // Grab the metadata DB directly
    id: LEGACY_INLINE_NOTEBOOK_DB_PREFIX + input._id,
  });

  const {metadata: legacyMetadata, encodedUiSpec} =
    await readLegacyNotebookFromMetadataDb(metaDB, input._id);

  const name =
    input.name?.trim() || String(legacyMetadata.name ?? '').trim() || input._id;

  const uiSpecification = buildSurveyNotebookDefinitionFromLegacy({
    legacyMetadata,
    encodedUiSpec,
  });

  const {createdAt, updatedAt} = migrationTimestamps();

  const outputDoc: PouchDB.Core.ExistingDocument<ProjectV4Fields> = {
    _id: input._id,
    _rev: input._rev,
    name,
    description: deriveRootDescription(legacyMetadata),
    status: input.status,
    dataDb: input.dataDb,
    createdBy: resolveMigrationCreatedBy(context),
    createdAt,
    updatedAt,
    uiSpecification,
    ...(input.ownedByTeamId !== undefined
      ? {ownedByTeamId: input.ownedByTeamId}
      : {}),
    ...(input.templateId !== undefined ? {templateId: input.templateId} : {}),
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Projects DB v5 — adds mandatory {@link ProjectV5Fields.uiSpecProperties}
 * (schema version + SHA-256 of the stored uiSpecification).
 */
export const projectsV4toV5Migration: MigrationFunc = async doc => {
  const input =
    doc as unknown as PouchDB.Core.ExistingDocument<ProjectV4Fields>;

  if (input.uiSpecification == null) {
    throw new Error(
      `Project ${input._id} has no uiSpecification; cannot migrate to projects DB v5.`
    );
  }

  const uiSpecProperties = await buildUiSpecProperties(input.uiSpecification);

  const outputDoc: PouchDB.Core.ExistingDocument<ProjectV5Fields> = {
    ...input,
    uiSpecProperties,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

export const invitesV2toV3Migration: MigrationFunc = doc => {
  // Cast input document to V2 type
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<V2InviteDBFields>;

  // Check for required fields
  if (!inputDoc.projectId || !inputDoc.role) {
    // If any required field is missing, abort and delete the document
    return {action: 'delete'};
  }

  // Create the new V3 document structure
  const outputDoc: PouchDB.Core.ExistingDocument<V3InviteDBFields> = {
    // retain ID and rev
    _id: inputDoc._id,
    _rev: inputDoc._rev,
    // Create a descriptive name
    name: `${inputDoc.role} invite for ${inputDoc.projectId}`,
    // Make them expire in one day from when this migration is applied
    expiry: Date.now() + 24 * 60 * 60 * 1000,
    // Project ID matches
    resourceId: inputDoc.projectId,
    // Invite for project
    resourceType: Resource.PROJECT,
    // Role remains the same
    role: inputDoc.role,
    // Assume created now
    createdAt: Date.now(),
    // Set as admin by default
    createdBy: 'admin',
    // Mark as having used none
    usesConsumed: 0,
    // No uses in the log
    uses: [],
  };
  return {action: 'update', updatedRecord: outputDoc};
};

export const invitesV3toV4Migration: MigrationFunc = doc => {
  // Cast input document to V3 type
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<V3InviteDBFields>;

  // Create the new V4 document structure
  const outputDoc: PouchDB.Core.ExistingDocument<V4InviteDBFields> = {
    // retain ID and rev
    _id: inputDoc._id,
    _rev: inputDoc._rev,
    name: inputDoc.name,
    expiry: inputDoc.expiry,
    resourceId: inputDoc.resourceId,
    resourceType: inputDoc.resourceType,
    // All existing invites are resource specific
    inviteType: RoleScope.RESOURCE_SPECIFIC,
    role: inputDoc.role,
    createdAt: inputDoc.createdAt,
    createdBy: inputDoc.createdBy,
    usesConsumed: inputDoc.usesConsumed,
    uses: inputDoc.uses,
  };
  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Pulls out the template name from the metadata to top level prop
 */
export const templatesV1toV2Migration: MigrationFunc = doc => {
  // Cast input document to V1 type
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<TemplateV1Fields>;

  // Create the new V2 document structure
  const outputDoc: PouchDB.Core.ExistingDocument<TemplateV2Fields> = {
    // Basic couch db fields
    _id: inputDoc._id,
    _rev: inputDoc._rev,

    // Pass through common properties
    'ui-specification': inputDoc['ui-specification'],
    metadata: inputDoc.metadata ?? {},
    ownedByTeamId: inputDoc.ownedByTeamId,
    version: inputDoc.version,

    // Pull out name from metadata (defaulting in weird cases to a suitable ID)
    name:
      (inputDoc.metadata as {name?: string})?.name ??
      `template-${inputDoc._id}`,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Promotes template archive state from metadata.project_status to top-level `archived`.
 * Strips `project_status` from metadata entirely. Only the literal `'archived'`
 * maps to `archived: true`; any other value (including `'active'`, `'New'`, etc.)
 * becomes `archived: false`.
 */
export const templatesV2toV3Migration: MigrationFunc = doc => {
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<TemplateV2Fields>;
  const meta = {...(inputDoc.metadata ?? {})};
  const ps = (meta as {project_status?: string}).project_status;
  const archived = ps === 'archived';
  if ('project_status' in meta) {
    delete meta.project_status;
  }

  const outputDoc: PouchDB.Core.ExistingDocument<TemplateV3Fields> = {
    _id: inputDoc._id,
    _rev: inputDoc._rev,
    name: inputDoc.name,
    version: inputDoc.version,
    metadata: meta,
    'ui-specification': inputDoc['ui-specification'],
    ownedByTeamId: inputDoc.ownedByTeamId,
    archived,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Adds `isPublic` for visibility (default private for existing docs).
 */
export const templatesV3toV4Migration: MigrationFunc = doc => {
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<TemplateV3Fields>;

  const outputDoc: PouchDB.Core.ExistingDocument<TemplateV4Fields> = {
    _id: inputDoc._id,
    _rev: inputDoc._rev,
    name: inputDoc.name,
    version: inputDoc.version,
    metadata: inputDoc.metadata ?? {},
    'ui-specification': inputDoc['ui-specification'],
    ownedByTeamId: inputDoc.ownedByTeamId,
    archived: inputDoc.archived ?? false,
    isPublic: false,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Templates DB v5 — inlines `metadata` + `ui-specification` into
 * {@link TemplateV5Fields.uiSpecification}; adds root audit/description fields.
 */
export const templatesV4toV5Migration: MigrationFunc = (doc, context) => {
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<TemplateV4Fields>;

  const legacyMetadata = {...(inputDoc.metadata ?? {})};
  const uiSpecification = buildSurveyNotebookDefinitionFromLegacy({
    legacyMetadata,
    encodedUiSpec: inputDoc['ui-specification'],
  });

  const name =
    inputDoc.name?.trim() ||
    String(legacyMetadata.name ?? '').trim() ||
    `template-${inputDoc._id}`;

  const {createdAt, updatedAt} = migrationTimestamps();

  const outputDoc: PouchDB.Core.ExistingDocument<TemplateV5Fields> = {
    _id: inputDoc._id,
    _rev: inputDoc._rev,
    name,
    description: deriveRootDescription(legacyMetadata),
    version: inputDoc.version,
    createdBy: resolveMigrationCreatedBy(context),
    createdAt,
    updatedAt,
    uiSpecification,
    ...(inputDoc.ownedByTeamId !== undefined
      ? {ownedByTeamId: inputDoc.ownedByTeamId}
      : {}),
    archived: inputDoc.archived ?? false,
    isPublic: inputDoc.isPublic ?? false,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Templates DB v6 — adds mandatory {@link TemplateV6Fields.uiSpecProperties}
 * (schema version + SHA-256 of the stored uiSpecification).
 */
export const templatesV5toV6Migration: MigrationFunc = async doc => {
  const inputDoc =
    doc as unknown as PouchDB.Core.ExistingDocument<TemplateV5Fields>;

  if (inputDoc.uiSpecification == null) {
    throw new Error(
      `Template ${inputDoc._id} has no uiSpecification; cannot migrate to templates DB v6.`
    );
  }

  const uiSpecProperties = await buildUiSpecProperties(
    inputDoc.uiSpecification
  );

  const outputDoc: PouchDB.Core.ExistingDocument<TemplateV6Fields> = {
    ...inputDoc,
    uiSpecProperties,
  };

  return {action: 'update', updatedRecord: outputDoc};
};

/**
 * Adds the exchange token (fatuous) to mimic new format
 */
export const authV1toV2Migration: MigrationFunc = doc => {
  // Cast input document to V1 type
  const inputDoc = AuthRecordV1ExistingDocumentSchema.parse(doc);

  if (inputDoc.documentType === 'emailcode') {
    // pass through as is
    return {action: 'none'};
  } else {
    return {
      action: 'update',
      updatedRecord: {
        ...inputDoc,
        // Just put in fake data here to satisfy model
        exchangeTokenHash: 'fake',
        exchangeTokenUsed: true,
        // This is expired / invalid
        exchangeTokenExpiryTimestampMs: 0,
      } satisfies RefreshRecordV2ExistingDocument,
    };
  }
};

/**
 * Migration from V4 to V5 of the Auth database
 *
 * This is a no-op migration since V5 only adds a new document type
 * (long lived tokens) which won't exist in the V4 database, and doesn't
 * modify the structure of existing types
 */
export const authV4toV5Migration: MigrationFunc = doc => {
  // Parse the document to ensure it's a valid V4 document
  try {
    AuthRecordV4ExistingDocumentSchema.parse(doc);
  } catch (e) {
    console.warn(
      `Auth v4 to v5 migration detected an unparseable document. Doc: ${doc}. Id: ${doc._id}. Error: ${e}.`
    );
  }
  return {action: 'none'};
};

/**
 * Migration from V5 to V6 of the Auth database
 *
 * This is a no-op migration since V6 only adds new document types
 * (download grants and login lockouts) which won't exist in the V5 database,
 * and doesn't modify the structure of existing types.
 */
export const authV5toV6Migration: MigrationFunc = doc => {
  try {
    AuthRecordV5ExistingDocumentSchema.parse(doc);
  } catch (e) {
    console.warn(
      `Auth v5 to v6 migration detected an unparseable document. Doc: ${doc}. Id: ${doc._id}. Error: ${e}.`
    );
  }
  return {action: 'none'};
};

function isIsoDatetime(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function dataV1V2Warn(message: string) {
  if (!IS_TESTING) {
    console.warn(`[migrate] data v1→v2: ${message}`);
  }
}

/**
 * Data DB v1 → v2: add mandatory `updatedAt` on record and revision documents.
 *
 * Records take the current head revision's `updatedAt` or `created`. Revisions
 * take their own `created`. Last resort for either is the current time.
 * AVPs, attachments, and docs that already have `updatedAt` are left alone.
 */
export const dataV1toV2Migration: MigrationFunc = async (doc, context) => {
  if (
    doc !== null &&
    typeof doc === 'object' &&
    'updatedAt' in doc &&
    isIsoDatetime((doc as {updatedAt?: unknown}).updatedAt)
  ) {
    return {action: 'none'};
  }

  const now = new Date().toISOString();

  if (
    doc !== null &&
    typeof doc === 'object' &&
    'revision_format_version' in doc
  ) {
    const created = (doc as {created?: unknown}).created;
    const updatedAt = isIsoDatetime(created) ? created : now;
    if (updatedAt === now) {
      dataV1V2Warn(
        `revision ${doc._id} has no usable created timestamp; using current time`
      );
    }
    return {
      action: 'update',
      updatedRecord: {
        ...doc,
        updatedAt,
      },
    };
  }

  if (
    doc !== null &&
    typeof doc === 'object' &&
    'record_format_version' in doc
  ) {
    const heads = (doc as {heads?: unknown}).heads;
    const headId =
      Array.isArray(heads) && typeof heads[0] === 'string'
        ? heads[0]
        : undefined;

    let updatedAt = now;
    if (!headId) {
      dataV1V2Warn(
        `record ${doc._id} has no heads[0]; using current time for updatedAt`
      );
    } else if (!context?.db) {
      dataV1V2Warn(
        `record ${doc._id} has head ${headId} but no db on migration context; using current time`
      );
    } else {
      try {
        const head = (await context.db.get(headId)) as {
          updatedAt?: unknown;
          created?: unknown;
        };
        if (isIsoDatetime(head.updatedAt)) {
          updatedAt = head.updatedAt;
        } else if (isIsoDatetime(head.created)) {
          updatedAt = head.created;
        } else {
          dataV1V2Warn(
            `record ${doc._id} head ${headId} has no usable timestamp; using current time`
          );
        }
      } catch (err) {
        dataV1V2Warn(
          `record ${doc._id} head ${headId} unreadable (${
            err instanceof Error ? err.message : String(err)
          }); using current time`
        );
      }
    }

    return {
      action: 'update',
      updatedRecord: {
        ...doc,
        updatedAt,
      },
    };
  }

  return {action: 'none'};
};

// If we want to promote a database for migration- increment the targetVersion
// and ensure a migration is defined.
export const DB_TARGET_VERSIONS: DBTargetVersions = {
  [DatabaseType.AUTH]: {defaultVersion: 1, targetVersion: 6},
  // DATA v2: updatedAt ({@link dataV1toV2Migration}).
  // DATA v3: sync ACL fields ({@link dataV2toV3Migration} + {@link dataV2toV3BeforeDatabase}).
  // New DBs already populate ACL fields on write; migrator is a no-op on docs
  // with valid ACL fields and still ensures FAIMS ACL ddocs when `_design/acl` exists.
  [DatabaseType.DATA]: {defaultVersion: 1, targetVersion: 3},
  [DatabaseType.INVITES]: {defaultVersion: 1, targetVersion: 4},
  [DatabaseType.PEOPLE]: {defaultVersion: 1, targetVersion: 5},
  [DatabaseType.PROJECTS]: {defaultVersion: 1, targetVersion: 5},
  [DatabaseType.TEMPLATES]: {defaultVersion: 1, targetVersion: 6},
  [DatabaseType.TEAMS]: {defaultVersion: 1, targetVersion: 1},
  [DatabaseType.MAP_ASSETS]: {defaultVersion: 1, targetVersion: 1},
  [DatabaseType.TOMBSTONE]: {defaultVersion: 1, targetVersion: 1},
};

export const DB_MIGRATIONS: MigrationDetails[] = [
  {
    dbType: DatabaseType.DATA,
    from: 2,
    to: 3,
    description:
      'DATA sync ACL: populate acl:creator/acl:inherit, patch dbacl when proxy _design/acl exists, ensure _design/faims_acl_shape',
    migrationFunction: dataV2toV3Migration,
    beforeDatabase: dataV2toV3BeforeDatabase,
  },
  {
    dbType: DatabaseType.PEOPLE,
    from: 1,
    to: 2,
    description: 'Updates the people database to use new permissions models',
    migrationFunction: peopleV1toV2Migration,
  },
  {
    dbType: DatabaseType.PEOPLE,
    from: 2,
    to: 3,
    description: 'Adds empty teams field',
    migrationFunction: peopleV2toV3Migration,
  },
  {
    dbType: DatabaseType.PEOPLE,
    from: 3,
    to: 4,
    description:
      'Adds email verification field for emails - defaulting to false',
    migrationFunction: peopleV3toV4Migration,
  },
  {
    dbType: DatabaseType.PEOPLE,
    from: 4,
    to: 5,
    description:
      'Adds optional disabled flag for user accounts (defaults existing to active)',
    migrationFunction: peopleV4toV5Migration,
  },
  {
    dbType: DatabaseType.INVITES,
    from: 1,
    to: 2,
    description:
      "Refactors the invites database to use a typed Role enum for new permissions system, removes records it can't understand",
    migrationFunction: invitesV1toV2Migration,
  },
  {
    dbType: DatabaseType.PROJECTS,
    from: 1,
    to: 2,
    description:
      'Renames and cleans up the projects DB and adds the status enum field.',
    migrationFunction: projectsV1toV2Migration,
  },
  {
    dbType: DatabaseType.PROJECTS,
    from: 2,
    to: 3,
    description:
      'Widens project status from ProjectStatusV2 to ProjectStatus (adds ARCHIVED).',
    migrationFunction: projectsV2toV3Migration,
  },
  {
    dbType: DatabaseType.PROJECTS,
    from: 3,
    to: 4,
    description:
      'Inlines metadata DB + ui-specification into Project.uiSpecification; adds description and audit fields; removes metadataDb.',
    migrationFunction: projectsV3toV4Migration,
  },
  {
    dbType: DatabaseType.PROJECTS,
    from: 4,
    to: 5,
    description:
      'Adds mandatory uiSpecProperties (schemaVersion + SHA-256 hash) so listings can omit uiSpecification.',
    migrationFunction: projectsV4toV5Migration,
  },
  {
    dbType: DatabaseType.INVITES,
    from: 2,
    to: 3,
    description:
      'Overhauls migrations to be more generic and allow for team vs project invites. Includes logging information, expiry and uses.',
    migrationFunction: invitesV2toV3Migration,
  },
  {
    dbType: DatabaseType.TEMPLATES,
    from: 1,
    to: 2,
    description:
      'Adds the name property to the template document (from the metadata)',
    migrationFunction: templatesV1toV2Migration,
  },
  {
    dbType: DatabaseType.TEMPLATES,
    from: 2,
    to: 3,
    description:
      'Adds top-level archived flag; removes metadata.project_status (any value)',
    migrationFunction: templatesV2toV3Migration,
  },
  {
    dbType: DatabaseType.TEMPLATES,
    from: 3,
    to: 4,
    description:
      'Adds isPublic flag for template visibility (existing templates default to private)',
    migrationFunction: templatesV3toV4Migration,
  },
  {
    dbType: DatabaseType.TEMPLATES,
    from: 4,
    to: 5,
    description:
      'Inlines template metadata + ui-specification into Template.uiSpecification; adds description and audit fields.',
    migrationFunction: templatesV4toV5Migration,
  },
  {
    dbType: DatabaseType.TEMPLATES,
    from: 5,
    to: 6,
    description:
      'Adds mandatory uiSpecProperties (schemaVersion + SHA-256 hash) so listings can omit uiSpecification.',
    migrationFunction: templatesV5toV6Migration,
  },
  {
    dbType: DatabaseType.AUTH,
    from: 1,
    to: 2,
    description: 'Adds the exchange token property to refresh tokens',
    migrationFunction: authV1toV2Migration,
  },
  {
    dbType: DatabaseType.AUTH,
    from: 2,
    to: 3,
    description:
      'No-op migration to prompt V3 of schema which includes the new verification email document.',
    migrationFunction: authV2toV3Migration,
  },
  {
    dbType: DatabaseType.AUTH,
    from: 3,
    to: 4,
    description:
      'Adds a created timestamp to email codes such that we can determine rate limiting',
    migrationFunction: authV3toV4Migration,
  },
  {
    dbType: DatabaseType.AUTH,
    from: 4,
    to: 5,
    description:
      'No-op migration to prompt V5 of schema which includes the new long lived token document.',
    migrationFunction: authV4toV5Migration,
  },
  {
    dbType: DatabaseType.AUTH,
    from: 5,
    to: 6,
    description:
      'No-op migration to prompt V6 of schema which includes download grants and login lockout documents.',
    migrationFunction: authV5toV6Migration,
  },
  {
    dbType: DatabaseType.INVITES,
    from: 3,
    to: 4,
    description:
      "Introduces global invites which don't refer to a specific resource.",
    migrationFunction: invitesV3toV4Migration,
  },
  {
    dbType: DatabaseType.DATA,
    from: 1,
    to: 2,
    description:
      'Adds updatedAt on record and revision documents (from head revision, else now).',
    migrationFunction: dataV1toV2Migration,
  },
];
