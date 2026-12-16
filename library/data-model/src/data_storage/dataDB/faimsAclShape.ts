// SPDX-License-Identifier: Apache-2.0
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-nocheck
/**
 * FAIMS design document (`_design/faims_acl_shape`) that enforces
 * child-document ACL inheritance (`record_id` → `acl:inherit`) on project data
 * DBs.
 *
 * CouchDB runs `validate_doc_update` from every design document on each write.
 * Keeping this rule separate from `_design/acl` (owned by `couch-auth-proxy`)
 * keeps FAIMS field semantics out of the standalone proxy.
 *
 * Rule enforced here: for non-admin writes, whenever `record_id` is set on a
 * document, `acl:inherit` must equal `record_id`.
 *
 * Requiring `acl:creator` on create is enforced by `couch-auth-proxy` via
 * `ACL_REQUIRE_CREATOR` in `_design/acl`. See
 * `docs/developer/docs/source/markdown/Authorisation/SyncAccessControl.md`.
 */
import {
  convertToCouchDBString,
  isConflictError,
  isNotFoundError,
} from '../utils';

/** Design doc id installed on every project data DB. */
export const FAIMS_ACL_SHAPE_DDOC_ID = '_design/faims_acl_shape';

/**
 * Bump when the `validate_doc_update` body changes so ensure/repair rewrites
 * existing design documents.
 * 2.0.0: namespaced `acl:inherit` (couch-auth-proxy 2.0.0 schema).
 */
export const FAIMS_ACL_SHAPE_DDOC_VERSION = '2.0.0';

/**
 * Rejects non-admin writes where a child document (`record_id` set) does not
 * point `acl:inherit` at that record. Design docs and `_admin` are exempt.
 *
 * Written as a JS function and stringified via {@link convertToCouchDBString}
 * (same pattern as authDB / dataDB design docs). Body must stay Couch-safe:
 * no imports, closures, or TypeScript-only syntax.
 */
const FAIMS_ACL_SHAPE_VALIDATE_DOC_UPDATE_SOURCE = convertToCouchDBString(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  (newDoc, oldDoc, userCtx, _secObj) => {
    const roles = userCtx.roles || [];
    if (roles.indexOf('_admin') >= 0) return;
    if (/^_design/.test(newDoc._id || '')) return;
    if (typeof newDoc.record_id === 'string' && newDoc.record_id) {
      if (
        typeof newDoc['acl:inherit'] !== 'string' ||
        newDoc['acl:inherit'] !== newDoc.record_id
      ) {
        throw {forbidden: 'Child document acl:inherit must equal record_id.'};
      }
    }
  }
);

/**
 * Build the `_design/faims_acl_shape` design document for a project data DB.
 *
 * Its `validate_doc_update` rejects non-admin writes where a document sets
 * `record_id` without matching `acl:inherit === record_id`, ensuring child
 * documents (revisions, AVPs, attachments) always inherit sync permissions
 * from their parent record.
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
  db: {
    get: (id: string) => Promise<Record<string, unknown>>;
    put: (doc: Record<string, unknown>) => Promise<unknown>;
  };
}): Promise<void> {
  const fresh = faimsAclShapeDocument();
  const maxAttempts = 3;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const existing = await db.get(FAIMS_ACL_SHAPE_DDOC_ID);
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
      if (isNotFoundError(err)) {
        try {
          await db.put(fresh);
          return;
        } catch (putErr: unknown) {
          if (isConflictError(putErr) && attempt < maxAttempts - 1) {
            continue;
          }
          throw putErr;
        }
      }
      if (isConflictError(err) && attempt < maxAttempts - 1) {
        continue;
      }
      throw err;
    }
  }
}
