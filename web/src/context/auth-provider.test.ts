// SPDX-License-Identifier: Apache-2.0
import {act, renderHook} from '@testing-library/react';
import {createElement, type ReactNode} from 'react';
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
  getCurrentUser: vi.fn(async ({token}: {token: string}) => {
    const id = token.startsWith('target-') ? 'bob' : 'ada';
    return {
      id,
      name: id === 'bob' ? 'Bob' : 'Ada',
      email: `${id}@example.com`,
      isVerified: true,
      hasLocalProfile: true,
    };
  }),
}));

vi.mock('jwt-decode', () => ({
  jwtDecode: (token: string) => {
    const username = token.startsWith('target-') ? 'bob' : 'ada';
    return {
      username,
      name: username === 'bob' ? 'Bob' : 'Ada',
      server: 'http://api.test',
      exp: Math.floor(Date.now() / 1000) + 300,
      globalRoles: [],
      resourceRoles: [],
      '_couchdb.roles': [],
    };
  },
}));

import {resetAuthSingleFlight} from '@/lib/cookie-auth';
import {AuthProvider, enterProtectedRoute, useAuth} from './auth-provider';

const wrapper = ({children}: {children: ReactNode}) =>
  createElement(AuthProvider, null, children);

describe('protected route bootstrap', () => {
  afterEach(() => {
    resetAuthSingleFlight();
    localStorage.clear();
    sessionStorage.clear();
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

  it('skips cookie refresh on subsequent route loads after exchange login', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({accessToken: 'access-1'}), {status: 200})
    );
    vi.stubGlobal('fetch', fetchMock);

    const {result} = renderHook(() => useAuth(), {wrapper});

    // Initial login with ?exchangeToken=
    await act(async () => {
      const decision = await enterProtectedRoute({
        exchangeToken: 'handoff',
        bootstrap: result.current.bootstrap,
        getUserDetails: result.current.getUserDetails,
      });
      expect(decision).toBe('allow');
    });

    // Immediate redirect (/ -> /teams) or child navigation without exchangeToken
    // must NOT fire an unhinted /api/auth/refresh.
    await act(async () => {
      const decision = await enterProtectedRoute({
        bootstrap: result.current.bootstrap,
        getUserDetails: result.current.getUserDetails,
      });
      expect(decision).toBe('allow');
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://api.test/api/auth/exchange'
    );
    expect(localStorage.length).toBe(0);
  });

  it('preserves impersonation across reload using a non-secret sessionStorage bookmark', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.endsWith('/api/auth/refresh') && body.username === 'bob') {
        return new Response(JSON.stringify({token: 'target-access-2'}), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({error: {message: 'bad hint'}}), {
        status: 400,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    // Mount 1: admin logs in and starts impersonating bob.
    const first = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      await first.result.current.getUserDetails('admin-access-1');
    });
    await act(async () => {
      const res =
        await first.result.current.startImpersonation('target-access-1');
      expect(res.status).toBe('success');
    });
    first.unmount();

    // No tokens are persisted anywhere in storage.
    expect(localStorage.length).toBe(0);
    const stored = JSON.stringify(sessionStorage);
    expect(stored).not.toContain('admin-access-1');
    expect(stored).not.toContain('target-access-1');

    // Mount 2 (after full reload): bootstrap sends username=bob and keeps banner state.
    const second = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      expect(await second.result.current.bootstrap()).toBe(true);
    });
    expect(second.result.current.isImpersonating).toBe(true);
    expect(second.result.current.impersonatorName).toBe('Ada');
    expect(second.result.current.user?.user.id).toBe('bob');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      username: 'bob',
    });
  });

  it('falls back to the admin session on reload when the impersonation cookie expired', async () => {
    sessionStorage.setItem(
      'faims.impersonation',
      JSON.stringify({
        adminUsername: 'ada',
        targetUsername: 'bob',
        adminDisplayName: 'Ada',
      })
    );
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.username === 'ada') {
        return new Response(JSON.stringify({token: 'admin-access-2'}), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({error: {message: 'expired'}}), {
        status: 400,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const {result} = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      expect(await result.current.bootstrap()).toBe(true);
    });
    expect(result.current.isImpersonating).toBe(false);
    expect(result.current.user?.user.id).toBe('ada');
    expect(sessionStorage.getItem('faims.impersonation')).toBeNull();
  });

  it('falls back to unhinted cookie refresh when activeUsername bookmark is stale', async () => {
    sessionStorage.setItem('faims.activeUsername', 'stale-user');
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (!body.username) {
        return new Response(JSON.stringify({token: 'admin-access-1'}), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({error: {message: 'unknown hint'}}), {
        status: 400,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const {result} = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      expect(await result.current.bootstrap()).toBe(true);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      username: 'stale-user',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({});
    expect(result.current.user?.user.id).toBe('ada');
    expect(sessionStorage.getItem('faims.activeUsername')).toBe('ada');
    expect(localStorage.length).toBe(0);
  });

  it('stashes admin relogin email on reload when both impersonation and admin cookies expired', async () => {
    sessionStorage.setItem(
      'faims.impersonation',
      JSON.stringify({
        adminUsername: 'ada',
        targetUsername: 'bob',
        adminDisplayName: 'Ada',
        adminReloginEmail: 'ada@example.com',
      })
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, {status: 400}))
    );

    const {result} = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      expect(await result.current.bootstrap()).toBe(false);
    });
    expect(result.current.user).toBeNull();
    expect(result.current.isImpersonating).toBe(false);
    expect(sessionStorage.getItem('faims.reloginEmail')).toBe(
      'ada@example.com'
    );
    expect(sessionStorage.getItem('faims.activeUsername')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('refreshToken updates the in-memory session and stashes relogin email on failure', async () => {
    let shouldFail = false;
    const fetchMock = vi.fn(async () =>
      shouldFail
        ? new Response(null, {status: 400})
        : new Response(JSON.stringify({token: 'admin-access-2'}), {status: 200})
    );
    vi.stubGlobal('fetch', fetchMock);

    const {result} = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      await result.current.getUserDetails('admin-access-1');
    });

    await act(async () => {
      const res = await result.current.refreshToken();
      expect(res.status).toBe('success');
    });
    expect(result.current.user?.token).toBe('admin-access-2');
    expect(localStorage.length).toBe(0);

    shouldFail = true;
    await act(async () => {
      const res = await result.current.refreshToken();
      expect(res.status).toBe('error');
    });
    expect(result.current.user).toBeNull();
    expect(sessionStorage.getItem('faims.reloginEmail')).toBe(
      'ada@example.com'
    );
    expect(sessionStorage.getItem('faims.activeUsername')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('refreshToken returns to admin session when impersonation refresh fails', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.endsWith('/api/auth/logout')) {
        return new Response(null, {status: 200});
      }
      if (url.endsWith('/api/auth/refresh') && body.username === 'ada') {
        return new Response(JSON.stringify({token: 'admin-access-restored'}), {
          status: 200,
        });
      }
      return new Response(null, {status: 400});
    });
    vi.stubGlobal('fetch', fetchMock);

    const {result} = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      await result.current.getUserDetails('admin-access-1');
    });
    await act(async () => {
      await result.current.startImpersonation('target-access-1');
    });

    await act(async () => {
      const res = await result.current.refreshToken();
      expect(res.status).toBe('error');
      expect(res.message).toMatch(/impersonation session ended/i);
    });
    expect(result.current.isImpersonating).toBe(false);
    expect(result.current.user?.user.id).toBe('ada');
    expect(result.current.user?.token).toBe('admin-access-restored');
    expect(localStorage.length).toBe(0);
  });

  it('logout clears local state and sends cookie-mode logout for regular and impersonated sessions', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.endsWith('/api/auth/refresh') && body.username === 'ada') {
        return new Response(JSON.stringify({token: 'admin-fresh'}), {
          status: 200,
        });
      }
      return new Response(null, {status: 200});
    });
    vi.stubGlobal('fetch', fetchMock);

    // Regular logout
    const regular = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      await regular.result.current.getUserDetails('admin-access-1');
    });
    await act(async () => {
      await regular.result.current.logout();
    });
    expect(regular.result.current.user).toBeNull();
    expect(sessionStorage.getItem('faims.activeUsername')).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://api.test/api/auth/logout',
      expect.objectContaining({
        method: 'PUT',
        credentials: 'include',
        body: JSON.stringify({username: 'ada'}),
      })
    );
    regular.unmount();

    // Logout while impersonating logs out both target and admin
    fetchMock.mockClear();
    const imp = renderHook(() => useAuth(), {wrapper});
    await act(async () => {
      await imp.result.current.getUserDetails('admin-access-1');
    });
    await act(async () => {
      await imp.result.current.startImpersonation('target-access-1');
    });
    await act(async () => {
      await imp.result.current.logout();
    });
    expect(imp.result.current.user).toBeNull();
    expect(imp.result.current.isImpersonating).toBe(false);
    const logoutCalls = fetchMock.mock.calls.filter(([u]) =>
      String(u).endsWith('/api/auth/logout')
    );
    expect(
      logoutCalls.map(([, init]) => JSON.parse(String(init?.body)))
    ).toEqual([{username: 'bob'}, {username: 'ada'}]);
    expect(localStorage.length).toBe(0);
  });

  it('startImpersonation refuses when unauthenticated or already impersonating, and stopImpersonation restores admin', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.endsWith('/api/auth/logout')) {
        return new Response(null, {status: 200});
      }
      if (url.endsWith('/api/auth/refresh') && body.username === 'ada') {
        return new Response(JSON.stringify({token: 'admin-restored'}), {
          status: 200,
        });
      }
      return new Response(null, {status: 400});
    });
    vi.stubGlobal('fetch', fetchMock);

    const {result} = renderHook(() => useAuth(), {wrapper});

    // No active session
    await act(async () => {
      const res = await result.current.startImpersonation('target-access-1');
      expect(res.status).toBe('error');
    });

    await act(async () => {
      await result.current.getUserDetails('admin-access-1');
    });
    await act(async () => {
      const res = await result.current.startImpersonation('target-access-1');
      expect(res.status).toBe('success');
    });

    // Already impersonating
    await act(async () => {
      const res = await result.current.startImpersonation('target-access-2');
      expect(res.status).toBe('error');
      expect(res.message).toMatch(/already impersonating/i);
    });

    // Stop impersonation restores admin session
    await act(async () => {
      await result.current.stopImpersonation();
    });
    expect(result.current.isImpersonating).toBe(false);
    expect(result.current.user?.user.id).toBe('ada');
    expect(result.current.user?.token).toBe('admin-restored');
    expect(localStorage.length).toBe(0);
  });
});
