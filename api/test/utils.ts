// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   Setup helper functions for the api tests
 */

import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
PouchDB.plugin(require('pouchdb-adapter-memory')); // enable memory adapter for testing
PouchDB.plugin(PouchDBFind);

import {
  addGlobalRole,
  GetListTemplatesResponse,
  GetListTemplatesResponseSchema,
  PostCreateTeamInput,
  PostCreateTeamResponse,
  PostCreateTeamResponseSchema,
  Role,
} from '@faims3/data-model';
import {Express} from 'express';
import request from 'supertest';
import {expect} from 'vitest';
import {addLocalPasswordForUser} from '../src/auth/helpers';
import {
  generateJwtFromUser,
  upgradeCouchUserToExpressUser,
} from '../src/auth/keySigning/create';
import {config, keyService} from '../src/buildconfig';
import {getUsersDB} from '../src/couchdb';
import {
  createUser,
  getCouchUserFromEmailOrUserId,
  getExpressUserFromEmailOrUserId,
  saveCouchUser,
} from '../src/couchdb/users';
import {restoreFromBackup} from '../src/couchdb/backupRestore';
import {
  captureActiveBackupSnapshot,
  cleanDataDBS,
  clearActiveBackupSnapshot,
  getOrComputeAdminDocTemplate,
  isActiveBackupIntact,
  isDbDirtyFromSeeded,
  markDbCleanFromSeeded,
  resetDatabases,
  resetNonBackupGlobalDatabases,
} from './mocks';
import supertest from 'supertest';

export let adminToken = '';
export let localUserToken = '';
export let notebookUserToken = '';

export const adminUserName = 'admin';
export const localUserName = 'bobalooba';
export const localEmail = 'bobalooba@gmail.com';
export const localUserPassword = 'bobalooba';
export const notebookUserName = 'notebook';
export const notebookPassword = 'notebook';

// Cached seeded user documents and signed tokens for the three fixed test
// accounts, populated once via the real creation/PBKDF2/JWT signing paths per
// worker process.
interface CachedSeedBundle {
  adminPassword: string;
  adminDoc: Record<string, any> | null;
  localDoc: Record<string, any>;
  nbDoc: Record<string, any>;
  adminToken: string;
  localUserToken: string;
  notebookUserToken: string;
}

let cachedSeedBundle: CachedSeedBundle | null = null;
let seededUsersInDb = false;

const seedTestUsersAndTokens = async () => {
  const adminPassword = config.localCouchdbAuth?.password ?? '';
  const usersDb = getUsersDB();

  // Fast path: bundle already computed via the real code paths once in this
  // worker. If usersDB was already seeded and untouched, nothing to write;
  // otherwise bulk-insert the three fixed user docs in one PouchDB call.
  if (cachedSeedBundle && cachedSeedBundle.adminPassword === adminPassword) {
    if (!seededUsersInDb || isDbDirtyFromSeeded(usersDb)) {
      const docsToInsert = [
        ...(cachedSeedBundle.adminDoc
          ? [structuredClone(cachedSeedBundle.adminDoc)]
          : []),
        structuredClone(cachedSeedBundle.localDoc),
        structuredClone(cachedSeedBundle.nbDoc),
      ];
      await usersDb.bulkDocs(docsToInsert as any);
      markDbCleanFromSeeded(usersDb);
      seededUsersInDb = true;
    }
    adminToken = cachedSeedBundle.adminToken;
    localUserToken = cachedSeedBundle.localUserToken;
    notebookUserToken = cachedSeedBundle.notebookUserToken;
    return;
  }

  // First call in this worker: run the full real user creation, PBKDF2 hashing,
  // role assignment, and RSA JWT signing paths.
  const adminTemplate = await getOrComputeAdminDocTemplate();
  const [signingKey, possibleAdminUser] = await Promise.all([
    keyService.getSigningKey(),
    getExpressUserFromEmailOrUserId(adminUserName),
  ]);

  expect(
    possibleAdminUser,
    'Admin user was null from the database.'
  ).not.toBeNull();
  const adminUser = possibleAdminUser!;

  const [[possibleLocalUser], [possibleNbUser]] = await Promise.all([
    createUser({
      username: localUserName,
      name: localUserName,
      email: localEmail,
    }),
    createUser({
      username: notebookUserName,
      name: notebookUserName,
    }),
  ]);

  expect(
    possibleLocalUser,
    'Local user was null from create function.'
  ).not.toBeNull();
  const localUser = possibleLocalUser!;

  expect(
    possibleNbUser,
    'Notebook user was null from create user function.'
  ).not.toBeNull();
  const nbUser = possibleNbUser!;

  addGlobalRole({user: nbUser, role: Role.GENERAL_CREATOR});

  await Promise.all([
    (async () => {
      await saveCouchUser(localUser);
      await addLocalPasswordForUser(localUser, localUserPassword);
    })(),
    (async () => {
      await saveCouchUser(nbUser);
      await addLocalPasswordForUser(nbUser, notebookPassword);
    })(),
  ]);

  const [upgraded, upgradedNb, savedLocal, savedNb] = await Promise.all([
    upgradeCouchUserToExpressUser({dbUser: localUser}),
    upgradeCouchUserToExpressUser({dbUser: nbUser}),
    getCouchUserFromEmailOrUserId(localUserName),
    getCouchUserFromEmailOrUserId(notebookUserName),
  ]);

  [adminToken, localUserToken, notebookUserToken] = await Promise.all([
    generateJwtFromUser({user: adminUser, signingKey}),
    generateJwtFromUser({user: upgraded, signingKey}),
    generateJwtFromUser({user: upgradedNb, signingKey}),
  ]);

  if (savedLocal && savedNb) {
    const {_rev: _r1, ...localDoc} = savedLocal as any;
    const {_rev: _r2, ...nbDoc} = savedNb as any;
    cachedSeedBundle = {
      adminPassword,
      adminDoc: adminTemplate ? structuredClone(adminTemplate) : null,
      localDoc: structuredClone(localDoc),
      nbDoc: structuredClone(nbDoc),
      adminToken,
      localUserToken,
      notebookUserToken,
    };
    markDbCleanFromSeeded(usersDb);
    seededUsersInDb = true;
  }
};

/**
 * A startup function which
 * - clears out the databases
 * - re-initialises including setting up the admin user in the users database
 * - removes all data databases
 * - ensures the admin user exists
 * - creates the local user who is authenticated but has no roles
 * - creates a notebook user who has the notebook creator role
 */
export const beforeApiTests = async () => {
  const usersDb = getUsersDB();
  const adminPassword = config.localCouchdbAuth?.password ?? '';
  const canReuseSeededUsers =
    seededUsersInDb &&
    cachedSeedBundle !== null &&
    cachedSeedBundle.adminPassword === adminPassword &&
    !isDbDirtyFromSeeded(usersDb);

  if (canReuseSeededUsers) {
    const intact = await Promise.all([
      resetDatabases({skipUsersDb: true, skipSeedAdmin: true}),
      cleanDataDBS(),
    ]).then(([ok]) => ok);
    if (intact) {
      adminToken = cachedSeedBundle!.adminToken;
      localUserToken = cachedSeedBundle!.localUserToken;
      notebookUserToken = cachedSeedBundle!.notebookUserToken;
      return;
    }
    seededUsersInDb = false;
  } else {
    seededUsersInDb = false;
    await Promise.all([
      resetDatabases({skipSeedAdmin: cachedSeedBundle !== null}),
      cleanDataDBS(),
    ]);
  }
  await seedTestUsersAndTokens();
};

/**
 * Equivalent to calling `beforeApiTests()` followed by
 * `restoreFromBackup({filename})`, except that when the previously restored
 * backup projects/data/migrations DBs are verified bit-for-bit intact (same
 * doc IDs and `_rev`s), only the other global DBs and seeded users are reset.
 * Any mutation to the restored backup triggers a full clean re-restore.
 */
export const beforeApiTestsWithBackup = async (filename: string) => {
  if (await isActiveBackupIntact(filename)) {
    const usersDb = getUsersDB();
    const adminPassword = config.localCouchdbAuth?.password ?? '';
    const canReuseSeededUsers =
      seededUsersInDb &&
      cachedSeedBundle !== null &&
      cachedSeedBundle.adminPassword === adminPassword &&
      !isDbDirtyFromSeeded(usersDb);

    if (canReuseSeededUsers) {
      const resetOk = await resetNonBackupGlobalDatabases({skipUsersDb: true});
      if (resetOk) {
        adminToken = cachedSeedBundle!.adminToken;
        localUserToken = cachedSeedBundle!.localUserToken;
        notebookUserToken = cachedSeedBundle!.notebookUserToken;
        return;
      }
      seededUsersInDb = false;
    } else {
      seededUsersInDb = false;
      const resetOk = await resetNonBackupGlobalDatabases({
        skipSeedAdmin: cachedSeedBundle !== null,
      });
      if (resetOk) {
        await seedTestUsersAndTokens();
        return;
      }
    }
  }
  clearActiveBackupSnapshot();
  await beforeApiTests();
  await restoreFromBackup({filename});
  await captureActiveBackupSnapshot(filename);
};

/**
 * Wraps a test request object with necessary authentication (admin) and JSON
 * content type
 * @param request The test request object to wrap
 * @returns The wrapped request object
 */
export const requestAuthAndType = (
  request: supertest.Test,
  token: string = adminToken
) => {
  return request
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json');
};

/**
 * Creates a new team through API
 * @param app The express API app
 * @param options Custom options for team creation (including optional auth token, defaults to admin)
 * @returns The created team document
 */
export const createSampleTeam = async (
  app: Express,
  options: {
    teamName?: string;
    description?: string;
    token?: string;
  } = {}
): Promise<PostCreateTeamResponse> => {
  const {
    teamName = 'test team',
    description = 'test description',
    token = adminToken,
  } = options;
  const payload: PostCreateTeamInput = {
    name: teamName,
    description,
  };
  const response = await request(app)
    .post('/api/teams')
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(payload);
  expect(response.statusCode).toEqual(200);
  // Parse the response as proper model
  const parsed = PostCreateTeamResponseSchema.safeParse(response.body);
  expect(parsed.success).toBe(true);
  return parsed.data!;
};

/**
 * Lists templates through the Templates API.
 */
export const listTemplates = async (
  app: Express,
  token: string = adminToken,
  query?: {
    includeArchived?: boolean;
    limit?: number;
    startKey?: string;
    teamId?: string;
    visibility?: 'public' | 'private';
  }
): Promise<GetListTemplatesResponse> => {
  const params = new URLSearchParams();
  if (query?.includeArchived === true) params.set('includeArchived', 'true');
  if (query?.includeArchived === false) params.set('includeArchived', 'false');
  if (query?.limit !== undefined) params.set('limit', String(query.limit));
  if (query?.startKey) params.set('startKey', query.startKey);
  if (query?.teamId) params.set('teamId', query.teamId);
  if (query?.visibility) params.set('visibility', query.visibility);
  const qs = params.toString();
  return await requestAuthAndType(
    request(app).get(`/api/templates${qs ? `?${qs}` : ''}`),
    token
  )
    .expect(200)
    .then(res => {
      // Parse the response body against model
      return GetListTemplatesResponseSchema.parse(res.body);
    });
};
