// SPDX-License-Identifier: Apache-2.0
/**
 * Conductor-side helpers for the couch-auth-proxy / FAIMS ACL ownership split.
 *
 * - Proxy installs/migrates `_design/acl` map + protocol validate_doc_update
 *   (`ACL_AUTO_INSTALL`) when it first sees a matching DB.
 * - Conductor **warms** the proxy (see below) so that ddoc exists, then patches
 *   project `dbacl`.
 *
 * Gated by `config.couchAuthProxyEnabled` (`COUCH_AUTH_PROXY_ENABLED`). When
 * false, warm is skipped (no HTTP to a non-existent proxy) but FAIMS still
 * installs `_design/faims_acl_shape` and may patch `dbacl` if `_design/acl`
 * already exists (`missing_proxy_ddoc` is OK).
 *
 * ## What “warm” means
 *
 * Couch-auth-proxy installs `_design/acl` lazily on ACL-scoped access through
 * the proxy — not when Conductor talks to Couch on `COUCHDB_INTERNAL_URL`
 * (admin bypass). **Warming** is pinging the data DB via
 * `COUCH_AUTH_PROXY_INTERNAL_URL` (falling back to `COUCHDB_PUBLIC_URL`,
 * admin `GET /{db}`) so the proxy’s `ensureDb` → `ensureAclDdoc` path runs and
 * installs/migrates `_design/acl` if needed.
 *
 * Without that ping (or boot preload / a later client sync through the proxy),
 * FAIMS must not invent a vendored map; `ensureDataDbAclOverlay` returns
 * `missing_proxy_ddoc`. See `Authorisation/SyncAccessControl.md`.
 */

import {
  type AclDbHandle,
  DATA_DB_NAME_PREFIX,
  ensureDataDbAclOverlay,
  EnsureDataDbAclOverlayResult,
} from '@faims3/data-model';
import {config} from '../buildconfig';

/** Raised when proxy-owned `_design/acl` is still missing after warming. */
export class ProxyAclDesignDocMissingError extends Error {
  constructor(dbName: string) {
    super(
      `Proxy-managed _design/acl is missing on ${dbName}. ` +
        `Warm couch-auth-proxy first: GET the DB via ` +
        `COUCH_AUTH_PROXY_INTERNAL_URL (or COUCHDB_PUBLIC_URL) so ` +
        `ACL_AUTO_INSTALL can create _design/acl before patching dbacl.`
    );
    this.name = 'ProxyAclDesignDocMissingError';
  }
}

/**
 * Resolve the base URL Conductor uses to reach `couch-auth-proxy` for warming.
 *
 * Prefers `COUCH_AUTH_PROXY_INTERNAL_URL` when set (e.g. Docker Compose
 * `http://couch-auth-proxy:8000` or AWS Cloud Map VPC DNS where
 * `COUCHDB_PUBLIC_URL` is browser-facing or hairpins through a public ALB),
 * falling back to `COUCHDB_PUBLIC_URL`.
 */
export function resolveCouchAuthProxyWarmUrl(): string {
  const configured = config.couchAuthProxyInternalUrl?.trim();
  const target = configured || config.couchdbPublicUrl;
  return target.replace(/\/$/, '');
}

export const DEFAULT_WARM_MAX_ATTEMPTS = 5;
export const DEFAULT_WARM_INITIAL_DELAY_MS = 500;
export const DEFAULT_WARM_MAX_DELAY_MS = 4_000;

export const DEFAULT_RECONCILE_INITIAL_DELAY_MS = 5_000;
export const DEFAULT_RECONCILE_MAX_DELAY_MS = 60_000;
export const DEFAULT_RECONCILE_MAX_ROUNDS = 20;

const RETRYABLE_WARM_STATUSES = new Set([502, 503, 504]);

/** Retry/backoff tuning for {@link warmCouchAuthProxyAclDesignDoc}. */
export type WarmProxyRetryOptions = {
  /** Total attempts including the initial try (default 5). */
  maxAttempts?: number;
  /** Delay in ms before the first retry; doubles each attempt (default 500). */
  initialDelayMs?: number;
  /** Maximum delay in ms between retries (default 4000). */
  maxDelayMs?: number;
  /** Injectable sleeper for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/** Compute capped exponential backoff delay for 1-based retry index `attempt`. */
export function computeBackoffDelayMs(
  attempt: number,
  initialDelayMs: number,
  maxDelayMs: number
): number {
  const exponent = Math.max(0, attempt - 1);
  return Math.min(initialDelayMs * 2 ** exponent, maxDelayMs);
}

/**
 * Warm the proxy for a data DB: ping it through `COUCH_AUTH_PROXY_INTERNAL_URL`
 * (or `COUCHDB_PUBLIC_URL` when unset) as Couch admin so couch-auth-proxy runs
 * `ensureDb` → `ensureAclDdoc` and installs `_design/acl` when
 * `ACL_AUTO_INSTALL` is on.
 *
 * This is a deliberate side-effect of an otherwise ordinary DB GET. Conductor
 * normally uses `COUCHDB_INTERNAL_URL`, which bypasses the proxy and therefore
 * never triggers auto-install — so new/idle `data-*` DBs need this warm (or
 * proxy boot preload / first client sync via the public URL) before FAIMS can
 * patch `dbacl`.
 *
 * Retries transient network/DNS errors (`fetch failed`, Cloud Map propagation)
 * and HTTP 502/503/504 (proxy preloading or follower reconnect) with capped
 * exponential backoff. Fails fast on 404 and non-retryable HTTP errors.
 *
 * No-ops when `COUCH_AUTH_PROXY_ENABLED` is false, or when the resolved proxy
 * URL equals `COUCHDB_INTERNAL_URL` (proxy not in the path) — callers then
 * rely on an already-present ddoc or accept `missing_proxy_ddoc`.
 */
export async function warmCouchAuthProxyAclDesignDoc(
  dbName: string,
  options: WarmProxyRetryOptions = {}
): Promise<void> {
  if (!config.couchAuthProxyEnabled) {
    return;
  }

  const proxyUrl = resolveCouchAuthProxyWarmUrl();
  const internalUrl = config.couchdbInternalUrl.replace(/\/$/, '');
  if (proxyUrl === internalUrl) {
    return;
  }

  const maxAttempts = Math.max(
    1,
    options.maxAttempts ?? DEFAULT_WARM_MAX_ATTEMPTS
  );
  const initialDelayMs = Math.max(
    0,
    options.initialDelayMs ?? DEFAULT_WARM_INITIAL_DELAY_MS
  );
  const maxDelayMs = Math.max(
    initialDelayMs,
    options.maxDelayMs ?? DEFAULT_WARM_MAX_DELAY_MS
  );
  const sleep = options.sleep ?? defaultSleep;

  const {username, password} = config.localCouchdbAuth;
  const auth =
    'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
  const url = `${proxyUrl}/${encodeURIComponent(dbName)}`;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'GET',
        headers: {Authorization: auth, Accept: 'application/json'},
      });
    } catch (err: unknown) {
      if (attempt < maxAttempts) {
        await sleep(computeBackoffDelayMs(attempt, initialDelayMs, maxDelayMs));
        continue;
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `warmCouchAuthProxyAclDesignDoc: proxy GET ${dbName} failed after ${maxAttempts} attempt(s): ${detail}`
      );
    }

    if (res.ok) {
      return;
    }

    if (res.status === 404) {
      throw new Error(
        `warmCouchAuthProxyAclDesignDoc: database ${dbName} not found via proxy (${res.status})`
      );
    }

    if (RETRYABLE_WARM_STATUSES.has(res.status)) {
      if (attempt < maxAttempts) {
        await sleep(computeBackoffDelayMs(attempt, initialDelayMs, maxDelayMs));
        continue;
      }
      throw new Error(
        `warmCouchAuthProxyAclDesignDoc: proxy GET ${dbName} still not ready (${res.status}) after ${maxAttempts} attempt(s)`
      );
    }

    throw new Error(
      `warmCouchAuthProxyAclDesignDoc: proxy GET ${dbName} failed (${res.status})`
    );
  }
}

/**
 * Ensure FAIMS `dbacl` is patched onto proxy-managed `_design/acl` and ensure
 * `_design/faims_acl_shape` (unless `ensureShapeDoc: false`).
 *
 * Patch-first, warm-on-miss: tries `ensureDataDbAclOverlay` directly against
 * CouchDB first. When `_design/acl` already exists (e.g. installed by proxy
 * boot preload or an earlier sync), `dbacl` is patched without any HTTP call
 * to the proxy (its `_changes` follower picks up the update automatically).
 * Only when `_design/acl` is absent and `COUCH_AUTH_PROXY_ENABLED` is true
 * does this warm the proxy and retry the overlay patch.
 *
 * When the proxy is disabled, `requireProxyDdoc` defaults to false so ops can
 * still ensure `_design/faims_acl_shape` / patch `dbacl` if present without
 * failing on a missing proxy-owned ddoc.
 */
export async function ensureProjectDataDbAcl({
  projectId,
  dbName,
  db,
  requireProxyDdoc,
  ensureShapeDoc = true,
  warmRetryOptions,
}: {
  projectId: string;
  /** Couch DB name when different from the default `data-{projectId}`. */
  dbName?: string;
  db: AclDbHandle;
  /** When true, fail if `_design/acl` is still missing after warm. */
  requireProxyDdoc?: boolean;
  /** Ensure `_design/faims_acl_shape` as well (default true; pass false when `initDataDB` already ran). */
  ensureShapeDoc?: boolean;
  /** Optional retry/backoff overrides for the proxy warm request. */
  warmRetryOptions?: WarmProxyRetryOptions;
}): Promise<EnsureDataDbAclOverlayResult> {
  const resolvedDbName = dbName ?? `${DATA_DB_NAME_PREFIX}${projectId}`;
  const mustHaveProxyDdoc = requireProxyDdoc ?? config.couchAuthProxyEnabled;

  let result = await ensureDataDbAclOverlay({
    db,
    projectId,
    ensureShapeDoc,
  });

  if (result.status === 'missing_proxy_ddoc' && config.couchAuthProxyEnabled) {
    await warmCouchAuthProxyAclDesignDoc(resolvedDbName, warmRetryOptions);
    result = await ensureDataDbAclOverlay({
      db,
      projectId,
      // Shape doc was already ensured on the first pass when requested.
      ensureShapeDoc: false,
    });
  }

  if (mustHaveProxyDdoc && result.status === 'missing_proxy_ddoc') {
    throw new ProxyAclDesignDocMissingError(resolvedDbName);
  }
  return result;
}

export type ProxyAclReconcilerOptions<Target> = {
  /**
   * Attempt to reconcile one pending DB. Return `true` when reconciled (so it
   * is removed from the queue) or `false` to retry in the next round.
   */
  reconcile: (dbName: string, target: Target) => Promise<boolean>;
  /** Delay before the first retry sweep (default 5000 ms). */
  initialDelayMs?: number;
  /** Maximum delay between retry sweeps (default 60000 ms). */
  maxDelayMs?: number;
  /** Maximum sweep rounds before giving up (default 20). */
  maxRounds?: number;
  /** Injectable timer scheduler (defaults to unref'd `setTimeout`). */
  schedule?: (fn: () => void, delayMs: number) => unknown;
  /** Injectable timer canceller (defaults to `clearTimeout`). */
  cancelSchedule?: (handle: unknown) => void;
  /** Called once all queued DBs have been reconciled. */
  onResolvedAll?: (roundsUsed: number) => void;
  /** Called when `maxRounds` is reached with DBs still unreconciled. */
  onExhausted?: (remainingDbNames: string[], roundsUsed: number) => void;
};

export type ProxyAclReconciler<Target> = {
  /** Queue (or update) a DB for background proxy-ACL reconciliation. */
  enqueue: (dbName: string, target: Target) => void;
  /** Remove a DB that succeeded via another path or was deleted. */
  markResolved: (dbName: string) => void;
  /** Cancel any scheduled sweep and clear pending entries. */
  stop: () => void;
  /** Snapshot of DB names still awaiting reconciliation. */
  pendingDbNames: () => string[];
};

const defaultSchedule = (fn: () => void, delayMs: number): unknown => {
  const timer = setTimeout(fn, delayMs);
  // Do not keep short-lived CLI scripts (e.g. migrate.ts) alive if the proxy
  // is offline; long-running Conductor servers remain alive via Express.
  timer.unref?.();
  return timer;
};

const defaultCancelSchedule = (handle: unknown): void => {
  clearTimeout(handle as ReturnType<typeof setTimeout>);
};

/**
 * Bounded, deduplicated background retry loop for project data DBs whose
 * initial proxy-ACL warm/patch failed (e.g. proxy still booting or DNS lag).
 */
export function createProxyAclReconciler<Target>(
  options: ProxyAclReconcilerOptions<Target>
): ProxyAclReconciler<Target> {
  const initialDelayMs = Math.max(
    0,
    options.initialDelayMs ?? DEFAULT_RECONCILE_INITIAL_DELAY_MS
  );
  const maxDelayMs = Math.max(
    initialDelayMs,
    options.maxDelayMs ?? DEFAULT_RECONCILE_MAX_DELAY_MS
  );
  const maxRounds = Math.max(
    1,
    options.maxRounds ?? DEFAULT_RECONCILE_MAX_ROUNDS
  );
  const schedule = options.schedule ?? defaultSchedule;
  const cancelSchedule = options.cancelSchedule ?? defaultCancelSchedule;

  type PendingEntry = {
    target: Target;
    attempts: number;
  };

  const pending = new Map<string, PendingEntry>();
  let timerHandle: unknown;
  let sweeping = false;
  let sweepRounds = 0;
  let generation = 0;

  const cancelTimer = (): void => {
    if (timerHandle !== undefined) {
      cancelSchedule(timerHandle);
      timerHandle = undefined;
    }
  };

  const nextBackoffAttempt = (): number => {
    let minAttempts = Number.POSITIVE_INFINITY;
    for (const entry of pending.values()) {
      if (entry.attempts < minAttempts) {
        minAttempts = entry.attempts;
      }
    }
    return (Number.isFinite(minAttempts) ? minAttempts : 0) + 1;
  };

  const scheduleNext = (): void => {
    if (timerHandle !== undefined || sweeping || pending.size === 0) {
      return;
    }
    const delayMs = computeBackoffDelayMs(
      nextBackoffAttempt(),
      initialDelayMs,
      maxDelayMs
    );
    timerHandle = schedule(() => {
      timerHandle = undefined;
      void runSweep();
    }, delayMs);
  };

  const runSweep = async (): Promise<void> => {
    if (sweeping || pending.size === 0) {
      return;
    }
    sweeping = true;
    const runGeneration = generation;
    sweepRounds += 1;
    const exhausted: string[] = [];
    let resolvedInSweep = false;
    try {
      const snapshot = Array.from(pending.entries());
      for (const [dbName, entry] of snapshot) {
        if (generation !== runGeneration) {
          break;
        }
        if (pending.get(dbName) !== entry) {
          continue;
        }
        let resolved = false;
        try {
          resolved = await options.reconcile(dbName, entry.target);
        } catch {
          resolved = false;
        }
        if (generation !== runGeneration) {
          break;
        }
        if (pending.get(dbName) !== entry) {
          continue;
        }
        if (resolved) {
          pending.delete(dbName);
          resolvedInSweep = true;
        } else {
          entry.attempts += 1;
          if (entry.attempts >= maxRounds) {
            pending.delete(dbName);
            exhausted.push(dbName);
          }
        }
      }
    } finally {
      sweeping = false;
    }

    if (generation !== runGeneration) {
      if (pending.size > 0) {
        scheduleNext();
      }
      return;
    }

    if (exhausted.length > 0) {
      options.onExhausted?.(exhausted, maxRounds);
    }

    if (pending.size === 0) {
      const used = sweepRounds;
      sweepRounds = 0;
      if (exhausted.length === 0 && resolvedInSweep) {
        options.onResolvedAll?.(used);
      }
      return;
    }

    scheduleNext();
  };

  return {
    enqueue(dbName: string, target: Target): void {
      const wasEmpty = pending.size === 0 && !sweeping;
      pending.set(dbName, {target, attempts: 0});
      if (wasEmpty) {
        sweepRounds = 0;
      }
      scheduleNext();
    },
    markResolved(dbName: string): void {
      pending.delete(dbName);
      if (pending.size === 0 && !sweeping) {
        cancelTimer();
        sweepRounds = 0;
      }
    },
    stop(): void {
      generation += 1;
      pending.clear();
      cancelTimer();
      sweepRounds = 0;
    },
    pendingDbNames(): string[] {
      return Array.from(pending.keys());
    },
  };
}
