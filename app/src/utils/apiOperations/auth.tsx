// SPDX-License-Identifier: Apache-2.0
/**
 * Auth transport. Browser builds use the HttpOnly refresh cookie and never see
 * a refresh token. Native builds send and receive the refresh token in bodies.
 * Callers should not branch on platform themselves.
 */
import {
  PostExchangeTokenInput,
  PostExchangeTokenResponseSchema,
  PostRefreshTokenInput,
  PostRefreshTokenResponse,
  PutLogoutInput,
} from '@faims3/data-model';
import {IS_WEB_PLATFORM} from '../../buildconfig';
import {singleFlight} from '../singleFlight';
import FetchManager from './client';

const COOKIE_AUTH_HEADERS = {'X-FAIMS-Auth-Mode': 'cookie'};

/** Extra fetch options for auth calls that set or read the refresh cookie. */
export const cookieAuthOptions = (): RequestInit | undefined =>
  IS_WEB_PLATFORM
    ? {credentials: 'include', headers: COOKIE_AUTH_HEADERS}
    : undefined;

/**
 * Exchange a one-time login handoff for a session. Browser: the server sets
 * the refresh cookie and only the access token is returned.
 * @throws if the server rejects the exchange, or returns a refresh token to a
 * browser build
 */
export const exchangeLoginToken = async ({
  serverUrl,
  exchangeToken,
}: {
  serverUrl: string;
  exchangeToken: string;
}): Promise<{accessToken: string; refreshToken?: string}> => {
  const response = await fetch(`${serverUrl}/api/auth/exchange`, {
    method: 'POST',
    ...(IS_WEB_PLATFORM ? {credentials: 'include'} : {}),
    headers: {
      'Content-Type': 'application/json',
      ...(IS_WEB_PLATFORM ? COOKIE_AUTH_HEADERS : {}),
    },
    body: JSON.stringify({exchangeToken} satisfies PostExchangeTokenInput),
  });
  if (!response.ok) {
    throw new Error(`Token exchange failed: ${response.status}`);
  }
  const {accessToken, refreshToken} = PostExchangeTokenResponseSchema.parse(
    await response.json()
  );
  if (IS_WEB_PLATFORM && refreshToken) {
    throw new Error('Refresh token was returned to the browser');
  }
  return {accessToken, refreshToken};
};

/**
 * Performs a token refresh using the /auth/refresh endpoint.
 * Browser builds send the username hint and the HttpOnly cookie.
 * Native builds send the refresh token in the body, as before.
 */
export const requestTokenRefresh = async (
  listingId: string,
  username: string,
  input: PostRefreshTokenInput
): Promise<PostRefreshTokenResponse> => {
  if (IS_WEB_PLATFORM) {
    return singleFlight(`refresh:${listingId}:${username}`, () =>
      FetchManager.post<PostRefreshTokenResponse>(
        listingId,
        username,
        '/api/auth/refresh',
        {username},
        {useToken: false, ...cookieAuthOptions()}
      )
    );
  }
  return await FetchManager.post<PostRefreshTokenResponse>(
    listingId,
    username,
    '/api/auth/refresh',
    input
  );
};

/**
 * Invalidate one session. Browser: cookie-mode logout. Native: body refresh
 * token; without one there is nothing to invalidate and no request is sent.
 */
export const logoutServerSession = async ({
  serverUrl,
  username,
  accessToken,
  refreshToken,
}: {
  serverUrl: string;
  username: string;
  accessToken?: string;
  refreshToken?: string;
}): Promise<void> => {
  const authorization: Record<string, string> = accessToken
    ? {Authorization: `Bearer ${accessToken}`}
    : {};
  if (IS_WEB_PLATFORM) {
    await fetch(`${serverUrl}/api/auth/logout`, {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...COOKIE_AUTH_HEADERS,
        ...authorization,
      },
      body: JSON.stringify({username}),
    });
    return;
  }
  if (!refreshToken) {
    return;
  }
  await fetch(`${serverUrl}/auth/logout`, {
    method: 'PUT',
    headers: {'Content-Type': 'application/json', ...authorization},
    body: JSON.stringify({refreshToken} satisfies PutLogoutInput),
  });
};
