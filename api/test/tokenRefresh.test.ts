// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: api.test.ts
 * Description:
 *   Tests for the API
 */

import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
PouchDB.plugin(require('pouchdb-adapter-memory')); // enable memory adapter for testing
PouchDB.plugin(PouchDBFind);

import {
  PostExchangeTokenInput,
  PostExchangeTokenResponseSchema,
  PostRefreshTokenInput,
  PostRefreshTokenResponseSchema,
} from '@faims3/data-model';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import request from 'supertest';
import {generateUserToken} from '../src/auth/keySigning/create';
import {
  createNewRefreshToken,
  deleteRefreshToken,
  getAllTokens,
  getTokenByToken,
  getTokenByTokenId,
  getTokensByExchangeTokenHash,
  getTokensByUserId,
  getTokenByPreviousToken,
  invalidateToken,
  MAX_REFRESH_TOKEN_LENGTH,
  REFRESH_ROTATION_GRACE_MS,
  validateRefreshToken,
} from '../src/couchdb/refreshTokens';
import {
  getCouchUserFromEmailOrUserId,
  getExpressUserFromEmailOrUserId,
  saveCouchUser,
} from '../src/couchdb/users';
import {app} from '../src/expressSetup';
import {hashChallengeCode} from '../src/utils';
import {
  MAX_UNHINTED_REFRESH_COOKIES,
  refreshCookieName,
} from '../src/authRefreshCookie';
import {getAuthDB, getUsersDB} from '../src/couchdb';
import {listTemplates} from './template.test';
import {
  adminToken,
  adminUserName,
  beforeApiTests,
  localUserName,
  localUserToken,
  notebookUserName,
  requestAuthAndType,
} from './utils';

describe('token refresh tests', () => {
  beforeEach(beforeApiTests);

  //======= REFRESH TOKENS ===========
  //==================================

  it('generate refresh token', async () => {
    const adminUser = await getExpressUserFromEmailOrUserId(adminUserName);
    expect(adminUser).not.toBeUndefined();

    // true indicates generation of refresh token
    const tokens = await generateUserToken(adminUser!, true);

    // expect a refresh token to be present
    expect(tokens.refreshToken).not.toBeUndefined();
  });

  it('check that refresh token CRUD methods work', async () => {
    // methods to check
    // get tokens by user id
    // get token by token
    // get token by token id
    // get all tokens

    // setup user profiles
    const adminUser = (await getExpressUserFromEmailOrUserId(adminUserName))!;
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const notebookUser =
      (await getExpressUserFromEmailOrUserId(notebookUserName))!;

    // check there are no tokens for all list methods
    let allTokens = await getAllTokens();
    expect(allTokens.length).toBe(0);

    const adminUserTokens = await getTokensByUserId(adminUser.user_id!);
    expect(adminUserTokens.length).toBe(0);

    // generate a token for each user and check that the query methods work as expected

    // generate refresh tokens
    const adminUserRefresh = (await generateUserToken(adminUser, true))
      .refreshToken!;
    const localUserRefresh = (await generateUserToken(localUser, true))
      .refreshToken!;
    const notebookUserRefresh = (await generateUserToken(notebookUser, true))
      .refreshToken!;

    // get admin user's token
    let tokenList = [];
    tokenList = await getTokensByUserId(adminUser.user_id);
    expect(tokenList.length).toBe(1);
    expect(tokenList[0].token).toBe(adminUserRefresh);

    // get local user's token
    tokenList = await getTokensByUserId(localUser.user_id);
    expect(tokenList.length).toBe(1);
    expect(tokenList[0].token).toBe(localUserRefresh);

    // get notebook user's token
    tokenList = await getTokensByUserId(notebookUser.user_id);
    expect(tokenList.length).toBe(1);
    expect(tokenList[0].token).toBe(notebookUserRefresh);

    // try fetching tokens directly by token and then by token doc ID
    let fetchedTokenDoc;

    // admin
    fetchedTokenDoc = (await getTokenByToken(adminUserRefresh))!;
    expect(fetchedTokenDoc).not.toBeUndefined();
    expect(fetchedTokenDoc?.token).toBe(adminUserRefresh);

    fetchedTokenDoc = await getTokenByTokenId(fetchedTokenDoc._id);
    expect(fetchedTokenDoc).not.toBeUndefined();
    expect(fetchedTokenDoc?.token).toBe(adminUserRefresh);

    // local
    fetchedTokenDoc = (await getTokenByToken(localUserRefresh))!;
    expect(fetchedTokenDoc).not.toBeUndefined();
    expect(fetchedTokenDoc?.token).toBe(localUserRefresh);

    fetchedTokenDoc = await getTokenByTokenId(fetchedTokenDoc._id);
    expect(fetchedTokenDoc).not.toBeUndefined();
    expect(fetchedTokenDoc?.token).toBe(localUserRefresh);

    // notebook
    fetchedTokenDoc = (await getTokenByToken(notebookUserRefresh))!;
    expect(fetchedTokenDoc).not.toBeUndefined();
    expect(fetchedTokenDoc?.token).toBe(notebookUserRefresh);

    fetchedTokenDoc = await getTokenByTokenId(fetchedTokenDoc._id);
    expect(fetchedTokenDoc).not.toBeUndefined();
    expect(fetchedTokenDoc?.token).toBe(notebookUserRefresh);

    // now get all tokens

    allTokens = await getAllTokens();
    let rawTokenList = allTokens.map(t => t.token);
    expect(allTokens.length).toBe(3);

    // check each token is present to make sure not duplicated or other issue
    for (const t of [adminUserRefresh, notebookUserRefresh, localUserRefresh]) {
      expect(rawTokenList).toContain(t);
    }

    // delete a token by token and ensure that works
    await deleteRefreshToken('token', localUserRefresh);

    allTokens = await getAllTokens();
    rawTokenList = allTokens.map(t => t.token);
    expect(allTokens.length).toBe(2);
    for (const t of [adminUserRefresh, notebookUserRefresh]) {
      expect(rawTokenList).toContain(t);
    }

    fetchedTokenDoc = (await getTokenByToken(notebookUserRefresh))!;
    await deleteRefreshToken('id', fetchedTokenDoc._id);

    allTokens = await getAllTokens();
    rawTokenList = allTokens.map(t => t.token);
    expect(allTokens.length).toBe(1);
    for (const t of [adminUserRefresh]) {
      expect(rawTokenList).toContain(t);
    }
  });

  it('refresh token validity expiry and enabled', async () => {
    // Get local user profile and setup refresh
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const adminUser = (await getExpressUserFromEmailOrUserId(adminUserName))!;

    let refresh = (await generateUserToken(localUser, true)).refreshToken!;

    // check it's valid currently
    let valid = await validateRefreshToken(refresh);

    // check valid
    expect(valid.valid).toBe(true);
    expect(valid.validationError).toBeUndefined();

    // also check its valid if we use correct user ID
    valid = await validateRefreshToken(refresh, localUser.user_id);

    // check valid
    expect(valid.valid).toBe(true);
    expect(valid.validationError).toBeUndefined();

    // also check its invalid if we use wrong user ID (but still a valid user ID)
    valid = await validateRefreshToken(refresh, adminUser.user_id);

    // check invalid
    expect(valid.valid).toBe(false);
    expect(valid.validationError).not.toBeUndefined();

    // Now invalidate the token
    await invalidateToken(refresh);
    valid = await validateRefreshToken(refresh, adminUser.user_id);
    expect(valid.valid).toBe(false);
    expect(valid.validationError).not.toBeUndefined();

    // Now generate a new token with a very short expiry
    refresh = (
      await createNewRefreshToken({userId: localUser._id!, refreshExpiryMs: 10})
    ).refresh.token;

    // Wait until it expires
    await new Promise(resolve => setTimeout(resolve, 100));

    valid = await validateRefreshToken(refresh);
    expect(valid.valid).toBe(false);
    expect(valid.validationError).not.toBeUndefined();
    expect(valid.validationError).toContain('expired');
  });

  it('use refresh token to generate new token', async () => {
    // Get local user profile and setup refresh
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // This should work now
    await listTemplates(app, localUserToken);

    const refresh = (await generateUserToken(localUser, true)).refreshToken!;

    // now run the refresh method
    const newToken = await requestAuthAndType(
      request(app)
        .post('/api/auth/refresh')
        .send({
          refreshToken: refresh,
        } as PostRefreshTokenInput),
      localUserToken
    )
      .expect(200)
      .then(res => {
        const response = PostRefreshTokenResponseSchema.parse(res.body);
        return response.token;
      });

    // and check this token works - do some authenticated action e.g. list templates
    // this will fail if auth is not okay
    await listTemplates(app, newToken);
  });

  it('user ID must match if requested as a logged in user', async () => {
    // Get local user profile and setup refresh
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const refresh = (await generateUserToken(localUser, true)).refreshToken!;

    // now run the refresh method - this should work
    await requestAuthAndType(
      request(app)
        .post('/api/auth/refresh')
        .send({
          refreshToken: refresh,
        } as PostRefreshTokenInput),
      localUserToken
    ).expect(200);

    // now use the incorrect token
    await requestAuthAndType(
      request(app)
        .post('/api/auth/refresh')
        .send({
          refreshToken: refresh,
        } as PostRefreshTokenInput),
      adminToken
    ).expect(400);
  });

  //======= EXCHANGE TOKEN TESTS ===========
  //========================================

  it('should successfully create a refresh token with exchange token', async () => {
    // Get local user profile
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // Create refresh token with exchange token using the existing function
    const {refresh, exchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });

    // Verify the tokens exist and are strings
    expect(exchangeToken).toBeTypeOf('string');
    expect(refresh.token).toBeTypeOf('string');

    // Verify the refresh token document has the correct exchange token hash and is not used
    expect(refresh.exchangeTokenHash).toBeTypeOf('string');
    expect(refresh.exchangeTokenUsed).toBe(false);

    // Verify we can look up the token by its ID and token
    const tokenByToken = await getTokenByToken(refresh.token);
    expect(tokenByToken).not.toBeUndefined();
    expect(tokenByToken!.token).toBe(refresh.token);

    // Verify we can find the token by the exchange token hash
    // Use the hash verification code function to check hash lookup
    const hash = hashChallengeCode(exchangeToken);
    const tokensByExchangeHash = await getTokensByExchangeTokenHash({
      exchangeTokenHash: hash,
    });
    expect(tokensByExchangeHash.length).toBe(1);
    expect(tokensByExchangeHash[0]).not.toBeUndefined();
    expect(tokensByExchangeHash[0].token).toBe(refresh.token);
  });

  it('should successfully exchange token for refresh and access tokens', async () => {
    // Get local user profile
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // Create refresh token with exchange token
    const {refresh, exchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });

    // Exchange the token for access and refresh tokens
    const response = await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: exchangeToken,
      } satisfies PostExchangeTokenInput)
      .expect(200)
      .then(res => {
        return PostExchangeTokenResponseSchema.parse(res.body);
      });

    // Verify both tokens are returned
    expect(response.accessToken).toBeTypeOf('string');
    expect(response.refreshToken).toBe(refresh.token);

    // Verify the exchange token is now marked as used
    const tokenDoc = await getTokenByToken(refresh.token);
    expect(tokenDoc).not.toBeUndefined();
    expect(tokenDoc!.exchangeTokenUsed).toBe(true);

    // Verify the access token works by using it to access a protected resource
    await listTemplates(app, response.accessToken);
  });

  it('should fail when attempting to use an exchange token more than once', async () => {
    // Get local user profile
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // Create refresh token with exchange token
    const {exchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });

    // First exchange should succeed
    await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: exchangeToken,
      } satisfies PostExchangeTokenInput)
      .expect(200);

    // Second exchange with the same token should fail
    await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken,
      } satisfies PostExchangeTokenInput)
      .expect(400);
  });

  it('should fail when attempting to use an invalid exchange token', async () => {
    await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: 'invalid-exchange-token',
      } satisfies PostExchangeTokenInput)
      .expect(400);
  });

  it('should verify user ID when exchanging token while authenticated', async () => {
    // Get local user profile
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // Create refresh token with exchange token for local user
    const {exchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });

    // Exchange should succeed when not authenticated
    await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: exchangeToken,
      } satisfies PostExchangeTokenInput)
      .expect(200);

    // Create another token for testing with authentication
    const {exchangeToken: secondExchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });

    // Exchange should succeed when authenticated as the same user
    await requestAuthAndType(
      request(app)
        .post('/api/auth/exchange')
        .send({
          exchangeToken: secondExchangeToken,
        } satisfies PostExchangeTokenInput),
      localUserToken
    ).expect(200);

    // Create a third token for testing with wrong authentication
    const {exchangeToken: thirdExchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });

    // Exchange should fail when authenticated as a different user
    await requestAuthAndType(
      request(app)
        .post('/api/auth/exchange')
        .send({
          exchangeToken: thirdExchangeToken,
        } satisfies PostExchangeTokenInput),
      adminToken
    ).expect(400);
  });

  it('should integrate with refresh token workflow', async () => {
    // Get local user profile
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // Create refresh token with exchange token
    const {exchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });

    // Exchange the token for access and refresh tokens
    const exchangeResponse = await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: exchangeToken,
      } satisfies PostExchangeTokenInput)
      .expect(200)
      .then(res => {
        return PostExchangeTokenResponseSchema.parse(res.body);
      });

    // Now use the refresh token to generate a new access token
    const refreshResponse = await request(app)
      .post('/api/auth/refresh')
      .send({
        refreshToken: exchangeResponse.refreshToken,
      } satisfies PostRefreshTokenInput)
      .expect(200)
      .then(res => {
        return PostRefreshTokenResponseSchema.parse(res.body);
      });

    // Verify the new access token works
    expect(refreshResponse.token).toBeTypeOf('string');
    await listTemplates(app, refreshResponse.token);
  });

  it('should fail when the refresh token is invalidated after exchange', async () => {
    // Get local user profile
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // Create refresh token with exchange token
    const {refresh, exchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });

    // Exchange the token for access and refresh tokens
    const exchangeResponse = await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: exchangeToken,
      } as PostExchangeTokenInput)
      .expect(200)
      .then(res => {
        return PostExchangeTokenResponseSchema.parse(res.body);
      });

    // Invalidate the refresh token
    await invalidateToken(refresh.token);

    // Attempt to use the invalidated refresh token
    await request(app)
      .post('/api/auth/refresh')
      .send({
        refreshToken: exchangeResponse.refreshToken,
      } satisfies PostRefreshTokenInput)
      .expect(400);
  });

  it('should create a new refresh token with exchange token with custom expiry', async () => {
    // Get local user profile
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // Create a refresh token with a short expiry
    const {exchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
      refreshExpiryMs: 500,
    });

    // Immediately exchange it (should work)
    await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: exchangeToken,
      } satisfies PostExchangeTokenInput)
      .expect(200);

    // Create another with even shorter expiry for testing expiration
    const {exchangeToken: shortExchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
      refreshExpiryMs: 10,
    });

    // Wait for it to expire
    await new Promise(resolve => setTimeout(resolve, 100));

    // Attempt to use expired exchange token
    await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: shortExchangeToken,
      } satisfies PostExchangeTokenInput)
      .expect(400);

    // Create a refresh token with a short exchange expiry
    const {exchangeToken: shortExchangeToken2} = await createNewRefreshToken({
      userId: localUser.user_id!,
      exchangeExpiryMs: 500,
    });

    // Immediately exchange it (should work)
    await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: shortExchangeToken2,
      } satisfies PostExchangeTokenInput)
      .expect(200);

    // Create another with even shorter exchange expiry for testing expiration
    const {exchangeToken: veryShortExchangeToken} = await createNewRefreshToken(
      {
        userId: localUser.user_id!,
        exchangeExpiryMs: 10,
      }
    );

    // Wait for it to expire
    await new Promise(resolve => setTimeout(resolve, 100));

    // Attempt to use expired exchange token
    await request(app)
      .post('/api/auth/exchange')
      .send({
        exchangeToken: veryShortExchangeToken,
      } satisfies PostExchangeTokenInput)
      .expect(400);
  });

  //======= LOGOUT TESTS ===========
  //================================

  it('should successfully invalidate a refresh token on logout', async () => {
    // Get local user profile and generate a refresh token
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const refreshToken = (await generateUserToken(localUser, true))
      .refreshToken!;

    // Verify the token is valid before logout
    const validBefore = await validateRefreshToken(refreshToken);
    expect(validBefore.valid).toBe(true);

    // Perform logout with the refresh token
    await requestAuthAndType(
      request(app).put('/auth/logout').send({refreshToken}),
      localUserToken
    ).expect(200);

    // Verify the token is no longer valid after logout
    const validAfter = await validateRefreshToken(refreshToken);
    expect(validAfter.valid).toBe(false);

    // Verify refresh token is marked as disabled
    const tokenDoc = await getTokenByToken(refreshToken);
    expect(tokenDoc).not.toBeUndefined();
    expect(tokenDoc!.enabled).toBe(false);
  });

  it('should reject refresh attempts with a logged out token', async () => {
    // Get local user profile and generate a refresh token
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const refreshToken = (await generateUserToken(localUser, true))
      .refreshToken!;

    // First verify we can refresh the token
    await request(app)
      .post('/api/auth/refresh')
      .send({refreshToken} as PostRefreshTokenInput)
      .expect(200);

    // Logout
    await requestAuthAndType(
      request(app).put('/auth/logout').send({refreshToken}),
      localUserToken
    ).expect(200);

    // Try to refresh with the invalidated token
    await request(app)
      .post('/api/auth/refresh')
      .send({refreshToken} as PostRefreshTokenInput)
      .expect(400);
  });

  it("should not allow users to invalidate other users' tokens", async () => {
    // Get admin user profile and generate a refresh token
    const adminUser = (await getExpressUserFromEmailOrUserId(adminUserName))!;
    const adminRefreshToken = (await generateUserToken(adminUser, true))
      .refreshToken!;

    // Verify admin's token is valid
    const validBefore = await validateRefreshToken(adminRefreshToken);
    expect(validBefore.valid).toBe(true);

    // Try to logout admin's token while authenticated as local user
    await requestAuthAndType(
      request(app).put('/auth/logout').send({refreshToken: adminRefreshToken}),
      localUserToken
    ).expect(200); // Should return 200 even though it didn't invalidate

    // Verify admin's token is still valid (wasn't invalidated)
    const validAfter = await validateRefreshToken(adminRefreshToken);
    expect(validAfter.valid).toBe(true);
  });

  it('should handle logout with invalid refresh token gracefully', async () => {
    // Try to logout with a non-existent token
    await requestAuthAndType(
      request(app)
        .put('/auth/logout')
        .send({refreshToken: 'invalid-token-that-does-not-exist'}),
      localUserToken
    ).expect(200); // Should return 200 even though token doesn't exist
  });

  it('should require authentication for logout', async () => {
    // Get local user profile and generate a refresh token
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const refreshToken = (await generateUserToken(localUser, true))
      .refreshToken!;

    // Try to logout without authentication
    await request(app).put('/auth/logout').send({refreshToken}).expect(401); // Should be unauthorized
  });

  it('should allow a user to logout all active tokens', async () => {
    // Get local user profile
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;

    // Generate multiple refresh tokens for the user
    const token1 = (await generateUserToken(localUser, true)).refreshToken!;
    const token2 = (await generateUserToken(localUser, true)).refreshToken!;
    const token3 = (await generateUserToken(localUser, true)).refreshToken!;

    // Verify all tokens exist and are valid
    let tokens = await getTokensByUserId(localUser.user_id!);
    expect(tokens.length).toBe(3);
    expect(tokens.every(t => t.enabled)).toBe(true);

    // Logout each token one by one
    await requestAuthAndType(
      request(app).put('/auth/logout').send({refreshToken: token1}),
      localUserToken
    ).expect(200);

    await requestAuthAndType(
      request(app).put('/auth/logout').send({refreshToken: token2}),
      localUserToken
    ).expect(200);

    await requestAuthAndType(
      request(app).put('/auth/logout').send({refreshToken: token3}),
      localUserToken
    ).expect(200);

    // Verify all tokens are now disabled
    tokens = await getTokensByUserId(localUser.user_id!);
    expect(tokens.length).toBe(3);
    expect(tokens.every(t => !t.enabled)).toBe(true);
  });

  const browserOrigin = 'http://localhost:3001';

  const setCookieHeaders = (res: request.Response): string[] => {
    const raw = res.headers['set-cookie'];
    if (!raw) return [];
    return Array.isArray(raw) ? raw : [raw];
  };

  const cookieValue = (header: string): string => {
    const pair = header.split(';')[0];
    return decodeURIComponent(pair.slice(pair.indexOf('=') + 1));
  };

  const exchangeForCookie = async (secure: boolean) => {
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const {exchangeToken} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });
    let pending = request(app)
      .post('/api/auth/exchange')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .send({exchangeToken});
    if (secure) {
      pending = pending.set('X-Forwarded-Proto', 'https');
    }
    const res = await pending.expect(200);
    return {res, localUser};
  };

  it('cookie-mode exchange sets an HttpOnly refresh cookie and omits the token body', async () => {
    const {res, localUser} = await exchangeForCookie(true);
    expect(res.body).not.toHaveProperty('refreshToken');
    expect(res.body.accessToken).toEqual(expect.any(String));

    const cookies = setCookieHeaders(res);
    const secureName = refreshCookieName(localUser._id!, true);
    const set = cookies.find(header => header.startsWith(`${secureName}=`));
    expect(set).toBeDefined();
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/Secure/);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(set).toMatch(/Path=\/api\/auth/);
    expect(cookies.some(header => header.startsWith('faims_rt_'))).toBe(false);
  });

  it('cookie-mode exchange over HTTP uses the plain cookie name', async () => {
    const {res, localUser} = await exchangeForCookie(false);
    const plainName = refreshCookieName(localUser._id!, false);
    const cookies = setCookieHeaders(res);
    expect(cookies.some(header => header.startsWith(`${plainName}=`))).toBe(
      true
    );
    expect(
      cookies.some(header => header.startsWith('__Secure-faims_rt_'))
    ).toBe(false);
    expect(res.body).not.toHaveProperty('refreshToken');
  });

  it('legacy exchange still returns the refresh token and sets no cookie', async () => {
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const {exchangeToken, refresh} = await createNewRefreshToken({
      userId: localUser.user_id!,
    });
    const res = await request(app)
      .post('/api/auth/exchange')
      .send({exchangeToken})
      .expect(200);
    expect(res.body.refreshToken).toBe(refresh.token);
    expect(
      setCookieHeaders(res).some(header => header.includes('faims_rt_'))
    ).toBe(false);
  });

  it('cookie-mode refresh rotates, honours the grace window, and rejects reuse', async () => {
    const {res, localUser} = await exchangeForCookie(true);
    const secureName = refreshCookieName(localUser._id!, true);
    const original = cookieValue(
      setCookieHeaders(res).find(header => header.startsWith(`${secureName}=`))!
    );

    const rotated = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(200);
    expect(rotated.body.token).toEqual(expect.any(String));
    const rotatedValue = cookieValue(
      setCookieHeaders(rotated).find(header =>
        header.startsWith(`${secureName}=`)
      )!
    );
    expect(rotatedValue).not.toBe(original);
    expect(await getTokenByToken(original)).toBeNull();
    expect((await getTokenByToken(rotatedValue))?.token).toBe(rotatedValue);

    const grace = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(200);
    expect(
      cookieValue(
        setCookieHeaders(grace).find(header =>
          header.startsWith(`${secureName}=`)
        )!
      )
    ).toBe(rotatedValue);
    expect((await getTokenByPreviousToken(original))?.token).toBe(rotatedValue);

    const record = (await getTokenByToken(rotatedValue))!;
    record.previousTokenRotatedAtMs =
      Date.now() - REFRESH_ROTATION_GRACE_MS - 1000;
    await getAuthDB().put(record);

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(400);

    expect((await getTokenByToken(rotatedValue))?.enabled).toBe(false);
  });

  it('rejects cookie-mode refresh with a disallowed or missing Origin', async () => {
    const {res, localUser} = await exchangeForCookie(true);
    const secureName = refreshCookieName(localUser._id!, true);
    const original = cookieValue(
      setCookieHeaders(res).find(header => header.startsWith(`${secureName}=`))!
    );

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(400);

    await request(app)
      .post('/api/auth/refresh')
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(400);

    expect((await getTokenByToken(original))?.enabled).toBe(true);
  });

  it('legacy body refresh does not rotate', async () => {
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const refresh = (await generateUserToken(localUser, true)).refreshToken!;
    await request(app)
      .post('/api/auth/refresh')
      .send({refreshToken: refresh})
      .expect(200);
    expect((await getTokenByToken(refresh))?.token).toBe(refresh);
  });

  it('selects a refresh cookie by username and rejects an unknown hint', async () => {
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const adminUser = (await getExpressUserFromEmailOrUserId(adminUserName))!;
    const localRefresh = (await generateUserToken(localUser, true))
      .refreshToken!;
    const adminRefresh = (await generateUserToken(adminUser, true))
      .refreshToken!;
    const localName = refreshCookieName(localUser._id!, true);
    const adminName = refreshCookieName(adminUser._id!, true);

    const refreshed = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set(
        'Cookie',
        `${localName}=${localRefresh}; ${adminName}=${adminRefresh}`
      )
      .send({username: localUserName})
      .expect(200);
    expect(refreshed.body.token).toEqual(expect.any(String));
    expect(await getTokenByToken(localRefresh)).toBeNull();
    expect((await getTokenByToken(adminRefresh))?.token).toBe(adminRefresh);

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${adminName}=${adminRefresh}`)
      .send({username: localUserName})
      .expect(400);
  });

  it('handles username-less cookie-mode refresh for single and ambiguous multi-cookie requests', async () => {
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const adminUser = (await getExpressUserFromEmailOrUserId(adminUserName))!;
    const localRefresh = (await generateUserToken(localUser, true))
      .refreshToken!;
    const adminRefresh = (await generateUserToken(adminUser, true))
      .refreshToken!;
    const localName = refreshCookieName(localUser._id!, true);
    const adminName = refreshCookieName(adminUser._id!, true);

    // Ambiguous: two valid refresh cookies with no username hint -> 400, neither rotates.
    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set(
        'Cookie',
        `${localName}=${localRefresh}; ${adminName}=${adminRefresh}`
      )
      .send({})
      .expect(400);
    expect((await getTokenByToken(localRefresh))?.token).toBe(localRefresh);
    expect((await getTokenByToken(adminRefresh))?.token).toBe(adminRefresh);

    // Unambiguous: single refresh cookie with no username hint -> 200 and rotates.
    const refreshed = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${localName}=${localRefresh}`)
      .send({})
      .expect(200);
    expect(refreshed.body.token).toEqual(expect.any(String));
    expect(await getTokenByToken(localRefresh)).toBeNull();
    expect(
      setCookieHeaders(refreshed).some(header =>
        header.startsWith(`${localName}=`)
      )
    ).toBe(true);
  });

  it('cookie-mode logout invalidates the record and clears both cookie names', async () => {
    const {res, localUser} = await exchangeForCookie(true);
    const secureName = refreshCookieName(localUser._id!, true);
    const plainName = refreshCookieName(localUser._id!, false);
    const original = cookieValue(
      setCookieHeaders(res).find(header => header.startsWith(`${secureName}=`))!
    );
    const accessToken = res.body.accessToken as string;

    const loggedOut = await request(app)
      .put('/api/auth/logout')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(200);

    const cleared = setCookieHeaders(loggedOut);
    expect(cleared.some(header => header.startsWith(`${secureName}=`))).toBe(
      true
    );
    expect(cleared.some(header => header.startsWith(`${plainName}=`))).toBe(
      true
    );
    expect((await getTokenByToken(original))?.enabled).toBe(false);

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(400);
  });

  it('cookie-mode logout succeeds with an expired or missing Bearer token', async () => {
    const {res, localUser} = await exchangeForCookie(true);
    const secureName = refreshCookieName(localUser._id!, true);
    const original = cookieValue(
      setCookieHeaders(res).find(header => header.startsWith(`${secureName}=`))!
    );

    const loggedOut = await request(app)
      .put('/api/auth/logout')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Authorization', 'Bearer expired.or.invalid.token')
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(200);

    expect(
      setCookieHeaders(loggedOut).some(header =>
        header.startsWith(`${secureName}=`)
      )
    ).toBe(true);
    expect((await getTokenByToken(original))?.enabled).toBe(false);
  });

  it('cookie-mode logout with another user Bearer does not invalidate their cookie', async () => {
    const {res, localUser} = await exchangeForCookie(true);
    const secureName = refreshCookieName(localUser._id!, true);
    const original = cookieValue(
      setCookieHeaders(res).find(header => header.startsWith(`${secureName}=`))!
    );

    await request(app)
      .put('/api/auth/logout')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(200);

    expect((await getTokenByToken(original))?.enabled).toBe(true);
  });

  it('cookie-mode refresh rejects a disabled user without rotating and clears cookie', async () => {
    const {res, localUser} = await exchangeForCookie(true);
    const secureName = refreshCookieName(localUser._id!, true);
    const original = cookieValue(
      setCookieHeaders(res).find(header => header.startsWith(`${secureName}=`))!
    );

    const dbUser = (await getCouchUserFromEmailOrUserId(localUserName))!;
    dbUser.disabled = true;
    await saveCouchUser(dbUser);

    const rejected = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', browserOrigin)
      .set('X-FAIMS-Auth-Mode', 'cookie')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `${secureName}=${original}`)
      .send({username: localUserName})
      .expect(400);

    expect(
      setCookieHeaders(rejected).some(header =>
        header.startsWith(`${secureName}=`)
      )
    ).toBe(true);
    expect((await getTokenByToken(original))?.token).toBe(original);
  });

  const makeCraftedCookies = (count: number, token = 'x'): string =>
    Array.from(
      {length: count},
      (_, i) => `faims_rt_${String(i).padStart(16, '0')}=${token}`
    ).join('; ');

  it('bounds DB queries on cookie-mode refresh and logout against crafted cookie floods', async () => {
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const localRefresh = (await generateUserToken(localUser, true))
      .refreshToken!;
    const localName = refreshCookieName(localUser._id!, true);

    const authDB = getAuthDB();
    const usersDB = getUsersDB();
    const authQuerySpy = vi.spyOn(authDB, 'query');
    const usersQuerySpy = vi.spyOn(usersDB, 'query');

    try {
      // 1. Cookie-less unauthenticated spam -> 0 DB queries
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .send({username: localUserName})
        .expect(400);
      expect(authQuerySpy).toHaveBeenCalledTimes(0);
      expect(usersQuerySpy).toHaveBeenCalledTimes(0);

      // 2. Unhinted N-cookie flood exceeding cap -> 0 DB queries (both refresh & logout)
      const flood = makeCraftedCookies(200);
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      const unhintedFloodRes = await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('Cookie', flood)
        .send({})
        .expect(400);
      expect(unhintedFloodRes.body.error.message).toContain(
        'Multiple refresh cookies require a username.'
      );
      expect(authQuerySpy).toHaveBeenCalledTimes(0);
      expect(usersQuerySpy).toHaveBeenCalledTimes(0);

      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .put('/api/auth/logout')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('Cookie', flood)
        .send({})
        .expect(200);
      expect(authQuerySpy).toHaveBeenCalledTimes(0);
      expect(usersQuerySpy).toHaveBeenCalledTimes(0);

      // 3. Unhinted cookies at the cap -> single multi-key authDB query, 0 usersDB queries
      const atCap = makeCraftedCookies(MAX_UNHINTED_REFRESH_COOKIES);
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('Cookie', atCap)
        .send({})
        .expect(400);
      expect(authQuerySpy).toHaveBeenCalledTimes(1);
      expect(usersQuerySpy).toHaveBeenCalledTimes(0);

      // 4. Hinted N-cookie flood for unknown user -> 0 authDB queries
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('Cookie', flood)
        .send({username: 'no-such-user'})
        .expect(400);
      expect(authQuerySpy).toHaveBeenCalledTimes(0);

      // 5. Hinted N-cookie flood for real user whose cookie is absent -> 0 authDB queries
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('Cookie', flood)
        .send({username: localUserName})
        .expect(400);
      expect(authQuerySpy).toHaveBeenCalledTimes(0);

      // 6. Oversized cookie values (> MAX_REFRESH_TOKEN_LENGTH) -> 0 authDB queries
      const oversized = 'a'.repeat(MAX_REFRESH_TOKEN_LENGTH + 1);
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('Cookie', `${localName}=${oversized}`)
        .send({username: localUserName})
        .expect(400);
      expect(authQuerySpy).toHaveBeenCalledTimes(0);

      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('Cookie', `${localName}=${oversized}`)
        .send({})
        .expect(400);
      expect(authQuerySpy).toHaveBeenCalledTimes(0);

      // 7. Hinted refresh with valid cookie buried among 200 decoys -> exactly 1 authDB query
      //    and single user lookup (no duplicate usersDB query in route handler)
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      const hintedRes = await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('X-Forwarded-Proto', 'https')
        .set('Cookie', `${flood}; ${localName}=${localRefresh}`)
        .send({username: localUserName})
        .expect(200);
      expect(hintedRes.body.token).toEqual(expect.any(String));
      expect(authQuerySpy).toHaveBeenCalledTimes(1);
      // getCouchUserFromEmailOrUserId checks byEmail then byUserId (<= 2), never twice.
      expect(usersQuerySpy.mock.calls.length).toBeLessThanOrEqual(2);

      // 8. Grace-window refresh with rotated-out cookie -> still exactly 1 authDB query
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('X-Forwarded-Proto', 'https')
        .set('Cookie', `${localName}=${localRefresh}`)
        .send({username: localUserName})
        .expect(200);
      expect(authQuerySpy).toHaveBeenCalledTimes(1);

      // 9. Legacy body refresh with oversized token (> MAX_REFRESH_TOKEN_LENGTH) -> 0 authDB queries
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .send({refreshToken: oversized})
        .expect(400);
      expect(authQuerySpy).toHaveBeenCalledTimes(0);

      // 10. Authenticated cookie-mode logout with omitted username + 200 decoys -> O(1) via Bearer _id
      const {res: logoutExchange} = await exchangeForCookie(true);
      const logoutToken = cookieValue(
        setCookieHeaders(logoutExchange).find(header =>
          header.startsWith(`${localName}=`)
        )!
      );
      authQuerySpy.mockClear();
      usersQuerySpy.mockClear();
      await request(app)
        .put('/api/auth/logout')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('X-Forwarded-Proto', 'https')
        .set('Authorization', `Bearer ${logoutExchange.body.accessToken}`)
        .set('Cookie', `${flood}; ${localName}=${logoutToken}`)
        .send({})
        .expect(200);
      // 1 query in selectRefreshCookie + 1 in revokeUnusedGrantsForUser + 1 in invalidateToken (O(1), independent of 200 decoys)
      expect(authQuerySpy.mock.calls.length).toBeLessThanOrEqual(3);
      expect((await getTokenByToken(logoutToken))?.enabled).toBe(false);
    } finally {
      authQuerySpy.mockRestore();
      usersQuerySpy.mockRestore();
    }
  });

  it('refreshes K multi-account cookies in O(K) queries and tolerates orphaned/duplicate cookies unhinted', async () => {
    const localUser = (await getExpressUserFromEmailOrUserId(localUserName))!;
    const adminUser = (await getExpressUserFromEmailOrUserId(adminUserName))!;
    const notebookUser =
      (await getExpressUserFromEmailOrUserId(notebookUserName))!;

    const accounts = [
      {
        username: localUserName,
        name: refreshCookieName(localUser._id!, true),
        token: (await generateUserToken(localUser, true)).refreshToken!,
      },
      {
        username: adminUserName,
        name: refreshCookieName(adminUser._id!, true),
        token: (await generateUserToken(adminUser, true)).refreshToken!,
      },
      {
        username: notebookUserName,
        name: refreshCookieName(notebookUser._id!, true),
        token: (await generateUserToken(notebookUser, true)).refreshToken!,
      },
    ];
    const allCookiesHeader = accounts
      .map(account => `${account.name}=${account.token}`)
      .join('; ');

    const authDB = getAuthDB();
    const authQuerySpy = vi.spyOn(authDB, 'query');

    try {
      // Refreshing all K accounts triggers exactly K authDB view queries total (1 each).
      authQuerySpy.mockClear();
      for (const account of accounts) {
        const res = await request(app)
          .post('/api/auth/refresh')
          .set('Origin', browserOrigin)
          .set('X-FAIMS-Auth-Mode', 'cookie')
          .set('X-Forwarded-Proto', 'https')
          .set('Cookie', allCookiesHeader)
          .send({username: account.username})
          .expect(200);
        expect(res.body.token).toEqual(expect.any(String));
      }
      expect(authQuerySpy).toHaveBeenCalledTimes(accounts.length);

      // Unhinted refresh with 1 valid cookie + orphaned cookies + forged duplicate key
      // resolves in 1 multi-key query and ignores non-matching keys.
      const freshLocal = (await generateUserToken(localUser, true))
        .refreshToken!;
      const localName = refreshCookieName(localUser._id!, true);
      const forgedKeyName = 'faims_rt_ffffffffffffffff';
      const orphanedCookies = makeCraftedCookies(3, 'orphaned-token');

      authQuerySpy.mockClear();
      const unhintedRes = await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('X-Forwarded-Proto', 'https')
        .set(
          'Cookie',
          `${orphanedCookies}; ${localName}=${freshLocal}; ${forgedKeyName}=${freshLocal}`
        )
        .send({})
        .expect(200);
      expect(unhintedRes.body.token).toEqual(expect.any(String));
      expect(authQuerySpy).toHaveBeenCalledTimes(1);

      // Hinted refresh also works when usernameHint is the user's email.
      const freshLocal2 = (await generateUserToken(localUser, true))
        .refreshToken!;
      const dbLocal = (await getCouchUserFromEmailOrUserId(localUserName))!;
      const localEmail = dbLocal.emails[0]?.email;
      expect(localEmail).toBeTruthy();

      authQuerySpy.mockClear();
      await request(app)
        .post('/api/auth/refresh')
        .set('Origin', browserOrigin)
        .set('X-FAIMS-Auth-Mode', 'cookie')
        .set('X-Forwarded-Proto', 'https')
        .set('Cookie', `${localName}=${freshLocal2}`)
        .send({username: localEmail})
        .expect(200);
      expect(authQuerySpy).toHaveBeenCalledTimes(1);
    } finally {
      authQuerySpy.mockRestore();
    }
  });
});
