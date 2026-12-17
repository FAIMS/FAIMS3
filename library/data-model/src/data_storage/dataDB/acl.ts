// SPDX-License-Identifier: Apache-2.0
/**
 * Per-document CouchDB sync ACL helpers for project data DBs (`data-{projectId}`).
 *
 * `couch-auth-proxy` (v2.1+) owns the `_design/acl` map function and protocol
 * `validate_doc_update` (installed when the proxy first accesses a DB), and is
 * configured with `ACL_FIELD_ID_CREATOR=created_by` and
 * `ACL_FIELD_ID_INHERIT=record_id` so it reads FAIMS's existing record-graph
 * fields directly without extra per-document ACL fields or data migrations.
 *
 * FAIMS owns policy: this module computes project-wide `dbacl` role lists
 * (`_r`, `_w`, `_d` from `*_ALL_PROJECT_RECORDS`), patches `dbacl` onto an
 * existing `_design/acl` document without touching proxy-owned fields, and
 * ensures `_design/faims_acl_shape` to enforce `created_by` / `record_id`
 * integrity on non-admin writes.
 *
 * Architecture and operations docs:
 * - `docs/developer/docs/source/markdown/Authorisation/SyncAccessControl.md`
 * - `docs/developer/docs/source/markdown/Authorisation/CouchAuthProxyDeployment.md`
 */

import {Action, necessaryActionToCouchRoleList} from '../../permission';
import {isPouchConflict, isPouchNotFound} from '../utils';
import {type AclDbHandle, ensureFaimsAclShapeDesignDoc} from './faimsAclShape';

export type {AclDbHandle};

/** Prefix for project data Couch databases (`data-{projectId}`). */
export const DATA_DB_NAME_PREFIX = 'data-';

/**
 * FAIMS creator field name configured on `couch-auth-proxy` v2.1+ via
 * `ACL_FIELD_ID_CREATOR`.
 */
export const ACL_CREATOR_FIELD = 'created_by';

/**
 * FAIMS parent-record field name configured on `couch-auth-proxy` v2.1+ via
 * `ACL_FIELD_ID_INHERIT`.
 */
export const ACL_INHERIT_FIELD = 'record_id';

/**
 * Project-scoped overlay written to `_design/acl.dbacl`.
 * Each list contains grant tokens (`r-{role}` / `u-{user}`) allowed to act on
 * any document in the database during sync. Guests (my-only access) are
 * intentionally omitted and sync only via document `created_by` / `record_id`.
 */
export type DbAclOverlay = {
  /** Roles/users that may read any doc (from `READ_ALL_PROJECT_RECORDS`). */
  _r: string[];
  /** Roles/users that may write any doc (from `EDIT_ALL_PROJECT_RECORDS`). */
  _w: string[];
  /** Roles/users that may delete any doc (from `DELETE_ALL_PROJECT_RECORDS`). */
  _d: string[];
};

/** Outcome of patching `dbacl` onto a project data DB's `_design/acl`. */
export type EnsureDataDbAclOverlayResult =
  | {status: 'unchanged'}
  | {status: 'updated'}
  | {
      /** Proxy has not installed `_design/acl` yet — FAIMS will not invent it. */
      status: 'missing_proxy_ddoc';
    };

/**
 * Prefix a CouchDB role token with `r-` for `couch-auth-proxy` `dbacl` lists.
 *
 * `couch-auth-proxy` interprets bare grant strings as `u-…` unless they carry
 * a `u-` or `r-` prefix, so role grants must always be prefixed with `r-`
 * (including when a project id itself begins with `r-` or `u-`, e.g.
 * `r-site||PROJECT_CONTRIBUTOR` → `r-r-site||PROJECT_CONTRIBUTOR`).
 */
export function toProxyRoleGrant(role: string): string {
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

/**
 * Normalise a Pouch/Couch database name to the bare Couch id.
 *
 * Remote Pouch handles expose `db.name` as a full URL
 * (`http://host:5984/data-{id}`); ACL helpers need the logical name
 * (`data-{id}`).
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

/** True when `a` is an object whose `_r`, `_w`, and `_d` grant lists exactly match `b`. */
export function dbAclListsEqual(a: unknown, b: DbAclOverlay): boolean {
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
 * Patch project-scoped `dbacl` onto an existing proxy-managed `_design/acl`,
 * then ensure FAIMS `_design/faims_acl_shape` (unless `ensureShapeDoc: false`).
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
  ensureShapeDoc = true,
}: {
  db: AclDbHandle;
  projectId: string;
  /** Ensure `_design/faims_acl_shape` as well (default true; pass false when `initDataDB` already ran). */
  ensureShapeDoc?: boolean;
}): Promise<EnsureDataDbAclOverlayResult> {
  const expected = buildDbAclOverlay(projectId);
  const maxAttempts = 3;
  let result: EnsureDataDbAclOverlayResult = {status: 'missing_proxy_ddoc'};

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const existing = (await db.get('_design/acl')) as {
        _id: string;
        _rev?: string;
        dbacl?: unknown;
        [key: string]: unknown;
      };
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
      if (isPouchNotFound(err)) {
        result = {status: 'missing_proxy_ddoc'};
        break;
      }
      if (isPouchConflict(err) && attempt < maxAttempts - 1) {
        continue;
      }
      throw err;
    }
  }

  if (ensureShapeDoc) {
    await ensureFaimsAclShapeDesignDoc({db});
  }
  return result;
}
