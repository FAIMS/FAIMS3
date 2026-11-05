// SPDX-License-Identifier: Apache-2.0
/**
 * Browser session calls. The refresh token stays in an HttpOnly cookie;
 * these helpers never read or store it.
 */

import {config} from '@/constants';

export const LEGACY_USER_KEY = 'user';
export const LEGACY_IMPERSONATOR_KEY = 'impersonator';
export const AUTH_MODE_HEADER = 'X-FAIMS-Auth-Mode';

const inflight = new Map<string, Promise<unknown>>();

/** One in-flight promise per key. Concurrent callers share it. */
export function singleFlight<T>(
  key: string,
  run: () => Promise<T>
): Promise<T> {
  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const promise = run().finally(() => {
    if (inflight.get(key) === promise) {
      inflight.delete(key);
    }
  });
  inflight.set(key, promise);
  return promise;
}

/** Test hook. Production code does not need to reset the map. */
export function resetAuthSingleFlight(): void {
  inflight.clear();
}

/** Drop pre-cookie sessions. They cannot be converted into a cookie. */
export function purgeLegacyAuthStorage(): void {
  localStorage.removeItem(LEGACY_USER_KEY);
  localStorage.removeItem(LEGACY_IMPERSONATOR_KEY);
}

const cookieHeaders = (): HeadersInit => ({
  'Content-Type': 'application/json',
  [AUTH_MODE_HEADER]: 'cookie',
});

async function readAccessToken(response: Response): Promise<string> {
  if (!response.ok) {
    throw new Error('Authentication request failed');
  }
  const body = (await response.json()) as {
    token?: unknown;
    accessToken?: unknown;
    refreshToken?: unknown;
  };
  if ('refreshToken' in body) {
    throw new Error('Refresh token was returned to the browser');
  }
  const access =
    typeof body.accessToken === 'string'
      ? body.accessToken
      : typeof body.token === 'string'
        ? body.token
        : undefined;
  if (!access) {
    throw new Error('Access token missing from authentication response');
  }
  return access;
}

/** Cookie-mode refresh. Omit `username` only when a single cookie is expected. */
export function refreshAccessToken(username?: string): Promise<string> {
  return singleFlight(`refresh:${username ?? ''}`, async () => {
    const response = await fetch(`${config.apiUrl}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: cookieHeaders(),
      body: JSON.stringify(username ? {username} : {}),
    });
    return readAccessToken(response);
  });
}

/** Cookie-mode exchange. Returns the access token only. */
export function exchangeAccessToken(exchangeToken: string): Promise<string> {
  return singleFlight(`exchange:${exchangeToken}`, async () => {
    const response = await fetch(`${config.apiUrl}/api/auth/exchange`, {
      method: 'POST',
      credentials: 'include',
      headers: cookieHeaders(),
      body: JSON.stringify({exchangeToken}),
    });
    return readAccessToken(response);
  });
}

/** Cookie-mode logout. Failures are the caller's to ignore or surface. */
export async function logoutCookieSession(
  username: string,
  accessToken: string
): Promise<void> {
  const response = await fetch(`${config.apiUrl}/api/auth/logout`, {
    method: 'PUT',
    credentials: 'include',
    headers: {
      ...cookieHeaders(),
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({username}),
  });
  if (!response.ok) {
    throw new Error('Logout failed');
  }
}
