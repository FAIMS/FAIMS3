// SPDX-License-Identifier: Apache-2.0
/**
 * Browser session calls. The refresh token stays in an HttpOnly cookie;
 * these helpers never read or store it.
 */

import {config} from '@/constants';
import {
  AUTH_MODE_HEADER,
  COOKIE_AUTH_MODE,
  createSingleFlight,
  postCookieAuthExchange,
  postCookieAuthRefresh,
  putCookieAuthLogout,
} from '@faims3/data-model';

export {AUTH_MODE_HEADER, COOKIE_AUTH_MODE};

const authSingleFlight = createSingleFlight();

/** One in-flight promise per key. Concurrent callers share it. */
export function singleFlight<T>(
  key: string,
  run: () => Promise<T>
): Promise<T> {
  return authSingleFlight.run(key, run);
}

/** Test hook. Production code does not need to reset the map. */
export function resetAuthSingleFlight(): void {
  authSingleFlight.clear();
}

/** Cookie-mode refresh. Omit `username` only when a single cookie is expected. */
export function refreshAccessToken(username?: string): Promise<string> {
  return postCookieAuthRefresh({
    apiUrl: config.apiUrl,
    username,
    singleFlight: authSingleFlight,
  });
}

/** Cookie-mode exchange. Returns the access token only. */
export function exchangeAccessToken(exchangeToken: string): Promise<string> {
  return postCookieAuthExchange({
    apiUrl: config.apiUrl,
    exchangeToken,
    singleFlight: authSingleFlight,
  });
}

/** Cookie-mode logout. Failures are the caller's to ignore or surface. */
export async function logoutCookieSession(
  username: string,
  accessToken?: string
): Promise<void> {
  const response = await putCookieAuthLogout({
    apiUrl: config.apiUrl,
    username,
    accessToken,
  });
  if (!response.ok) {
    throw new Error('Logout failed');
  }
}
