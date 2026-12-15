// SPDX-License-Identifier: Apache-2.0
/**
 * Transient, in-memory Mode 2 Per-DB Token Service.
 *
 * - Strictly in-memory: Mode 2 DB tokens are NEVER written to Redux,
 *   redux-persist, IndexedDB, or localStorage.
 * - Coalesced single-flight batching: when any activated survey needs a DB
 *   token (cold cache, within `config.dbTokenRefreshWindowMs` of expiry, or
 *   after a CouchDB 401), collects all activated surveys on that server whose
 *   tokens are missing or expiring soon and mints them in one
 *   `POST /api/auth/db-tokens` call (chunked at `MAX_DB_TOKENS_PER_REQUEST`).
 * - Per-survey denial isolation: a `'forbidden' | 'archived' | 'not_found'`
 *   entry in `denied` clears only that survey's cached token and notifies the
 *   bound store adapter so that survey's lifecycle probe runs without tearing
 *   down other surveys' replications.
 */
import {
  DbTokenDeniedReason,
  MAX_DB_TOKENS_PER_REQUEST,
  PostDbTokensResponse,
  Role,
} from '@faims3/data-model';
import {config} from '../../../buildconfig';

export interface CachedDbToken {
  token: string;
  /** Expiry timestamp in Unix seconds. */
  exp: number;
  effectiveRoles: Role[];
}

export class DbTokenDeniedError extends Error {
  readonly projectId: string;
  readonly reason: DbTokenDeniedReason;

  constructor(projectId: string, reason: DbTokenDeniedReason) {
    super(`DB token denied for project ${projectId}: ${reason}`);
    this.name = 'DbTokenDeniedError';
    this.projectId = projectId;
    this.reason = reason;
  }
}

export interface DbTokenStoreAdapter {
  /** Returns the active user identity `(serverId, username)` for `serverId`, if signed in. */
  getActiveUserForServer(
    serverId?: string
  ): {serverId: string; username: string} | undefined;
  /** Lists all activated project IDs on `serverId` so batch minting refreshes them together. */
  getActivatedProjectIds(serverId: string): string[];
  /** Calls `POST /api/auth/db-tokens` for the given server + user + projectIds. */
  fetchDbTokens(
    serverId: string,
    username: string,
    projectIds: string[]
  ): Promise<PostDbTokensResponse>;
  /** Refreshes the Mode 1 App Token on a 401 from `/api/auth/db-tokens`. */
  refreshAppToken?(serverId: string, username: string): Promise<void>;
  /** Updates Redux `effectiveRoles` whenever fresh DB tokens are minted. */
  onEffectiveRolesUpdated?(
    serverId: string,
    updates: Record<string, Role[]>
  ): void;
  /** Notifies the app when an individual survey is denied by `/api/auth/db-tokens`. */
  onProjectDenied?(params: {
    serverId: string;
    username: string;
    projectId: string;
    reason: DbTokenDeniedReason;
  }): void;
}

function cacheKey(serverId: string, username: string, projectId: string) {
  return `${serverId}::${username}::${projectId}`;
}

function userKey(serverId: string, username: string) {
  return `${serverId}::${username}`;
}

function isHttp401Error(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as {status?: unknown}).status;
  if (status === 401) return true;
  const message = (err as {message?: unknown}).message;
  return typeof message === 'string' && /\b401\b/.test(message);
}

export class DbTokenService {
  private cache = new Map<string, CachedDbToken>();
  private inFlight = new Map<
    string,
    {projectIds: Set<string>; promise: Promise<PostDbTokensResponse>}
  >();
  private adapter: DbTokenStoreAdapter | undefined;
  private nowMs: () => number;
  private refreshWindowMs: () => number;

  constructor(options?: {
    nowMs?: () => number;
    refreshWindowMs?: () => number;
  }) {
    this.nowMs = options?.nowMs ?? (() => Date.now());
    this.refreshWindowMs =
      options?.refreshWindowMs ?? (() => config.dbTokenRefreshWindowMs);
  }

  bindAdapter(adapter: DbTokenStoreAdapter): void {
    this.adapter = adapter;
  }

  /** Returns a cached entry only if it is valid beyond the proactive refresh window. */
  private getFreshCached(
    serverId: string,
    username: string,
    projectId: string
  ): CachedDbToken | undefined {
    const entry = this.cache.get(cacheKey(serverId, username, projectId));
    if (!entry) return undefined;
    if (entry.exp * 1000 - this.nowMs() <= this.refreshWindowMs()) {
      return undefined;
    }
    return entry;
  }

  /**
   * Resolves a Mode 2 CouchDB JWT for `(serverId, projectId)` using the
   * currently active user on `serverId`.
   */
  async getDbTokenForActiveUser({
    serverId,
    projectId,
    forceRefresh = false,
  }: {
    serverId?: string;
    projectId: string;
    forceRefresh?: boolean;
  }): Promise<string> {
    if (!this.adapter) {
      throw new Error('DbTokenService adapter is not bound.');
    }
    const identity = this.adapter.getActiveUserForServer(serverId);
    if (!identity) {
      throw new Error(
        `No authenticated user available for server ${serverId ?? '(default)'}`
      );
    }
    return this.getDbToken({
      serverId: identity.serverId,
      username: identity.username,
      projectId,
      forceRefresh,
    });
  }

  /**
   * Returns a valid Mode 2 DB token for `(serverId, username, projectId)`.
   * Coalesces concurrent requests into a single batch `POST /api/auth/db-tokens`.
   */
  async getDbToken({
    serverId,
    username,
    projectId,
    forceRefresh = false,
  }: {
    serverId: string;
    username: string;
    projectId: string;
    forceRefresh?: boolean;
  }): Promise<string> {
    if (!this.adapter) {
      throw new Error('DbTokenService adapter is not bound.');
    }

    if (!forceRefresh) {
      const cached = this.getFreshCached(serverId, username, projectId);
      if (cached) {
        return cached.token;
      }
    }

    const uKey = userKey(serverId, username);
    const existingFlight = this.inFlight.get(uKey);
    if (existingFlight && existingFlight.projectIds.has(projectId)) {
      const result = await existingFlight.promise;
      return this.extractOrThrow(serverId, username, projectId, result);
    }

    // Wait for an unrelated in-flight batch for the same user before issuing
    // a follow-up batch for this projectId, then re-check the cache.
    if (existingFlight) {
      try {
        await existingFlight.promise;
      } catch {
        // Ignore error from prior batch; we will run our own batch below.
      }
      if (!forceRefresh) {
        const cachedAfterWait = this.getFreshCached(
          serverId,
          username,
          projectId
        );
        if (cachedAfterWait) {
          return cachedAfterWait.token;
        }
      }
    }

    // Collect every activated project on this server that needs a token now,
    // plus the explicitly requested projectId.
    const activatedIds = this.adapter.getActivatedProjectIds(serverId);
    const needed = new Set<string>([projectId]);
    for (const id of activatedIds) {
      if (forceRefresh || !this.getFreshCached(serverId, username, id)) {
        needed.add(id);
      }
    }

    const batchIds = [...needed];
    const flightPromise = this.executeBatch(serverId, username, batchIds);
    this.inFlight.set(uKey, {projectIds: needed, promise: flightPromise});

    try {
      const result = await flightPromise;
      return this.extractOrThrow(serverId, username, projectId, result);
    } finally {
      if (this.inFlight.get(uKey)?.promise === flightPromise) {
        this.inFlight.delete(uKey);
      }
    }
  }

  private extractOrThrow(
    serverId: string,
    username: string,
    projectId: string,
    result: PostDbTokensResponse
  ): string {
    const minted = result.tokens[projectId];
    if (minted) {
      return minted.token;
    }
    const deniedReason = result.denied[projectId];
    if (deniedReason) {
      throw new DbTokenDeniedError(projectId, deniedReason);
    }
    // Fallback to cache in case another concurrent path populated it.
    const cached = this.cache.get(cacheKey(serverId, username, projectId));
    if (cached) {
      return cached.token;
    }
    throw new DbTokenDeniedError(projectId, 'forbidden');
  }

  private async executeBatch(
    serverId: string,
    username: string,
    projectIds: string[]
  ): Promise<PostDbTokensResponse> {
    const adapter = this.adapter!;
    const merged: PostDbTokensResponse = {tokens: {}, denied: {}};

    const chunks: string[][] = [];
    for (let i = 0; i < projectIds.length; i += MAX_DB_TOKENS_PER_REQUEST) {
      chunks.push(projectIds.slice(i, i + MAX_DB_TOKENS_PER_REQUEST));
    }

    let appTokenRefreshed = false;
    for (const chunk of chunks) {
      let response: PostDbTokensResponse;
      try {
        response = await adapter.fetchDbTokens(serverId, username, chunk);
      } catch (err) {
        if (
          !appTokenRefreshed &&
          isHttp401Error(err) &&
          adapter.refreshAppToken
        ) {
          appTokenRefreshed = true;
          await adapter.refreshAppToken(serverId, username);
          response = await adapter.fetchDbTokens(serverId, username, chunk);
        } else {
          throw err;
        }
      }

      const roleUpdates: Record<string, Role[]> = {};
      for (const [pid, entry] of Object.entries(response.tokens)) {
        merged.tokens[pid] = entry;
        this.cache.set(cacheKey(serverId, username, pid), entry);
        roleUpdates[pid] = entry.effectiveRoles;
      }

      if (
        Object.keys(roleUpdates).length > 0 &&
        adapter.onEffectiveRolesUpdated
      ) {
        adapter.onEffectiveRolesUpdated(serverId, roleUpdates);
      }

      for (const [pid, reason] of Object.entries(response.denied)) {
        merged.denied[pid] = reason;
        this.cache.delete(cacheKey(serverId, username, pid));
        adapter.onProjectDenied?.({
          serverId,
          username,
          projectId: pid,
          reason,
        });
      }
    }

    return merged;
  }

  /** Removes all cached DB tokens for a specific `(serverId, username)`. */
  clearTokensForUser(serverId: string, username: string): void {
    const prefix = `${serverId}::${username}::`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
    this.inFlight.delete(userKey(serverId, username));
  }

  /** Removes the cached DB token for a single project across all users on `serverId`. */
  clearTokenForProject(serverId: string, projectId: string): void {
    const prefix = `${serverId}::`;
    const suffix = `::${projectId}`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) {
        this.cache.delete(key);
      }
    }
  }

  /** Clears every cached DB token (e.g. store reset or tests). */
  clearAll(): void {
    this.cache.clear();
    this.inFlight.clear();
  }

  /** Inspects cached entry (for diagnostics/tests). */
  peekCached(
    serverId: string,
    username: string,
    projectId: string
  ): CachedDbToken | undefined {
    return this.cache.get(cacheKey(serverId, username, projectId));
  }
}

export const dbTokenService = new DbTokenService();

export function bindDbTokenStore(adapter: DbTokenStoreAdapter): void {
  dbTokenService.bindAdapter(adapter);
}
