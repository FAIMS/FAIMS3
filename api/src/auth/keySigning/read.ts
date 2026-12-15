// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: src/auth/keySigning/read.ts
 * Description:
 *   Validates Mode 1 Application JWTs and returns the live PeopleDBDocument.
 */

import {
  APP_TOKEN_AUDIENCE,
  APP_TOKEN_TYPE,
  isPeopleUserAccountDisabled,
} from '@faims3/data-model';
import {jwtVerify, errors as joseErrors} from 'jose';
import {config, keyService} from '../../buildconfig';
import {getCouchUserFromEmailOrUserId} from '../../couchdb/users';

/**
 * Validates a Mode 1 Application bearer token and loads the user's live
 * permissions from the `people` database.
 *
 * Strictly enforces `typ: 'faims-app+jwt'` and `aud: 'faims:api'` so Mode 2
 * per-DB tokens (`aud: 'faims:couchdb'`) are always rejected by the API.
 */
export const validateToken = async (
  token: string
): Promise<Express.User | undefined> => {
  const signingKey = await keyService.getSigningKey();
  try {
    const {payload, protectedHeader} = await jwtVerify(
      token,
      signingKey.publicKey,
      {
        algorithms: [signingKey.alg],
        issuer: signingKey.instanceName,
        audience: APP_TOKEN_AUDIENCE,
        typ: APP_TOKEN_TYPE,
      }
    );

    if (protectedHeader.typ !== APP_TOKEN_TYPE) {
      throw Error('Invalid token type.');
    }

    if (payload.server !== config.conductorPublicUrl) {
      throw Error('Invalid server claim.');
    }

    if (!payload.sub) {
      throw Error('No sub claim!');
    }

    const user = await getCouchUserFromEmailOrUserId(payload.sub);
    if (!user) {
      throw Error('User not present in database.');
    }

    if (isPeopleUserAccountDisabled(user)) {
      throw Error('User account is disabled.');
    }

    // If this is an impersonation token, surface the acting admin's user id so
    // it can be used for auditing/logging of downstream actions.
    const impersonatingUserId =
      typeof payload.impersonatingUserId === 'string'
        ? payload.impersonatingUserId
        : undefined;

    return {...user, impersonatingUserId};
  } catch (error) {
    // expired token is ok, we just return undefined
    if (
      error instanceof joseErrors.JWTExpired &&
      error.code === 'ERR_JWT_EXPIRED'
    ) {
      return undefined;
    }
    console.error('Error validating token:', error);
    return undefined;
  }
};
