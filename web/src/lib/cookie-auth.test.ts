// SPDX-License-Identifier: Apache-2.0
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/constants', () => ({
  config: {
    apiUrl: 'http://api.test',
  },
}));

import {
  AUTH_MODE_HEADER,
  LEGACY_IMPERSONATOR_KEY,
  LEGACY_USER_KEY,
  logoutCookieSession,
  purgeLegacyAuthStorage,
  refreshAccessToken,
  resetAuthSingleFlight,
} from './cookie-auth';

describe('browser refresh cookie client', () => {
  afterEach(() => {
    resetAuthSingleFlight();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('purges legacy session keys and does not write them back', () => {
    localStorage.setItem(
      LEGACY_USER_KEY,
      JSON.stringify({refreshToken: 'secret'})
    );
    localStorage.setItem(
      LEGACY_IMPERSONATOR_KEY,
      JSON.stringify({token: 'secret'})
    );
    purgeLegacyAuthStorage();
    expect(localStorage.getItem(LEGACY_USER_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_IMPERSONATOR_KEY)).toBeNull();
  });

  it('coalesces parallel refreshes into one request', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        await new Promise(resolve => setTimeout(resolve, 20));
        return new Response(JSON.stringify({token: 'access-1'}), {status: 200});
      })
    );

    const [first, second] = await Promise.all([
      refreshAccessToken('ada'),
      refreshAccessToken('ada'),
    ]);
    expect(first).toBe('access-1');
    expect(second).toBe('access-1');
    expect(calls).toBe(1);
    const [url, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('http://api.test/api/auth/refresh');
    expect(init.credentials).toBe('include');
    expect(init.headers[AUTH_MODE_HEADER]).toBe('cookie');
    expect(init.body).toBe(JSON.stringify({username: 'ada'}));
  });

  it('rejects a refresh response that includes a refresh token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({token: 'a', refreshToken: 'b'}), {
            status: 200,
          })
      )
    );
    await expect(refreshAccessToken('ada')).rejects.toThrow(/refresh token/i);
    expect(localStorage.getItem(LEGACY_USER_KEY)).toBeNull();
  });

  it('logs out with the username hint and does not send a refresh token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, {status: 200}))
    );
    await logoutCookieSession('ada', 'access-1');
    const [url, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('http://api.test/api/auth/logout');
    expect(init.credentials).toBe('include');
    expect(init.headers.Authorization).toBe('Bearer access-1');
    expect(JSON.parse(init.body)).toEqual({username: 'ada'});
    expect(JSON.stringify(init)).not.toContain('refreshToken');
  });
});
