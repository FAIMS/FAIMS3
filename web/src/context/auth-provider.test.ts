// SPDX-License-Identifier: Apache-2.0
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/constants', () => ({
  config: {
    apiUrl: 'http://api.test',
    webUrl: 'http://web.test',
    webHomeUrl: 'http://web.test/',
    refreshIntervalMs: 60_000,
  },
}));

vi.mock('@/hooks/queries', () => ({
  getCurrentUser: vi.fn(async () => ({
    id: 'ada',
    name: 'Ada',
    email: 'ada@example.com',
    isVerified: true,
    hasLocalProfile: true,
  })),
}));

vi.mock('jwt-decode', () => ({
  jwtDecode: () => ({
    username: 'ada',
    name: 'Ada',
    server: 'http://api.test',
    exp: Math.floor(Date.now() / 1000) + 300,
    globalRoles: [],
    resourceRoles: [],
    '_couchdb.roles': [],
  }),
}));

import {enterProtectedRoute} from './auth-provider';

describe('protected route bootstrap', () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('allows the protected route when the cookie refresh succeeds', async () => {
    const bootstrap = vi.fn(async () => true);
    const getUserDetails = vi.fn(async () => ({
      status: 'success' as const,
      message: '',
    }));

    const decision = await enterProtectedRoute({bootstrap, getUserDetails});
    expect(decision).toBe('allow');
    expect(bootstrap).toHaveBeenCalledOnce();
    expect(localStorage.length).toBe(0);
  });

  it('sends the user to sign-in when the cookie refresh fails', async () => {
    const decision = await enterProtectedRoute({
      bootstrap: async () => false,
      getUserDetails: async () => ({status: 'success', message: ''}),
    });
    expect(decision).toBe('signin');
  });

  it('exchanges a login handoff without storing a refresh token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({accessToken: 'access-1'}), {status: 200})
      )
    );
    const getUserDetails = vi.fn(async () => ({
      status: 'success' as const,
      message: '',
    }));
    const decision = await enterProtectedRoute({
      exchangeToken: 'handoff',
      bootstrap: async () => false,
      getUserDetails,
    });
    expect(decision).toBe('allow');
    expect(getUserDetails).toHaveBeenCalledWith('access-1');
    expect(localStorage.length).toBe(0);
    expect(
      JSON.stringify((fetch as ReturnType<typeof vi.fn>).mock.calls)
    ).not.toContain('refreshToken');
  });
});
