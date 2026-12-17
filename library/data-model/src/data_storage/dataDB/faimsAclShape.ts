// SPDX-License-Identifier: Apache-2.0
/**
 * FAIMS design document (`_design/faims_acl_shape`) that enforces the integrity
 * of the FAIMS fields wired into `couch-auth-proxy` (`ACL_FIELD_ID_CREATOR=created_by`
 * and `ACL_FIELD_ID_INHERIT=record_id`) on project data DBs.
 *
 * CouchDB runs `validate_doc_update` from every design document on each write.
 * Keeping FAIMS document-type semantics here (separate from proxy-owned
 * `_design/acl`) keeps FAIMS schema rules out of the standalone proxy.
 *
 * Rules enforced here for non-admin writes (design docs and `_admin` are exempt):
 * - Explicit per-doc grant arrays (`acl:rwd`, `acl:rw`, `acl:r`) are forbidden;
 *   FAIMS manages sync visibility solely via `created_by`, `record_id`, and `dbacl`.
 * - Every non-deleted document must have a non-empty `created_by`, and
 *   `created_by` is immutable on updates (closes stripping on update).
 * - Document classification (`rec-*` / `record_format_version` vs child docs
 *   `frev-*` / `avp-*` / `att-*` / `*_format_version`) cannot be ambiguous.
 * - Record documents must never set `record_id` (root records do not inherit).
 * - Child documents must have a non-empty `record_id`.
 * - Any `record_id` present must be a non-empty string that neither references
 *   the document itself nor a `_design/*` document, and `record_id` is
 *   immutable on updates (no reparenting, stripping, or retroactive inheritance).
 * - CouchDB tombstones (`_deleted: true`) may omit body fields, but may not
 *   mutate `created_by` or `record_id` if present.
 *
 * Creator-matches-caller on create is enforced by `couch-auth-proxy` via
 * `ACL_REQUIRE_CREATOR=true` in `_design/acl` (and by `_design/permissions`).
 * See `docs/developer/docs/source/markdown/Authorisation/SyncAccessControl.md`.
 */
import {
  convertToCouchDBString,
  isPouchConflict,
  isPouchNotFound,
} from '../utils';

/** Minimal PouchDB/CouchDB handle needed for ACL design-doc reads and writes. */
export interface AclDbHandle {
  get(id: string): Promise<unknown>;
  put<Model extends {} = Record<string, unknown>>(
    doc: PouchDB.Core.PutDocument<Model>
  ): Promise<unknown>;
}

type CouchVduFn = (
  newDoc: Record<string, unknown>,
  oldDoc: Record<string, unknown>,
  userCtx: {name?: string | null; roles?: string[]},
  _secObj: Record<string, unknown>
) => void;

/** Design doc id installed on every project data DB. */
export const FAIMS_ACL_SHAPE_DDOC_ID = '_design/faims_acl_shape';

/**
 * Bump when the `validate_doc_update` body changes so ensure/repair rewrites
 * existing design documents.
 * 2.1.0: validate `created_by` and `record_id` directly for couch-auth-proxy
 *        2.1.0 configurable ACL field IDs (`ACL_FIELD_ID_CREATOR=created_by`,
 *        `ACL_FIELD_ID_INHERIT=record_id`).
 */
export const FAIMS_ACL_SHAPE_DDOC_VERSION = '2.1.0';

/**
 * Enforces FAIMS `created_by` and `record_id` ACL field integrity for non-admin
 * writes. Design docs and `_admin` are exempt.
 *
 * Written as a JS function and stringified via {@link convertToCouchDBString}
 * (same pattern as authDB / dataDB design docs). Body must stay Couch-safe:
 * no imports, closures, or TypeScript-only syntax.
 */
const FAIMS_ACL_SHAPE_VALIDATE_DOC_UPDATE_SOURCE = convertToCouchDBString(((
  newDoc,
  oldDoc,
  userCtx,
  _secObj
) => {
  const roles = (userCtx && userCtx.roles) || [];
  if (roles.indexOf('_admin') >= 0) return;

  const docId = typeof newDoc._id === 'string' ? newDoc._id : '';
  if (docId.startsWith('_design')) return;

  // Forbid explicit per-doc grant arrays (FAIMS uses created_by + record_id + dbacl).
  if (
    newDoc['acl:rwd'] !== undefined ||
    newDoc['acl:rw'] !== undefined ||
    newDoc['acl:r'] !== undefined
  ) {
    throw {
      forbidden: 'Explicit acl:rwd, acl:rw, and acl:r fields are not allowed.',
    };
  }

  const hasLiveOldDoc = !!(oldDoc && !oldDoc._deleted);

  // CouchDB tombstones ({_id, _rev, _deleted: true}) omit body fields.
  // Allow deletions to omit fields, but forbid mutating created_by or
  // record_id if present on the delete payload.
  if (newDoc._deleted) {
    if (
      hasLiveOldDoc &&
      typeof oldDoc.created_by === 'string' &&
      oldDoc.created_by &&
      newDoc.created_by !== undefined &&
      newDoc.created_by !== oldDoc.created_by
    ) {
      throw {forbidden: 'Document created_by cannot be changed.'};
    }
    if (
      hasLiveOldDoc &&
      newDoc.record_id !== undefined &&
      newDoc.record_id !== oldDoc.record_id
    ) {
      throw {forbidden: 'Document record_id cannot be changed.'};
    }
    return;
  }

  // Creator field (ACL_FIELD_ID_CREATOR=created_by): required non-empty
  // string on every non-deleted document so no doc falls back to open read.
  if (typeof newDoc.created_by !== 'string' || !newDoc.created_by.trim()) {
    throw {forbidden: 'Document must have a non-empty created_by.'};
  }

  // Immutable creator on updates (prevents stripping or changing created_by).
  if (
    hasLiveOldDoc &&
    typeof oldDoc.created_by === 'string' &&
    oldDoc.created_by &&
    newDoc.created_by !== oldDoc.created_by
  ) {
    throw {forbidden: 'Document created_by cannot be changed.'};
  }

  // Classify FAIMS record vs child documents (revisions, AVPs, attachments).
  const isRecord =
    newDoc.record_format_version !== undefined || docId.startsWith('rec-');
  const isChild =
    newDoc.revision_format_version !== undefined ||
    newDoc.avp_format_version !== undefined ||
    newDoc.attach_format_version !== undefined ||
    /^(frev|avp|att)-/.test(docId);

  if (isRecord && isChild) {
    throw {
      forbidden: 'Document cannot be both a record and a child document.',
    };
  }

  // Root records must never set record_id (ACL_FIELD_ID_INHERIT=record_id).
  if (isRecord && newDoc.record_id !== undefined) {
    throw {forbidden: 'Record document must not set record_id.'};
  }

  // Child documents must inherit from their parent record via record_id.
  if (isChild) {
    if (typeof newDoc.record_id !== 'string' || !newDoc.record_id.trim()) {
      throw {forbidden: 'Child document must have a non-empty record_id.'};
    }
  }

  // Any record_id present must be a valid non-empty non-self non-design doc id.
  if (newDoc.record_id !== undefined) {
    if (typeof newDoc.record_id !== 'string' || !newDoc.record_id.trim()) {
      throw {forbidden: 'Document record_id must be a non-empty string.'};
    }
    if (newDoc.record_id === docId) {
      throw {forbidden: 'Document record_id must not reference itself.'};
    }
    if (newDoc.record_id.startsWith('_design')) {
      throw {
        forbidden: 'Document record_id must not reference a design doc.',
      };
    }
  }

  // Immutable record_id on updates (cannot reparent, strip, or retroactively add).
  if (hasLiveOldDoc && newDoc.record_id !== oldDoc.record_id) {
    throw {forbidden: 'Document record_id cannot be changed.'};
  }
}) satisfies CouchVduFn);

/**
 * Build the `_design/faims_acl_shape` design document for a project data DB.
 *
 * Its `validate_doc_update` enforces the integrity and immutability of
 * `created_by` and `record_id` (and forbids explicit `acl:r*` grant arrays)
 * for non-admin writes.
 */
export function faimsAclShapeDocument(): {
  _id: typeof FAIMS_ACL_SHAPE_DDOC_ID;
  language: 'javascript';
  version: string;
  validate_doc_update: string;
} {
  return {
    _id: FAIMS_ACL_SHAPE_DDOC_ID,
    language: 'javascript',
    version: FAIMS_ACL_SHAPE_DDOC_VERSION,
    validate_doc_update: FAIMS_ACL_SHAPE_VALIDATE_DOC_UPDATE_SOURCE,
  };
}

/**
 * Ensure `_design/faims_acl_shape` exists with the current `validate_doc_update`.
 * Idempotent.
 */
export async function ensureFaimsAclShapeDesignDoc({
  db,
}: {
  db: AclDbHandle;
}): Promise<void> {
  const fresh = faimsAclShapeDocument();
  const maxAttempts = 3;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const existing = (await db.get(FAIMS_ACL_SHAPE_DDOC_ID)) as {
        _rev?: string;
        version?: unknown;
        validate_doc_update?: unknown;
      };
      if (
        existing.version === fresh.version &&
        existing.validate_doc_update === fresh.validate_doc_update
      ) {
        return;
      }
      await db.put({
        ...fresh,
        _rev: existing._rev,
      });
      return;
    } catch (err: unknown) {
      if (isPouchNotFound(err)) {
        try {
          await db.put(fresh);
          return;
        } catch (putErr: unknown) {
          if (isPouchConflict(putErr) && attempt < maxAttempts - 1) {
            continue;
          }
          throw putErr;
        }
      }
      if (isPouchConflict(err) && attempt < maxAttempts - 1) {
        continue;
      }
      throw err;
    }
  }
}
