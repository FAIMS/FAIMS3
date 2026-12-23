// SPDX-License-Identifier: Apache-2.0
/**
 * React Query key prefixes and builders for the app.
 *
 * A key that holds one notebook's data starts [prefix, projectId, ...] and its
 * prefix is listed in PROJECT_SCOPED_PREFIXES, so removing the notebook clears
 * it. This module imports nothing, so any module can use it without a cycle.
 */

export const QUERY_KEY_PREFIX = {
  recordList: 'allrecords',
  hydration: 'recordhydration',
  overviewMapRecord: 'overview-map-record',
  recordFeatures: 'record-features',
  recordAudit: 'record-audit',
  formData: 'formData',
  recordContext: 'recordContext',
  impliedRelationships: 'impliedRelationships',
  recordUiSpec: 'record-ui-spec',
  impersonationUsers: 'impersonation-users',
  quickShareQr: 'quickShareQr',
} as const;

/** Prefixes whose keys continue with the project ID. */
export const PROJECT_SCOPED_PREFIXES = [
  QUERY_KEY_PREFIX.recordList,
  QUERY_KEY_PREFIX.hydration,
  QUERY_KEY_PREFIX.overviewMapRecord,
  QUERY_KEY_PREFIX.recordFeatures,
  QUERY_KEY_PREFIX.recordAudit,
  QUERY_KEY_PREFIX.formData,
  QUERY_KEY_PREFIX.recordContext,
  QUERY_KEY_PREFIX.impliedRelationships,
  QUERY_KEY_PREFIX.recordUiSpec,
] as const;

/**
 * Key for one hydrated record revision. Append user or role segments after
 * this key, never before it, so project-wide sweeps match by prefix.
 */
export function buildHydrateKeys({
  recordId,
  projectId,
  revisionId,
}: {
  projectId: string;
  recordId: string;
  revisionId: string;
}) {
  return [QUERY_KEY_PREFIX.hydration, projectId, recordId, revisionId];
}

/**
 * Key for a record's status report, shared by the Status tab and
 * usePlanRecordStatusReports so either surface serves the other's cache.
 */
export function buildStatusReportKey({
  projectId,
  recordId,
}: {
  projectId: string;
  recordId: string;
}) {
  return [QUERY_KEY_PREFIX.hydration, projectId, recordId, 'statusReport'];
}

/** Key for a record's history tree. */
export function buildRecordHistoryKey({
  projectId,
  recordId,
}: {
  projectId: string;
  recordId: string;
}) {
  return [QUERY_KEY_PREFIX.hydration, projectId, recordId, 'recordHistory'];
}

/** Key for a notebook's record sync audit. */
export function buildRecordAuditKey({
  projectId,
  listingId,
  username,
}: {
  projectId: string;
  listingId: string;
  username: string | undefined;
}) {
  return [QUERY_KEY_PREFIX.recordAudit, projectId, listingId, username];
}
