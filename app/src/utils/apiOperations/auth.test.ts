// SPDX-License-Identifier: Apache-2.0
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const {platform, fetchManagerPost} = vi.hoisted(() => ({
  platform: {isWeb: true},
  fetchManagerPost: vi.fn(),
}));

vi.mock('../../buildconfig', () => ({
  get IS_WEB_PLATFORM() {
    return platform.isWeb;
  },
}));

vi.mock('./client', () => ({
  default: {
    post: fetchManagerPost,
  },
}));

import {AUTH_MODE_HEADER, COOKIE_AUTH_MODE} from '@faims3/data-model';
import {
  cookieAuthOptions,
  exchangeLoginToken,
  logoutServerSession,
  requestTokenRefresh,
  resetAuthSingleFlight,
} from './auth';

describe('app auth apiOperations', () => {
  beforeEach(() => {
    platform.isWeb = true;
    fetchManagerPost.mockReset();
    resetAuthSingleFlight();
  });

  afterEach(() => {
    resetAuthSingleFlight();
    vi.unstubAllGlobals();
  });

  describe('cookieAuthOptions', () => {
    it('returns cookie credentials and header on web, undefined on native', () => {
      platform.isWeb = true;
      expect(cookieAuthOptions()).toEqual({
        credentials: 'include',
        headers: {[AUTH_MODE_HEADER]: COOKIE_AUTH_MODE},
      });

      platform.isWeb = false;
      expect(cookieAuthOptions()).toBeUndefined();
    });
  });

  describe('exchangeLoginToken', () => {
    it('sends cookie mode on web and rejects a refreshToken in the response', async () => {
      platform.isWeb = true;
      const fetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({accessToken: 'web-jwt'}), {status: 200})
      );
      vi.stubGlobal('fetch', fetchMock);

      const res = await exchangeLoginToken({
        serverUrl: 'http://api.test',
        exchangeToken: 'handoff-1',
      });
      expect(res).toEqual({accessToken: 'web-jwt'});
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://api.test/api/auth/exchange');
      expect(init.credentials).toBe('include');
      expect(init.headers[AUTH_MODE_HEADER]).toBe(COOKIE_AUTH_MODE);

      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({accessToken: 'web-jwt', refreshToken: 'leaked'}),
          {status: 200}
        )
      );
      await expect(
        exchangeLoginToken({
          serverUrl: 'http://api.test',
          exchangeToken: 'handoff-2',
        })
      ).rejects.toThrow(/refresh token/i);
    });

    it('uses body mode on native and returns both access and refresh tokens', async () => {
      platform.isWeb = false;
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              accessToken: 'native-jwt',
              refreshToken: 'native-rt',
            }),
            {status: 200}
          )
      );
      vi.stubGlobal('fetch', fetchMock);

      const res = await exchangeLoginToken({
        serverUrl: 'http://api.test',
        exchangeToken: 'handoff-native',
      });
      expect(res).toEqual({
        accessToken: 'native-jwt',
        refreshToken: 'native-rt',
      });
      const [, init] = fetchMock.mock.calls[0];
      expect(init.credentials).toBeUndefined();
      expect(init.headers[AUTH_MODE_HEADER]).toBeUndefined();
    });
  });

  describe('requestTokenRefresh', () => {
    it('coalesces concurrent web refreshes via single-flight and rejects refreshToken in body', async () => {
      platform.isWeb = true;
      fetchManagerPost.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 15));
        return {token: 'refreshed-jwt'};
      });

      const [r1, r2] = await Promise.all([
        requestTokenRefresh('srv-1', 'ada', {username: 'ada'}),
        requestTokenRefresh('srv-1', 'ada', {username: 'ada'}),
      ]);

      expect(r1).toEqual({token: 'refreshed-jwt'});
      expect(r2).toEqual({token: 'refreshed-jwt'});
      expect(fetchManagerPost).toHaveBeenCalledTimes(1);
      expect(fetchManagerPost).toHaveBeenCalledWith(
        'srv-1',
        'ada',
        '/api/auth/refresh',
        {username: 'ada'},
        {
          useToken: false,
          credentials: 'include',
          headers: {[AUTH_MODE_HEADER]: COOKIE_AUTH_MODE},
        }
      );

      fetchManagerPost.mockResolvedValueOnce({
        token: 'refreshed-jwt',
        refreshToken: 'leaked',
      });
      await expect(
        requestTokenRefresh('srv-1', 'ada', {username: 'ada'})
      ).rejects.toThrow(/refresh token/i);
    });

    it('sends the body input directly on native without cookie options', async () => {
      platform.isWeb = false;
      fetchManagerPost.mockResolvedValue({token: 'native-refreshed'});

      const res = await requestTokenRefresh('srv-1', 'ada', {
        refreshToken: 'native-rt',
      });
      expect(res).toEqual({token: 'native-refreshed'});
      expect(fetchManagerPost).toHaveBeenCalledWith(
        'srv-1',
        'ada',
        '/api/auth/refresh',
        {refreshToken: 'native-rt'}
      );
    });
  });

  describe('logoutServerSession', () => {
    it('calls cookie-mode PUT /api/auth/logout on web without refreshToken', async () => {
      platform.isWeb = true;
      const fetchMock = vi.fn(async () => new Response(null, {status: 200}));
      vi.stubGlobal('fetch', fetchMock);

      await logoutServerSession({
        serverUrl: 'http://api.test',
        username: 'ada',
        accessToken: 'jwt-1',
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://api.test/api/auth/logout');
      expect(init.method).toBe('PUT');
      expect(init.credentials).toBe('include');
      expect(init.headers[AUTH_MODE_HEADER]).toBe(COOKIE_AUTH_MODE);
      expect(init.headers.Authorization).toBe('Bearer jwt-1');
      expect(JSON.parse(init.body)).toEqual({username: 'ada'});
    });

    it('calls legacy PUT /auth/logout on native only when refreshToken is present', async () => {
      platform.isWeb = false;
      const fetchMock = vi.fn(async () => new Response(null, {status: 200}));
      vi.stubGlobal('fetch', fetchMock);

      await logoutServerSession({
        serverUrl: 'http://api.test',
        username: 'ada',
        accessToken: 'jwt-1',
      });
      expect(fetchMock).not.toHaveBeenCalled();

      await logoutServerSession({
        serverUrl: 'http://api.test',
        username: 'ada',
        accessToken: 'jwt-1',
        refreshToken: 'rt-1',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://api.test/auth/logout');
      expect(init.method).toBe('PUT');
      expect(init.headers.Authorization).toBe('Bearer jwt-1');
      expect(JSON.parse(init.body)).toEqual({refreshToken: 'rt-1'});
    });
  });
});
