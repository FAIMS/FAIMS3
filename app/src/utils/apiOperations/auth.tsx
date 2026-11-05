// SPDX-License-Identifier: Apache-2.0
import {
  PostRefreshTokenInput,
  PostRefreshTokenResponse,
  PutLogoutInput,
} from '@faims3/data-model';
import {IS_WEB_PLATFORM} from '../../buildconfig';
import {singleFlight} from '../singleFlight';
import FetchManager from './client';

const COOKIE_AUTH_HEADERS = {'X-FAIMS-Auth-Mode': 'cookie'};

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
        {
          useToken: false,
          credentials: 'include',
          headers: COOKIE_AUTH_HEADERS,
        }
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
 * Invalidate one session. Browser: cookie-mode logout. Native: body refresh token.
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
  if (IS_WEB_PLATFORM) {
    await fetch(`${serverUrl}/api/auth/logout`, {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...COOKIE_AUTH_HEADERS,
        ...(accessToken ? {Authorization: `Bearer ${accessToken}`} : {}),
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
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? {Authorization: `Bearer ${accessToken}`} : {}),
    },
    body: JSON.stringify({refreshToken} satisfies PutLogoutInput),
  });
};
