// SPDX-License-Identifier: Apache-2.0
/**
 * Per-document CouchDB sync ACL helpers for project data DBs (`data-{projectId}`).
 *
 * `couch-auth-proxy` owns the `_design/acl` map function and protocol
 * `validate_doc_update` (installed when the proxy first accesses a DB). FAIMS
 * owns policy: this module computes project-wide `dbacl` role lists (`_r`,
 * `_w`, `_d` from `*_ALL_PROJECT_RECORDS`), builds per-document `acl:creator`
 * and `acl:inherit` fields for record graphs, and patches `dbacl` onto an
 * existing `_design/acl` document without touching proxy-owned fields.
 *
 * Architecture and operations docs:
 * - `docs/developer/docs/source/markdown/Authorisation/SyncAccessControl.md`
 * - `docs/developer/docs/source/markdown/Authorisation/CouchAuthProxyDeployment.md`
 */

import {Action, necessaryActionToCouchRoleList} from '../../permission';
import {isConflictError, isNotFoundError} from '../utils';
import {ensureFaimsAclShapeDesignDoc} from './faimsAclShape';

/**
 * Synthetic `acl:creator` set by DATA v2→v3 when a legacy doc has no
 * `created_by`. Keeps the document closed to guests while ALL-capable roles
 * still reach it via `dbacl`.
 */
export const ACL_ORPHAN_CREATOR = '__faims_acl_orphan__';

/** Prefix for project data Couch databases (`data-{projectId}`). */
export const DATA_DB_NAME_PREFIX = 'data-';

/**
 * Project-scoped overlay written to `_design/acl.dbacl`.
 * Each list contains grant tokens (`r-{role}` / `u-{user}`) allowed to act on
 * any document in the database during sync. Guests (my-only access) are
 * intentionally omitted and sync only via document `acl:creator` / `acl:inherit`.
 */
export type DbAclOverlay = {
  /** Roles/users that may read any doc (from `READ_ALL_PROJECT_RECORDS`). */
  _r: string[];
  /** Roles/users that may write any doc (from `EDIT_ALL_PROJECT_RECORDS`). */
  _w: string[];
  /** Roles/users that may delete any doc (from `DELETE_ALL_PROJECT_RECORDS`). */
  _d: string[];
};

/** Proxy ACL owner field for a `rec-*` document (`acl:creator` ≠ FAIMS `created_by`). */
export type RecordAclFields = {'acl:creator': string};

/**
 * Proxy ACL fields for child documents in a record graph (`frev-*`, `avp-*`,
 * attachments). `acl:inherit` points at the parent `rec-*` id so the proxy
 * inherits grants from the record (distinct from FAIMS `relationship.parent`
 * and revision `parents[]`).
 */
export type ChildAclFields = {'acl:creator': string; 'acl:inherit': string};

export type EnsureDataDbAclOverlayResult =
  | {status: 'unchanged'}
  | {status: 'updated'}
  | {
      /** Proxy has not installed `_design/acl` yet — FAIMS will not invent it. */
      status: 'missing_proxy_ddoc';
    };

/**
 * `couch-auth-proxy` interprets bare grant strings as `u-…` unless they carry
 * a `u-` or `r-` prefix, so role grants must be prefixed with `r-`.
 */
export function toProxyRoleGrant(role: string): string {
  if (role.startsWith('r-') || role.startsWith('u-')) {
    return role;
  }
  return `r-${role}`;
}

/**
 * Derive `dbacl.{_r,_w,_d}` from FAIMS RBAC for one project.
 * Includes only `*_ALL_PROJECT_RECORDS` roles; guests (my-only) are omitted.
 */
export function buildDbAclOverlay(projectId: string): DbAclOverlay {
  return {
    _r: necessaryActionToCouchRoleList({
      action: Action.READ_ALL_PROJECT_RECORDS,
      resourceId: projectId,
    }).map(toProxyRoleGrant),
    _w: necessaryActionToCouchRoleList({
      action: Action.EDIT_ALL_PROJECT_RECORDS,
      resourceId: projectId,
    }).map(toProxyRoleGrant),
    _d: necessaryActionToCouchRoleList({
      action: Action.DELETE_ALL_PROJECT_RECORDS,
      resourceId: projectId,
    }).map(toProxyRoleGrant),
  };
}

/** Build the ACL fields for a `rec-*` document. */
export function recordAclFields(createdBy: string): RecordAclFields {
  return {'acl:creator': createdBy};
}

/**
 * Build the ACL fields for a child document in a record graph (`frev-*`,
 * `avp-*`, attachments). `acl:inherit` is the record document id used by
 * `couch-auth-proxy` to inherit permissions, distinct from FAIMS
 * `relationship.parent` and revision `parents[]`.
 */
export function childAclFields(args: {
  createdBy: string;
  recordId: string;
}): ChildAclFields {
  return {'acl:creator': args.createdBy, 'acl:inherit': args.recordId};
}

/**
 * Normalise a Pouch/Couch database name to the bare Couch id.
 *
 * Remote Pouch handles expose `db.name` as a full URL
 * (`http://host:5984/data-{id}`); migrations and ACL helpers need the logical
 * name (`data-{id}`).
 */
export function logicalCouchDbName(dbName: string): string {
  const trimmed = dbName.replace(/\/+$/, '');
  const slash = trimmed.lastIndexOf('/');
  const bare =
    slash >= 0 ? decodeURIComponent(trimmed.slice(slash + 1)) : trimmed;
  const query = bare.indexOf('?');
  return query >= 0 ? bare.slice(0, query) : bare;
}

/**
 * Extract project id from a data DB name (`data-{projectId}`).
 * Accepts bare names or remote Pouch URLs ending in `/data-{projectId}`.
 * Returns undefined when the name does not match.
 */
export function projectIdFromDataDbName(dbName: string): string | undefined {
  const name = logicalCouchDbName(dbName);
  if (!name.startsWith(DATA_DB_NAME_PREFIX)) {
    return undefined;
  }
  const projectId = name.slice(DATA_DB_NAME_PREFIX.length);
  return projectId.length > 0 ? projectId : undefined;
}

function dbAclListsEqual(a: unknown, b: DbAclOverlay): boolean {
  if (!a || typeof a !== 'object') return false;
  const overlay = a as Partial<DbAclOverlay>;
  const same = (left: unknown, right: string[]) =>
    Array.isArray(left) &&
    left.length === right.length &&
    left.every((v, i) => v === right[i]);
  return (
    same(overlay._r, b._r) && same(overlay._w, b._w) && same(overlay._d, b._d)
  );
}

/**
 * Populate missing or mismatched DATA ACL fields on a document (pure).
 *
 * Used by DATA v2→v3 (`dataV2toV3Migration`) and backup restore so documents
 * without ACL fields cannot re-enter after proxy deployment:
 * - record docs (`rec-*` / `record_format_version`): set `acl:creator` from
 *   `created_by`, else {@link ACL_ORPHAN_CREATOR}
 * - child graph docs with `record_id`: set `acl:creator` the same way and
 *   `acl:inherit = record_id` (proxy inheritance; not FAIMS relationship.parent)
 * - `_design/*` and already-correct docs: no-op (`null`)
 *
 * Returns a shallow-cloned updated doc, or `null` when already correct.
 */
export function applyDataDocumentAclFields(
  doc: Record<string, unknown>
): Record<string, unknown> | null {
  if (typeof doc._id === 'string' && doc._id.startsWith('_design/')) {
    return null;
  }

  let needsUpdate = false;
  const updated: Record<string, unknown> = {...doc};

  const isRecord =
    typeof doc._id === 'string' &&
    (doc._id.startsWith('rec-') || doc.record_format_version !== undefined);

  const resolveCreator = (): string => {
    if (typeof doc.created_by === 'string' && doc.created_by.length > 0) {
      return doc.created_by;
    }
    return ACL_ORPHAN_CREATOR;
  };

  if (isRecord) {
    if (
      typeof doc['acl:creator'] !== 'string' ||
      doc['acl:creator'].length === 0
    ) {
      updated['acl:creator'] = resolveCreator();
      needsUpdate = true;
    }
  } else if (typeof doc.record_id === 'string' && doc.record_id.length > 0) {
    if (
      typeof doc['acl:creator'] !== 'string' ||
      doc['acl:creator'].length === 0
    ) {
      updated['acl:creator'] = resolveCreator();
      needsUpdate = true;
    }
    if (
      typeof doc['acl:inherit'] !== 'string' ||
      doc['acl:inherit'] !== doc.record_id
    ) {
      updated['acl:inherit'] = doc.record_id;
      needsUpdate = true;
    }
  }

  return needsUpdate ? updated : null;
}

/**
 * Patch project-scoped `dbacl` onto an existing proxy-managed `_design/acl`,
 * then ensure FAIMS `_design/faims_acl_shape`.
 *
 * Never installs or rewrites the proxy map / protocol validate_doc_update /
 * `version`. If the ddoc is absent, returns `missing_proxy_ddoc` after still
 * ensuring the FAIMS shape doc — callers that need the proxy ddoc must **warm**
 * couch-auth-proxy first: ping the DB via the public (proxy) URL so
 * `ACL_AUTO_INSTALL` can create `_design/acl`. Admin traffic on the internal
 * Couch URL bypasses the proxy and never triggers that install.
 */
export async function ensureDataDbAclOverlay({
  db,
  projectId,
}: {
  db: {
    get: (id: string) => Promise<Record<string, unknown>>;
    put: (doc: Record<string, unknown>) => Promise<unknown>;
  };
  projectId: string;
}): Promise<EnsureDataDbAclOverlayResult> {
  const expected = buildDbAclOverlay(projectId);
  const maxAttempts = 3;
  let result: EnsureDataDbAclOverlayResult = {status: 'missing_proxy_ddoc'};

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const existing = await db.get('_design/acl');
      if (dbAclListsEqual(existing.dbacl, expected)) {
        result = {status: 'unchanged'};
        break;
      }
      await db.put({
        ...existing,
        dbacl: expected,
      });
      result = {status: 'updated'};
      break;
    } catch (err: unknown) {
      if (isNotFoundError(err)) {
        result = {status: 'missing_proxy_ddoc'};
        break;
      }
      if (isConflictError(err) && attempt < maxAttempts - 1) {
        continue;
      }
      throw err;
    }
  }

  await ensureFaimsAclShapeDesignDoc({db});
  return result;
}
