// SPDX-License-Identifier: Apache-2.0

import {
  DbTokenDeniedReason,
  PostDbTokensResponse,
  Role,
} from '@faims3/data-model';
import {describe, expect, it, vi} from 'vitest';
import {
  DbTokenDeniedError,
  DbTokenService,
  DbTokenStoreAdapter,
} from './dbTokenService';

function createServiceHarness(options?: {
  nowMs?: () => number;
  refreshWindowMs?: number;
  activated?: string[];
  fetchDbTokens?: DbTokenStoreAdapter['fetchDbTokens'];
  refreshAppToken?: DbTokenStoreAdapter['refreshAppToken'];
}) {
  let currentNow = 1_700_000_000_000;
  const nowMs = options?.nowMs ?? (() => currentNow);
  const service = new DbTokenService({
    nowMs,
    refreshWindowMs: () => options?.refreshWindowMs ?? 60_000,
  });

  const onEffectiveRolesUpdated = vi.fn();
  const onProjectDenied = vi.fn();
  const refreshAppToken = vi.fn(
    options?.refreshAppToken ?? (async () => undefined)
  );
  const fetchDbTokens = vi.fn(
    options?.fetchDbTokens ??
      (async (
        _serverId: string,
        _username: string,
        projectIds: string[]
      ): Promise<PostDbTokensResponse> => {
        const exp = Math.floor(nowMs() / 1000) + 300;
        const tokens: PostDbTokensResponse['tokens'] = {};
        for (const id of projectIds) {
          tokens[id] = {
            token: `db-tok-${id}-${exp}`,
            exp,
            effectiveRoles: [Role.PROJECT_CONTRIBUTOR],
          };
        }
        return {tokens, denied: {}};
      })
  );

  const adapter: DbTokenStoreAdapter = {
    getActiveUserForServer: serverId => ({
      serverId: serverId ?? 'srv-1',
      username: 'ada',
    }),
    getActivatedProjectIds: () => options?.activated ?? ['p1', 'p2', 'p3'],
    fetchDbTokens,
    refreshAppToken,
    onEffectiveRolesUpdated,
    onProjectDenied,
  };
  service.bindAdapter(adapter);

  return {
    service,
    fetchDbTokens,
    refreshAppToken,
    onEffectiveRolesUpdated,
    onProjectDenied,
    advanceMs: (ms: number) => {
      currentNow += ms;
    },
  };
}

describe('DbTokenService', () => {
  it('coalesces concurrent token requests for activated projects into a single batch call', async () => {
    let resolveFetch!: (value: PostDbTokensResponse) => void;
    const {service, fetchDbTokens, onEffectiveRolesUpdated} =
      createServiceHarness({
        activated: ['p1', 'p2', 'p3'],
        fetchDbTokens: () =>
          new Promise<PostDbTokensResponse>(resolve => {
            resolveFetch = resolve;
          }),
      });

    const p1Promise = service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p1',
    });
    const p2Promise = service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p2',
    });
    const p3Promise = service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p3',
    });

    expect(fetchDbTokens).toHaveBeenCalledTimes(1);
    expect(fetchDbTokens.mock.calls[0][2]).toEqual(['p1', 'p2', 'p3']);

    resolveFetch({
      tokens: {
        p1: {
          token: 'tok-p1',
          exp: 1_700_000_300,
          effectiveRoles: [Role.PROJECT_ADMIN],
        },
        p2: {
          token: 'tok-p2',
          exp: 1_700_000_300,
          effectiveRoles: [Role.PROJECT_CONTRIBUTOR],
        },
        p3: {
          token: 'tok-p3',
          exp: 1_700_000_300,
          effectiveRoles: [Role.PROJECT_GUEST],
        },
      },
      denied: {},
    });

    await expect(
      Promise.all([p1Promise, p2Promise, p3Promise])
    ).resolves.toEqual(['tok-p1', 'tok-p2', 'tok-p3']);
    expect(onEffectiveRolesUpdated).toHaveBeenCalledWith('srv-1', {
      p1: [Role.PROJECT_ADMIN],
      p2: [Role.PROJECT_CONTRIBUTOR],
      p3: [Role.PROJECT_GUEST],
    });
  });

  it('serves cached token until entering the proactive 60s refresh window', async () => {
    const {service, fetchDbTokens, advanceMs} = createServiceHarness({
      activated: ['p1'],
      refreshWindowMs: 60_000,
    });

    const first = await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p1',
    });
    expect(fetchDbTokens).toHaveBeenCalledTimes(1);

    // 200s elapsed (100s left > 60s window): still cached
    advanceMs(200_000);
    const second = await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p1',
    });
    expect(second).toBe(first);
    expect(fetchDbTokens).toHaveBeenCalledTimes(1);

    // Another 50s elapsed (50s left <= 60s window): triggers proactive refresh
    advanceMs(50_000);
    const third = await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p1',
    });
    expect(third).not.toBe(first);
    expect(fetchDbTokens).toHaveBeenCalledTimes(2);
  });

  it('bypasses cache on forceRefresh (used for single 401 retry)', async () => {
    const {service, fetchDbTokens, advanceMs} = createServiceHarness({
      activated: ['p1'],
    });

    const first = await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p1',
    });
    advanceMs(5_000);
    const forced = await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p1',
      forceRefresh: true,
    });
    expect(forced).not.toBe(first);
    expect(fetchDbTokens).toHaveBeenCalledTimes(2);
  });

  it('isolates per-project denials without breaking sibling projects in the same batch', async () => {
    const {service, onProjectDenied} = createServiceHarness({
      activated: ['p-ok', 'p-denied'],
      fetchDbTokens: async () => ({
        tokens: {
          'p-ok': {
            token: 'tok-ok',
            exp: 1_700_000_300,
            effectiveRoles: [Role.PROJECT_CONTRIBUTOR],
          },
        },
        denied: {
          'p-denied': 'forbidden' as DbTokenDeniedReason,
        },
      }),
    });

    const okPromise = service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p-ok',
    });
    const deniedPromise = service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p-denied',
    });

    await expect(okPromise).resolves.toBe('tok-ok');
    await expect(deniedPromise).rejects.toBeInstanceOf(DbTokenDeniedError);
    await expect(deniedPromise).rejects.toMatchObject({
      projectId: 'p-denied',
      reason: 'forbidden',
    });
    expect(onProjectDenied).toHaveBeenCalledWith({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p-denied',
      reason: 'forbidden',
    });
  });

  it('retries once after refreshing the Mode 1 App Token when /api/auth/db-tokens returns 401', async () => {
    let calls = 0;
    const {service, fetchDbTokens, refreshAppToken} = createServiceHarness({
      activated: ['p1'],
      fetchDbTokens: async () => {
        calls += 1;
        if (calls === 1) {
          const err = new Error('HTTP 401 Unauthorized') as Error & {
            status: number;
          };
          err.status = 401;
          throw err;
        }
        return {
          tokens: {
            p1: {
              token: 'tok-after-refresh',
              exp: 1_700_000_300,
              effectiveRoles: [Role.PROJECT_CONTRIBUTOR],
            },
          },
          denied: {},
        };
      },
    });

    const token = await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p1',
    });
    expect(token).toBe('tok-after-refresh');
    expect(refreshAppToken).toHaveBeenCalledTimes(1);
    expect(refreshAppToken).toHaveBeenCalledWith('srv-1', 'ada');
    expect(fetchDbTokens).toHaveBeenCalledTimes(2);
  });

  it('clears cached tokens on user switch, project deactivation, and full logout', async () => {
    const {service, fetchDbTokens} = createServiceHarness({
      activated: ['p1', 'p2'],
    });

    await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p1',
    });
    expect(fetchDbTokens).toHaveBeenCalledTimes(1);

    // Deactivate p1 only: p2 stays cached
    service.clearTokenForProject('srv-1', 'ada', 'p1');
    await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p2',
    });
    expect(fetchDbTokens).toHaveBeenCalledTimes(1);

    // Clear all tokens for user (e.g. user switch): p2 must refetch
    service.clearTokensForUser('srv-1', 'ada');
    await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p2',
    });
    expect(fetchDbTokens).toHaveBeenCalledTimes(2);

    // Clear all (logout): refetches again
    service.clearAll();
    await service.getDbToken({
      serverId: 'srv-1',
      username: 'ada',
      projectId: 'p2',
    });
    expect(fetchDbTokens).toHaveBeenCalledTimes(3);
  });
});
