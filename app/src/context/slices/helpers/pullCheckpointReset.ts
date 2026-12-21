// SPDX-License-Identifier: Apache-2.0
/**
 * @file pullCheckpointReset.ts
 *
 * Resets PouchDB's local pull replication checkpoint(s) when a user's read
 * visibility widens (e.g. `PROJECT_GUEST` -> `PROJECT_CONTRIBUTOR`, or
 * switching between restricted users on a shared local database).
 *
 * ## Why this exists (`couch-auth-proxy` permission-upgrade edge case)
 *
 * FAIMS configures pull replication with `checkpoint: 'target'` (see
 * `createPouchDbReplication` in `databaseHelpers.ts`), so PouchDB stores the
 * last replicated remote sequence in a `_local/<repId>` document inside the
 * device's local IndexedDB PouchDB.
 *
 * When a `PROJECT_GUEST` syncs through `couch-auth-proxy`, the proxy filters
 * `/_changes` to documents owned by (or inherited from) that user, while
 * advancing `last_seq` to CouchDB's current head. PouchDB persists that
 * `last_seq` under `_local/<repId>`.
 *
 * If the user is later upgraded to `PROJECT_CONTRIBUTOR` (gaining
 * `READ_ALL_PROJECT_RECORDS`) and receives a refreshed JWT, PouchDB derives
 * the **exact same** `_local/<repId>` (JWT claims and roles are not part of
 * PouchDB's replication ID), resumes from `since=<old_last_seq>`, and skips
 * all pre-existing records created by other users.
 *
 * ## Why we delete `_local/<repId>` instead of other strategies
 *
 * 1. **Do NOT destroy the local PouchDB**: destroying `localDb` risks deleting
 *    unsynced offline records and forces re-downloading the user's own data.
 * 2. **Do NOT pass `since: 0` to `live: true, retry: true` replication**:
 *    in `pouchdb-browser@9.0.0` (`replicate`, lines 10029–10031 & 10247–10263),
 *    when `opts.since` is defined, `backOff` retries transient network errors
 *    by re-calling `replicate(src, target, opts, returnValue)` with the
 *    original `opts`. Passing `since: 0` would therefore overwrite the
 *    checkpoint back to `0` and restart from the beginning on every
 *    offline/online reconnect.
 * 3. **Do NOT block on a synchronous one-shot pull**: awaiting a full
 *    `live: false, since: 0` pull inside `updateDatabaseCredentials` /
 *    `rebuildDbs` / `setSyncMode` would freeze startup & refresh UI, starve
 *    push replication, and risk livelocking on flaky mobile networks.
 *
 * Deleting only the stale `_local/<repId>` document(s) in `localDb` takes
 * milliseconds, preserves all local documents and unsynced offline edits, and
 * lets standard `PouchDB.sync(..., { live: true, retry: true })` walk
 * `/_changes?since=0` in the background using `revsDiff` (skipping docs
 * already present locally) while checkpointing every batch for clean resume.
 *
 * ## PouchDB internal assumptions (verified against `pouchdb-browser@9.0.0`)
 *
 * Every internal assumption below is guarded by real-PouchDB contract tests in
 * `pullCheckpointReset.test.ts` so a future PouchDB upgrade will fail tests
 * loudly if any internal changes:
 *
 * 1. **Target-side checkpoint storage** (`CheckpointerInternal`,
 *    `pouchdb-browser@9.0.0/lib/index.js` lines 9437–9559, 9778–9790; upstream
 *    `packages/node_modules/pouchdb-checkpointer/src/index.js`):
 *    With `checkpoint: 'target'`, `writeSourceCheckpoint` is `false` and
 *    `writeTargetCheckpoint` is `true`. `getCheckpoint()` reads ONLY
 *    `target.get(repId)` and falls back to `LOWEST_SEQ` (`0`) on HTTP/IDB 404.
 *
 * 2. **Replication ID formula** (`generateReplicationId`,
 *    `pouchdb-browser@9.0.0/lib/index.js` lines 9692–9727; upstream
 *    `packages/node_modules/pouchdb-generate-replication-id/src/index.js`):
 *    ```js
 *    queryData = srcId + targetId + filterFun + filterViewName +
 *                queryParams + docIds + selector;
 *    md5sum = binaryMd5(queryData).replace(/\//g, '.').replace(/\+/g, '_');
 *    return '_local/' + md5sum;
 *    ```
 *    FAIMS only runs pull replication in two filter shapes (see
 *    `createPouchDbReplication` in `databaseHelpers.ts`):
 *    - unfiltered (`attachmentDownload: true`): `srcId + targetId`
 *    - view-filtered (`attachmentDownload: false`):
 *      `srcId + targetId + '_view' + ATTACHMENT_FILTER_CONFIG.view`
 *    We clear **both** checkpoint IDs so toggling attachment sync later cannot
 *    resume from a stale guest checkpoint in the other filter mode.
 *
 * 3. **Binary MD5 encoding** (`binaryMd5`,
 *    `pouchdb-browser@9.0.0/lib/index.js` lines 896–937; upstream
 *    `packages/node_modules/pouchdb-md5/src/binaryMd5-browser.js`):
 *    SparkMD5 `appendBinary(str)` takes `str.charCodeAt(i) & 0xff` per code
 *    unit, emits the raw 16-byte little-endian digest, and base64-encodes it
 *    (`btoa(raw)`).
 *
 * 4. **HTTP remote `id()` silent fallback** (`HttpPouch` `api.id`,
 *    `pouchdb-browser@9.0.0/lib/index.js` lines 6961–6973; upstream
 *    `packages/node_modules/pouchdb-adapter-http/src/index.js`):
 *    `remoteDb.id()` fetches `GET {couchUrl}/` and returns
 *    `(result && result.uuid) ? (result.uuid + host.db) : genDBUrl(host, '')`.
 *    Crucially, if `GET {couchUrl}/` fails (offline/503), `api.id()` swallows
 *    the error and silently falls back to `genDBUrl(host, '')`
 *    (`${couchUrl}/${dbName}/`), which hashes to a *different* `_local/` key
 *    than the real online `uuid + dbName` checkpoint. We therefore:
 *    - Probe `remoteDb.info()` before trusting `remoteDb.id()` as online;
 *    - Cache the last observed authoritative `remotePouchId` in Redux so even
 *      offline account switches can still clear the true online checkpoint;
 *    - Defer (keep the scope mismatch persisted) when neither a live probe nor
 *      a cached `remotePouchId` is available.
 */

import {Action, isAuthorized} from '@faims3/data-model';
import {config} from '../../../buildconfig';
import {parseToken} from '../../../users';
import type {DatabaseConnectionConfig} from '../projectSlice';
import {ATTACHMENT_FILTER_CONFIG} from './databaseHelpers';

/**
 * Access scope under which a project's pull replication checkpoint was
 * established. Persisted on `DatabaseConnection.pullCheckpointScope` in Redux.
 */
export interface PullCheckpointScope {
  username: string;
  canReadAll: boolean;
}

export interface PullCheckpointFilterOptions {
  filter?: string;
  view?: string;
}

export type ClearPullCheckpointsResult =
  | {
      status: 'cleared';
      removedCount: number;
      remotePouchId: string | undefined;
    }
  | {
      status: 'deferred';
    };

export type ReconcilePullCheckpointResult =
  | {
      status: 'unchanged';
      pullCheckpointScope: PullCheckpointScope | undefined;
      pullCheckpointRemoteId: string | undefined;
    }
  | {
      status: 'cleared';
      removedCount: number;
      pullCheckpointScope: PullCheckpointScope;
      pullCheckpointRemoteId: string | undefined;
    }
  | {
      status: 'deferred';
      pullCheckpointScope: PullCheckpointScope | undefined;
      pullCheckpointRemoteId: string | undefined;
    };

// ============================================================================
// Pure RFC 1321 MD5 matching PouchDB's `binaryMd5` (SparkMD5 appendBinary)
// ============================================================================

const MD5_SHIFT = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5,
  9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
  16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
  21,
];

const MD5_K = Array.from(
  {length: 64},
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
);

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBytesBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >>> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

/**
 * Compute raw MD5 of a binary string (low 8 bits per UTF-16 code unit) and
 * return standard base64 — matching PouchDB's `binaryMd5` (`SparkMD5`
 * `appendBinary` + `end(true)` + `btoa` in `pouchdb-browser@9.0.0` lines
 * 896–937).
 */
export function md5BinaryStringToBase64(input: string): string {
  const len = input.length;
  const paddedLen = (((len + 8) >>> 6) + 1) << 6;
  const bytes = new Uint8Array(paddedLen);
  for (let i = 0; i < len; i++) {
    bytes[i] = input.charCodeAt(i) & 0xff;
  }
  bytes[len] = 0x80;

  // Original bit length as 64-bit little-endian integer
  const bitLenLow = (len << 3) >>> 0;
  const bitLenHigh = (len >>> 29) >>> 0;
  const view = new DataView(bytes.buffer);
  view.setUint32(paddedLen - 8, bitLenLow, true);
  view.setUint32(paddedLen - 4, bitLenHigh, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const words = new Uint32Array(16);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      words[j] = view.getUint32(offset + j * 4, true);
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const sum = (a + f + MD5_K[i] + words[g]) >>> 0;
      const shift = MD5_SHIFT[i];
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const digest = new Uint8Array(16);
  const digestView = new DataView(digest.buffer);
  digestView.setUint32(0, a0, true);
  digestView.setUint32(4, b0, true);
  digestView.setUint32(8, c0, true);
  digestView.setUint32(12, d0, true);

  return encodeBytesBase64(digest);
}

// ============================================================================
// PouchDB replication checkpoint ID computation
// ============================================================================

/**
 * Compute the exact `_local/<id>` document ID that PouchDB uses for a pull
 * replication checkpoint.
 *
 * Mirrors `generateReplicationId(src, target, opts)` in
 * `pouchdb-browser@9.0.0/lib/index.js` (lines 9692–9727):
 * - `filterFun = opts.filter ? opts.filter.toString() : ''`
 * - `filterViewName = opts.filter === '_view' ? opts.view.toString() : ''`
 * - `queryData = srcId + targetId + filterFun + filterViewName`
 *   (FAIMS pull replication does not set `query_params`, `doc_ids`, or
 *   `selector`.)
 * - `md5sum = binaryMd5(queryData).replace(/\//g, '.').replace(/\+/g, '_')`
 * - Returns `'_local/' + md5sum`
 */
export function computePouchPullCheckpointId({
  srcId,
  targetId,
  filter,
  view,
}: {
  srcId: string;
  targetId: string;
  filter?: string;
  view?: string;
}): string {
  const filterFun = filter ? filter.toString() : '';
  const filterViewName = filter === '_view' && view ? view.toString() : '';
  const queryData = srcId + targetId + filterFun + filterViewName;
  const md5sum = md5BinaryStringToBase64(queryData)
    .replace(/\//g, '.')
    .replace(/\+/g, '_');
  return `_local/${md5sum}`;
}

/**
 * All pull checkpoint `_local/` IDs FAIMS can produce for a `(srcId, targetId)`
 * pair: both unfiltered (`attachmentDownload: true`) and attachment-filtered
 * (`attachmentDownload: false`, `_view` `ATTACHMENT_FILTER_CONFIG.view`).
 */
export function resolvePullCheckpointIdsForSource(
  srcId: string,
  targetId: string
): string[] {
  return [
    computePouchPullCheckpointId({srcId, targetId}),
    computePouchPullCheckpointId({
      srcId,
      targetId,
      filter: ATTACHMENT_FILTER_CONFIG.filter,
      view: ATTACHMENT_FILTER_CONFIG.view,
    }),
  ];
}

/**
 * Compute the URL fallback ID that `HttpPouch.api.id` produces when `GET /`
 * does not return a `uuid` field (`genDBUrl(host, '')` in
 * `pouchdb-browser@9.0.0/lib/index.js` lines 6786–6801 & 6971).
 */
export function buildHttpFallbackRemoteId(
  couchUrl: string,
  databaseName: string
): string {
  const base = couchUrl.replace(/\/+$/, '');
  const db = databaseName.replace(/^\/+|\/+$/g, '');
  return `${base}/${db}/`;
}

// ============================================================================
// Permission scope derivation & transition logic
// ============================================================================

/**
 * Derive the pull read-visibility scope for `projectId` from a raw JWT.
 * Returns `undefined` when the token cannot be decoded (e.g. non-JWT test
 * fixtures), allowing callers to fail soft.
 */
export function derivePullCheckpointScope(
  jwtToken: string,
  projectId: string
): PullCheckpointScope | undefined {
  if (!jwtToken) {
    return undefined;
  }
  try {
    const parsed = parseToken(jwtToken);
    const canReadAll = isAuthorized({
      decodedToken: parsed,
      action: Action.READ_ALL_PROJECT_RECORDS,
      resourceId: projectId,
    });
    return {
      username: parsed.username,
      canReadAll,
    };
  } catch {
    return undefined;
  }
}

/**
 * Decide whether transitioning from `previous` to `next` pull access scope
 * requires clearing local pull checkpoints so PouchDB walks `/_changes` from
 * `since=0`.
 *
 * Truth table:
 * - `!next`: cannot evaluate -> `false` (fail soft).
 * - `!previous`: no recorded scope yet (pre-migration persisted state or
 *   re-activation over a preserved local DB when `deleteOnDeactivation=false`)
 *   -> `true` (reset once; subsequent unchanged refreshes are no-ops).
 * - `previous.canReadAll === true`: local DB already pulled every document up
 *   to the checkpoint -> `false`.
 * - `previous.canReadAll === false`:
 *   - `next.canReadAll === true` (`guest -> contributor`): `true`!
 *   - `previous.username !== next.username` (`guest A -> guest B` on shared
 *     local DB): `true`! (Guest B's older records were filtered out while
 *     Guest A advanced the checkpoint.)
 *   - same restricted user: `false`.
 */
export function doesScopeChangeRequirePullReset(
  previous: PullCheckpointScope | undefined,
  next: PullCheckpointScope | undefined
): boolean {
  if (!next) {
    return false;
  }
  if (!previous) {
    return true;
  }
  if (previous.canReadAll) {
    return false;
  }
  return next.canReadAll || previous.username !== next.username;
}

// ============================================================================
// Local checkpoint removal & reconciliation
// ============================================================================

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const e = err as {status?: unknown; name?: unknown};
  return e.status === 404 || e.name === 'not_found';
}

/**
 * Remove a single `_local/` checkpoint document from `localDb`.
 * Returns `true` if a document existed and was removed, `false` if absent.
 */
async function removeLocalCheckpointDoc(
  localDb: PouchDB.Database<any>,
  checkpointId: string
): Promise<boolean> {
  try {
    const existing = await localDb.get(checkpointId);
    await localDb.remove(existing);
    return true;
  } catch (err) {
    if (isNotFoundError(err)) {
      return false;
    }
    throw err;
  }
}

/**
 * Runtime PouchDB database surface needed for checkpoint ID computation.
 * `@types/pouchdb@6.4.2` omits `id(): Promise<string>`, which exists on every
 * `pouchdb-browser@9.0.0` adapter (`api._id` for IDB/memory, `api.id` for
 * `HttpPouch`).
 */
export type PouchDbWithId = PouchDB.Database<any> & {
  id?: () => Promise<string>;
};

/**
 * Resolve `remoteDb.id()` only after confirming the remote is actually
 * reachable via `remoteDb.info()`.
 *
 * Why probe `info()` first? In `pouchdb-browser@9.0.0` (lines 6961–6973),
 * `HttpPouch.api.id` catches network errors on `GET /` and silently falls back
 * to `genDBUrl(host, '')` instead of rejecting. Without an `info()` check, an
 * offline device would compute the wrong `_local/` key and mistakenly think
 * the online checkpoint was cleared.
 */
async function resolveAuthoritativeRemoteId(
  remoteDb: PouchDbWithId | undefined
): Promise<string | undefined> {
  if (
    !remoteDb ||
    typeof remoteDb.info !== 'function' ||
    typeof remoteDb.id !== 'function'
  ) {
    return undefined;
  }
  try {
    await remoteDb.info();
    return await remoteDb.id();
  } catch {
    return undefined;
  }
}

/**
 * Clear all FAIMS pull checkpoint `_local/` documents for `(remoteDb, localDb)`
 * from `localDb`.
 *
 * Succeeds (`status: 'cleared'`) when at least one authoritative remote ID is
 * known (either from a live reachable `remoteDb.info()` + `remoteDb.id()` or
 * from a previously cached `cachedRemotePouchId`). When offline with no cached
 * remote ID, returns `status: 'deferred'` without claiming the checkpoint was
 * cleared.
 */
export async function clearPullCheckpoints({
  localDb,
  remoteDb,
  cachedRemotePouchId,
  connectionConfiguration,
}: {
  localDb: PouchDbWithId | undefined;
  remoteDb: PouchDbWithId | undefined;
  cachedRemotePouchId?: string;
  connectionConfiguration?: Pick<
    DatabaseConnectionConfig,
    'couchUrl' | 'databaseName'
  >;
}): Promise<ClearPullCheckpointsResult> {
  if (
    !localDb ||
    typeof localDb.id !== 'function' ||
    typeof localDb.get !== 'function' ||
    typeof localDb.remove !== 'function'
  ) {
    return {status: 'deferred'};
  }

  const liveRemoteId = await resolveAuthoritativeRemoteId(remoteDb);
  if (!liveRemoteId && !cachedRemotePouchId) {
    return {status: 'deferred'};
  }

  const candidateSrcIds = new Set<string>();
  if (liveRemoteId) {
    candidateSrcIds.add(liveRemoteId);
  }
  if (cachedRemotePouchId) {
    candidateSrcIds.add(cachedRemotePouchId);
  }
  if (
    connectionConfiguration?.couchUrl &&
    connectionConfiguration?.databaseName
  ) {
    candidateSrcIds.add(
      buildHttpFallbackRemoteId(
        connectionConfiguration.couchUrl,
        connectionConfiguration.databaseName
      )
    );
  }

  try {
    const targetId = await localDb.id();
    const checkpointIds = new Set<string>();
    for (const srcId of candidateSrcIds) {
      for (const id of resolvePullCheckpointIdsForSource(srcId, targetId)) {
        checkpointIds.add(id);
      }
    }

    let removedCount = 0;
    for (const id of checkpointIds) {
      if (await removeLocalCheckpointDoc(localDb, id)) {
        removedCount += 1;
      }
    }

    return {
      status: 'cleared',
      removedCount,
      remotePouchId: liveRemoteId ?? cachedRemotePouchId,
    };
  } catch (err) {
    console.warn(
      'Failed to clear local pull checkpoints; deferring reset:',
      err
    );
    return {status: 'deferred'};
  }
}

/**
 * Reconcile a project's local pull checkpoints against the incoming JWT before
 * starting (or restarting) replication.
 *
 * - **Common path (unchanged scope)**: makes zero network/DB calls and returns
 *   `status: 'unchanged'`.
 * - **Downgrade (`canReadAll: true -> false`)**: no rewind is performed, but
 *   when `pullActive` is true the returned `pullCheckpointScope` updates to
 *   `nextScope` so a subsequent re-upgrade (`contributor -> guest ->
 *   contributor`) knows the checkpoint advanced under restricted visibility.
 * - **Upgrade / cross-guest switch / unknown prior scope**: clears both pull
 *   checkpoint variants (`attachmentDownload: false` and `true`) in `localDb`.
 *   If offline with no cached `remotePouchId`, returns `status: 'deferred'`
 *   and preserves `previousScope` so the next online attempt retries.
 */
export async function reconcilePullCheckpointBeforeReplication({
  localDb,
  remoteDb,
  previousScope,
  nextScope,
  cachedRemotePouchId,
  connectionConfiguration,
  pullActive,
  enabled = config.restartSyncCheckpointOnAuthUpgrade,
}: {
  localDb: PouchDbWithId | undefined;
  remoteDb: PouchDbWithId | undefined;
  previousScope: PullCheckpointScope | undefined;
  nextScope: PullCheckpointScope | undefined;
  cachedRemotePouchId?: string;
  connectionConfiguration?: Pick<
    DatabaseConnectionConfig,
    'couchUrl' | 'databaseName'
  >;
  pullActive: boolean;
  /**
   * Feature toggle (`VITE_RESTART_SYNC_CHECKPOINT_ON_AUTH_UPGRADE`, default
   * `true`). When `false`, checkpoint clearing is completely bypassed.
   */
  enabled?: boolean;
}): Promise<ReconcilePullCheckpointResult> {
  if (!enabled || !nextScope) {
    return {
      status: 'unchanged',
      pullCheckpointScope: previousScope,
      pullCheckpointRemoteId: cachedRemotePouchId,
    };
  }

  if (doesScopeChangeRequirePullReset(previousScope, nextScope)) {
    const clearResult = await clearPullCheckpoints({
      localDb,
      remoteDb,
      cachedRemotePouchId,
      connectionConfiguration,
    });
    if (clearResult.status === 'cleared') {
      return {
        status: 'cleared',
        removedCount: clearResult.removedCount,
        pullCheckpointScope: nextScope,
        pullCheckpointRemoteId: clearResult.remotePouchId,
      };
    }
    return {
      status: 'deferred',
      pullCheckpointScope: previousScope,
      pullCheckpointRemoteId: cachedRemotePouchId,
    };
  }

  // No reset needed (unchanged scope, contributor -> contributor, or
  // downgrade). On downgrade with pull active, advance the recorded scope to
  // the restricted user so a future re-upgrade knows records were skipped.
  const updatedScope = pullActive || !previousScope ? nextScope : previousScope;

  return {
    status: 'unchanged',
    pullCheckpointScope: updatedScope,
    pullCheckpointRemoteId: cachedRemotePouchId,
  };
}
