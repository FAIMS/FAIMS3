// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: authkeys.test.ts
 * Description:
 *   Tests for authkeys handling (Mode 1 App Tokens & Mode 2 DB Tokens)
 */

import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
PouchDB.plugin(require('pouchdb-adapter-memory')); // enable memory adapter for testing
PouchDB.plugin(PouchDBFind);

import {
  addGlobalRole,
  APP_TOKEN_AUDIENCE,
  APP_TOKEN_TYPE,
  Role,
} from '@faims3/data-model';
import {decodeJwt, decodeProtectedHeader} from 'jose';
import {beforeEach, describe, expect, it} from 'vitest';
import {generateJwtFromUser} from '../src/auth/keySigning/create';
import {validateToken} from '../src/auth/keySigning/read';
import {keyService} from '../src/buildconfig';
import {createUser, saveCouchUser} from '../src/couchdb/users';
import {resetDatabases} from './mocks';

describe('roundtrip creating and reading token', () => {
  beforeEach(async () => {
    await resetDatabases();
  });

  it('creates a lean Mode 1 App Token and loads live roles on validation', async () => {
    const username = 'bobalooba-the-great';
    const name = 'Bob Bobalooba';
    const roles: Role[] = [Role.GENERAL_ADMIN, Role.GENERAL_USER];
    const signing_key = await keyService.getSigningKey();

    const [dbUser, err] = await createUser({username, name});
    if (!dbUser) {
      throw new Error('Create user failed!. Error: ' + err);
    }

    for (let i = 0; i < roles.length; i++) {
      addGlobalRole({user: dbUser, role: roles[i]});
    }
    await saveCouchUser(dbUser);

    const token = await generateJwtFromUser({
      user: dbUser,
      signingKey: signing_key,
    });

    const header = decodeProtectedHeader(token);
    expect(header.typ).toBe(APP_TOKEN_TYPE);
    const decoded = decodeJwt(token);
    expect(decoded.aud).toBe(APP_TOKEN_AUDIENCE);
    expect(decoded['_couchdb.roles']).toBeUndefined();
    expect(decoded.globalRoles).toBeUndefined();
    expect(decoded.resourceRoles).toBeUndefined();
    expect(decoded.hasLocalProfile).toBeUndefined();

    const valid_user = await validateToken(token);
    expect(valid_user).not.toBeUndefined();
    if (valid_user) {
      expect(valid_user.user_id).toBe(dbUser.user_id);
      expect(valid_user.globalRoles).toEqual(dbUser.globalRoles);
      expect(valid_user.name).toBe(dbUser.name);
    }
  });
});
