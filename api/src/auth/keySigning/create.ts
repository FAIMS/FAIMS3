// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: src/auth/keySigning/create.ts
 * Description:
 *   Signs Mode 1 (Application) and Mode 2 (Per-DB Scoped) JWTs.
 */

import {
  APP_TOKEN_AUDIENCE,
  APP_TOKEN_TYPE,
  couchDbRolesForProject,
  DB_TOKEN_AUDIENCE,
  effectiveRolesForProject,
  PeopleDBDocument,
  Role,
} from '@faims3/data-model';
import {SignJWT} from 'jose';
import {config, keyService} from '../../buildconfig';
import {createNewRefreshToken} from '../../couchdb/refreshTokens';
import type {SigningKey} from '../../services/keyService';

/**
 * Signs a Mode 1 Application JWT (`typ: 'faims-app+jwt'`, `aud: 'faims:api'`).
 *
 * Identity-only: carries NO `_couchdb.roles`, `resourceRoles`, or `globalRoles`,
 * keeping token size constant (~350-450 bytes) regardless of survey count.
 * Conductor API resolves current permissions lazily from CouchDB per request.
 */
export async function generateAppJwtFromUser({
  user,
  signingKey,
  impersonatingUserId,
  expiresAtSeconds,
}: {
  user: PeopleDBDocument;
  signingKey: SigningKey;
  // When present, this token is an impersonation token issued by the given
  // admin user id. Recorded in the payload for auditing.
  impersonatingUserId?: string;
  // Absolute JWT `exp` (unix seconds). When set, the new token expires at
  // this instant instead of `now + accessTokenExpiryMinutes`. Callers that
  // reissue an access token must pass the verified source token's `exp` so
  // redemption cannot extend the session.
  expiresAtSeconds?: number;
}): Promise<string> {
  const payload: Record<string, unknown> = {
    server: config.conductorPublicUrl,
    ...(impersonatingUserId ? {impersonatingUserId} : {}),
  };

  const jwtBuilder = new SignJWT(payload)
    .setProtectedHeader({
      alg: signingKey.alg,
      kid: signingKey.kid,
      typ: APP_TOKEN_TYPE,
    })
    .setSubject(user.user_id)
    .setAudience(APP_TOKEN_AUDIENCE)
    .setIssuedAt()
    .setIssuer(signingKey.instanceName);

  if (expiresAtSeconds !== undefined) {
    if (!Number.isFinite(expiresAtSeconds)) {
      throw new Error('Access token expiry must be a finite unix timestamp');
    }
    jwtBuilder.setExpirationTime(expiresAtSeconds);
  } else {
    jwtBuilder.setExpirationTime(
      config.accessTokenExpiryMinutes.toString() + 'm'
    );
  }

  return await jwtBuilder.sign(signingKey.privateKey);
}

/** Alias kept for existing internal callers and tests. Always mints a Mode 1 App JWT. */
export const generateJwtFromUser = generateAppJwtFromUser;

/**
 * Signs a Mode 2 Per-DB Scoped JWT (`aud: 'faims:couchdb'`) for a single
 * survey's CouchDB data database.
 *
 * Uses `typ: 'JWT'` for CouchDB 3 `jwtf` compatibility while enforcing strict
 * audience separation (`aud: 'faims:couchdb'`, rejected by Conductor API).
 * `_couchdb.roles` is always scoped to `projectId` (`GENERAL_ADMIN` is
 * downgraded to `<projectId>||PROJECT_ADMIN`).
 */
export async function generateDbJwtForProject({
  user,
  projectId,
  ownedByTeamId,
  signingKey,
  impersonatingUserId,
  expiryMinutes,
}: {
  user: PeopleDBDocument;
  projectId: string;
  ownedByTeamId?: string;
  signingKey: SigningKey;
  impersonatingUserId?: string;
  expiryMinutes?: number;
}): Promise<{token: string; exp: number; effectiveRoles: Role[]}> {
  const effectiveRoles = effectiveRolesForProject({
    user,
    projectId,
    ownedByTeamId,
  });
  const couchRoles = couchDbRolesForProject({
    user,
    projectId,
    ownedByTeamId,
  });

  const ttlMinutes = expiryMinutes ?? config.dbTokenExpiryMinutes;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const exp = nowSeconds + Math.max(1, Math.round(ttlMinutes * 60));

  const payload: Record<string, unknown> = {
    '_couchdb.roles': couchRoles,
    ...(impersonatingUserId ? {impersonatingUserId} : {}),
  };

  const token = await new SignJWT(payload)
    .setProtectedHeader({
      alg: signingKey.alg,
      kid: signingKey.kid,
      typ: 'JWT',
    })
    .setSubject(user.user_id)
    .setAudience(DB_TOKEN_AUDIENCE)
    .setIssuedAt(nowSeconds)
    .setIssuer(signingKey.instanceName)
    .setExpirationTime(exp)
    .sign(signingKey.privateKey);

  return {token, exp, effectiveRoles};
}

/**
 * Generates a Mode 1 Application JWT for a user, and optionally a reusable
 * refresh token.
 */
export async function generateUserToken(
  user: PeopleDBDocument,
  refresh = false,
  options: {
    // When present, tags the access token as an impersonation token issued by
    // the given admin user id (for auditing).
    impersonatingUserId?: string;
    // When provided (and refresh === true), controls the lifetime of the
    // generated refresh token. Used to keep impersonation sessions short.
    refreshExpiryMs?: number;
    // Absolute JWT `exp` (unix seconds) copied from a verified source token.
    expiresAtSeconds?: number;
  } = {}
) {
  const {impersonatingUserId, refreshExpiryMs, expiresAtSeconds} = options;
  const signingKey = await keyService.getSigningKey();

  if (signingKey === null || signingKey === undefined) {
    throw new Error('No signing key is available, check configuration');
  }

  const token = await generateAppJwtFromUser({
    user,
    signingKey,
    impersonatingUserId,
    expiresAtSeconds,
  });

  return {
    token,
    refreshToken: refresh
      ? (
          await createNewRefreshToken({
            userId: user._id!,
            ...(refreshExpiryMs !== undefined ? {refreshExpiryMs} : {}),
            ...(impersonatingUserId ? {impersonatingUserId} : {}),
          })
        ).refresh.token
      : undefined,
    pubkey: signingKey.publicKeyString,
    pubalg: signingKey.alg,
  };
}
