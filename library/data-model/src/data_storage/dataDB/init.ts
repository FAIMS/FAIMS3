// SPDX-License-Identifier: Apache-2.0
import {InitialisationContent} from '../utils';
import {DataDBSecurityDocument} from './security';
import {dataDbDesignDocuments} from './design';

export type DataDbInitialisationConfig = {
  // What is the ID of the project for scoping roles
  projectId: string;
};

/**
 * Design and security documents for one project's data DB. The startup
 * migration fingerprint hashes this payload with a placeholder project id so
 * the digest does not depend on a live survey.
 *
 * Does **not** install couch-auth-proxy `_design/acl` — the proxy auto-installs
 * that on first ACL-scoped access through the public URL (`ACL_AUTO_INSTALL`).
 * Conductor **warms** the proxy (admin `GET` via `COUCHDB_PUBLIC_URL` so
 * `_design/acl` is installed), then patches project `dbacl` via
 * {@link ensureDataDbAclOverlay}.
 */
export function initDataDB({
  projectId,
}: DataDbInitialisationConfig): InitialisationContent {
  return {
    designDocuments: [
      dataDbDesignDocuments.attachmentFilterDocument,
      dataDbDesignDocuments.indexDocument,
      dataDbDesignDocuments.permissionsDocument(projectId),
      dataDbDesignDocuments.recordAuditDocument,
      // Enforces `created_by` / `record_id` ACL field integrity; require-creator is proxy env
      dataDbDesignDocuments.faimsAclShapeDocument(),
    ],
    securityDocument: DataDBSecurityDocument({projectId}),
  };
}
