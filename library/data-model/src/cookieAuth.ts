// SPDX-License-Identifier: Apache-2.0
/**
 * Shared browser cookie-mode auth transport and response validation.
 * The refresh token stays in an HttpOnly cookie; these helpers reject any
 * response body that attempts to return one to JavaScript.
 */

import {
  AUTH_MODE_HEADER,
  COOKIE_AUTH_MODE,
  PostExchangeTokenInput,
  PostExchangeTokenResponseSchema,
  PostRefreshTokenInput,
  PostRefreshTokenResponseSchema,
  PutLogoutInput,
} from './api';
import {type SingleFlight} from './utils';

/** Error thrown when a cookie-mode auth HTTP request returns a non-2xx status. */
export class CookieAuthHttpError extends Error {
  readonly response: Response;

  constructor(message: string, response: Response) {
    super(message);
    this.name = 'CookieAuthHttpError';
    this.response = response;
  }
}

/** Standard JSON + cookie-mode auth headers for browser auth requests. */
export function cookieAuthHeaders(
  accessToken?: string
): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    [AUTH_MODE_HEADER]: COOKIE_AUTH_MODE,
    ...(accessToken ? {Authorization: `Bearer ${accessToken}`} : {}),
  };
}

function assertNoBrowserRefreshToken(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('Invalid authentication response body');
  }
  if ('refreshToken' in body) {
    throw new Error('Refresh token was returned to the browser');
  }
  return body as Record<string, unknown>;
}

/** Validate a cookie-mode `POST /api/auth/exchange` JSON body and return its access token. */
export function parseCookieExchangeResponse(body: unknown): string {
  const safe = assertNoBrowserRefreshToken(body);
  const parsed = PostExchangeTokenResponseSchema.safeParse(safe);
  if (!parsed.success || !parsed.data.accessToken) {
    throw new Error('Access token missing from authentication response');
  }
  return parsed.data.accessToken;
}

/** Validate a cookie-mode `POST /api/auth/refresh` JSON body and return its access token. */
export function parseCookieRefreshResponse(body: unknown): string {
  const safe = assertNoBrowserRefreshToken(body);
  const parsed = PostRefreshTokenResponseSchema.safeParse(safe);
  if (!parsed.success || !parsed.data.token) {
    throw new Error('Access token missing from authentication response');
  }
  return parsed.data.token;
}

/** Cookie-mode `POST /api/auth/exchange`. Returns the access token only. */
export async function postCookieAuthExchange({
  apiUrl,
  exchangeToken,
  singleFlight,
}: {
  apiUrl: string;
  exchangeToken: string;
  singleFlight?: SingleFlight;
}): Promise<string> {
  const run = async () => {
    const response = await fetch(`${apiUrl}/api/auth/exchange`, {
      method: 'POST',
      credentials: 'include',
      headers: cookieAuthHeaders(),
      body: JSON.stringify({exchangeToken} satisfies PostExchangeTokenInput),
    });
    if (!response.ok) {
      throw new CookieAuthHttpError(
        `Token exchange failed: ${response.status}`,
        response
      );
    }
    return parseCookieExchangeResponse(await response.json());
  };
  return singleFlight
    ? singleFlight.run(`exchange:${exchangeToken}`, run)
    : run();
}

/** Cookie-mode `POST /api/auth/refresh`. Omit `username` only when a single cookie is expected. */
export async function postCookieAuthRefresh({
  apiUrl,
  username,
  singleFlight,
  singleFlightKey,
}: {
  apiUrl: string;
  username?: string;
  singleFlight?: SingleFlight;
  singleFlightKey?: string;
}): Promise<string> {
  const run = async () => {
    const body: PostRefreshTokenInput = username ? {username} : {};
    const response = await fetch(`${apiUrl}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: cookieAuthHeaders(),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new CookieAuthHttpError(
        `Authentication request failed: ${response.status}`,
        response
      );
    }
    return parseCookieRefreshResponse(await response.json());
  };
  return singleFlight
    ? singleFlight.run(singleFlightKey ?? `refresh:${username ?? ''}`, run)
    : run();
}

/** Cookie-mode `PUT /api/auth/logout`. Sends `username` hint and optional Bearer token. */
export async function putCookieAuthLogout({
  apiUrl,
  username,
  accessToken,
}: {
  apiUrl: string;
  username: string;
  accessToken?: string;
}): Promise<Response> {
  const body: PutLogoutInput = {username};
  return await fetch(`${apiUrl}/api/auth/logout`, {
    method: 'PUT',
    credentials: 'include',
    headers: cookieAuthHeaders(accessToken),
    body: JSON.stringify(body),
  });
}
