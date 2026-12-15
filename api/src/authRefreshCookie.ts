// SPDX-License-Identifier: Apache-2.0
/**
 * HttpOnly refresh-token cookies for browser clients.
 *
 * One cookie per user on the Conductor host (`Path=/api/auth`), so a field-app
 * wallet and a Control Centre impersonation session can coexist. The value is
 * the refresh-token UUID. It is never logged.
 */

import {createHash} from 'crypto';
import {Response} from 'express';
import {config} from './buildconfig';
import {isCorsOriginAllowed} from './corsAllowlist';
import {
  consumeRefreshTokenForCookieMode,
  getTokenByCurrentOrPreviousToken,
  getTokensByCurrentOrPreviousTokens,
  type CookieRefreshOutcome,
} from './couchdb/refreshTokens';
import {getCouchUserFromEmailOrUserId} from './couchdb/users';
import {
  AUTH_MODE_HEADER,
  COOKIE_AUTH_MODE,
  ExistingPeopleDBDocument,
  RefreshRecordExistingDocument,
} from '@faims3/data-model';
import {parseCookieHeader} from './downloadCookie';

export {AUTH_MODE_HEADER, COOKIE_AUTH_MODE};
export const REFRESH_COOKIE_PREFIX = 'faims_rt_';
export const REFRESH_COOKIE_SECURE_PREFIX = '__Secure-faims_rt_';
export const REFRESH_COOKIE_PATH = '/api/auth';

/**
 * Maximum number of distinct `faims_rt_*` cookies inspected when no username
 * hint is provided. Requests exceeding this cap are rejected without querying
 * CouchDB to prevent unauthenticated DB-query amplification.
 */
export const MAX_UNHINTED_REFRESH_COOKIES = 16;

const REFRESH_COOKIE_NAME = /^(?:__Secure-)?faims_rt_([A-Za-z0-9_-]{16})$/;

/** First 16 chars of base64url(SHA-256(userId)). An identifier, not a secret. */
export const refreshCookieUserKey = (userId: string): string =>
  createHash('sha256').update(userId).digest('base64url').slice(0, 16);

export const refreshCookieName = (userId: string, secure: boolean): string =>
  `${secure ? REFRESH_COOKIE_SECURE_PREFIX : REFRESH_COOKIE_PREFIX}${refreshCookieUserKey(userId)}`;

export const isCookieAuthMode = (req: {
  get?: (name: string) => string | undefined;
}): boolean => req.get?.(AUTH_MODE_HEADER)?.toLowerCase() === COOKIE_AUTH_MODE;

/**
 * Cookie mode requires the custom header (the caller checks that) and a
 * present, allowlisted Origin. Missing Origin is rejected: browsers send it
 * on these requests, and non-browser clients do not use cookie mode.
 */
export const cookieModeOriginAllowed = (req: {
  get?: (name: string) => string | undefined;
}): boolean => {
  const origin = req.get?.('origin');
  if (!origin) {
    return false;
  }
  return isCorsOriginAllowed(origin);
};

const cookieOptions = (secure: boolean, maxAgeMs: number) => {
  const sameSite = config.authRefreshCookieSameSite;
  return {
    httpOnly: true,
    secure: sameSite === 'none' ? true : secure,
    sameSite,
    path: REFRESH_COOKIE_PATH,
    maxAge: Math.max(0, maxAgeMs),
  };
};

export const setRefreshCookie = ({
  res,
  userId,
  token,
  expiryTimestampMs,
  secure,
}: {
  res: Response;
  userId: string;
  token: string;
  expiryTimestampMs: number;
  secure: boolean;
}): void => {
  res.cookie(
    refreshCookieName(userId, secure),
    token,
    cookieOptions(secure, expiryTimestampMs - Date.now())
  );
};

/** Clear both name variants for one user so a leftover Secure cookie cannot refresh. */
export const clearRefreshCookie = ({
  res,
  userId,
  secure,
}: {
  res: Response;
  userId: string;
  secure: boolean;
}): void => {
  const names = [
    refreshCookieName(userId, true),
    refreshCookieName(userId, false),
  ];
  const sameSite = config.authRefreshCookieSameSite;
  for (const name of names) {
    res.clearCookie(name, {
      httpOnly: true,
      secure: name.startsWith('__Secure-') || sameSite === 'none' || secure,
      sameSite,
      path: REFRESH_COOKIE_PATH,
    });
  }
};

export type SelectedRefreshCookie = {
  record: RefreshRecordExistingDocument;
  presentedToken: string;
  /** Pre-resolved user when `usernameHint` was supplied. */
  user?: ExistingPeopleDBDocument;
};

/**
 * Resolve `faims_rt_*` cookies to refresh records and pick the one for
 * `usernameHint`. Several cookies and no matching hint is an error. A single
 * cookie may be used without a hint.
 */
export const selectRefreshCookie = async (
  req: {get?: (name: string) => string | undefined},
  usernameHint?: string
): Promise<
  {ok: true; selected: SelectedRefreshCookie} | {ok: false; message: string}
> => {
  const cookies = parseCookieHeader(req.get?.('cookie'));
  const byKey = new Map<string, {secure?: string; plain?: string}>();
  for (const [name, value] of Object.entries(cookies)) {
    const match = name.match(REFRESH_COOKIE_NAME);
    if (!match || !value) {
      continue;
    }
    const slot = byKey.get(match[1]) ?? {};
    if (name.startsWith('__Secure-')) {
      slot.secure = value;
    } else {
      slot.plain = value;
    }
    byKey.set(match[1], slot);
  }

  if (byKey.size === 0) {
    return {ok: false, message: 'No refresh cookie matched the user.'};
  }

  if (usernameHint) {
    const user = await getCouchUserFromEmailOrUserId(usernameHint);
    if (!user) {
      return {ok: false, message: 'No refresh cookie matched the user.'};
    }
    const slot = byKey.get(refreshCookieUserKey(user._id));
    const presentedToken = slot?.secure ?? slot?.plain;
    if (!presentedToken) {
      return {ok: false, message: 'No refresh cookie matched the user.'};
    }
    const record = await getTokenByCurrentOrPreviousToken(presentedToken);
    if (!record || record.userId !== user._id) {
      return {ok: false, message: 'No refresh cookie matched the user.'};
    }
    return {ok: true, selected: {record, presentedToken, user}};
  }

  if (byKey.size > MAX_UNHINTED_REFRESH_COOKIES) {
    return {
      ok: false,
      message: 'Multiple refresh cookies require a username.',
    };
  }

  const presentedByKey: Array<{key: string; presentedToken: string}> = [];
  for (const [key, slot] of byKey.entries()) {
    const presentedToken = slot.secure ?? slot.plain;
    if (presentedToken) {
      presentedByKey.push({key, presentedToken});
    }
  }

  const recordsByToken = await getTokensByCurrentOrPreviousTokens(
    presentedByKey.map(entry => entry.presentedToken)
  );

  const candidates: SelectedRefreshCookie[] = [];
  for (const {key, presentedToken} of presentedByKey) {
    const record = recordsByToken.get(presentedToken);
    if (record && refreshCookieUserKey(record.userId) === key) {
      candidates.push({record, presentedToken});
    }
  }

  if (candidates.length > 1) {
    return {
      ok: false,
      message: 'Multiple refresh cookies require a username.',
    };
  }
  if (candidates.length !== 1) {
    return {ok: false, message: 'No refresh cookie matched the user.'};
  }
  return {ok: true, selected: candidates[0]};
};

export const applyCookieRefresh = async (
  presentedToken: string,
  initialRecord?: RefreshRecordExistingDocument
): Promise<CookieRefreshOutcome> =>
  consumeRefreshTokenForCookieMode(presentedToken, initialRecord);
