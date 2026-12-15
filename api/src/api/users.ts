// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   This module contains user based API routes at /api/users
 */

import {
  Action,
  addGlobalRole,
  GetCurrentUserResponse,
  GetListAllUsersQuerySchema,
  GetListAllUsersResponse,
  GetListAllUsersResponseSchema,
  isPeopleUserAccountDisabled,
  PostImpersonateUserResponse,
  PostUpdateUserInputSchema,
  removeGlobalRole,
  resolveListLimit,
  resolveListStartKey,
  Role,
  roleDetails,
  RoleScope,
  toPaginatedList,
  userHasGlobalRole,
} from '@faims3/data-model';
import express, {Response} from 'express';
import {z} from 'zod';
import validate from '../middleware/validate';
import {resolveListSearch} from './listSearch';
import {
  generateUserToken,
  upgradeCouchUserToExpressUser,
} from '../auth/keySigning/create';
import {config} from '../buildconfig';
import {revokeUnusedGrantsForUser} from '../couchdb/downloadGrants';
import {getTokenByToken} from '../couchdb/refreshTokens';
import {
  cookieModeOriginAllowed,
  isCookieAuthMode,
  setRefreshCookie,
} from '../authRefreshCookie';
import {isRequestHttps} from '../downloadCookie';
import {
  getCouchUserFromEmailOrUserId,
  getUsersPage,
  removeUser,
  saveCouchUser,
} from '../couchdb/users';
import * as Exceptions from '../exceptions';
import {isAllowedToMiddleware, requireAuthenticationAPI} from '../middleware';
import {nowIso} from '../time';

import patch from '../utils/patchExpressAsync';

// This must occur before express api is used
patch();

export const api: express.Router = express.Router();

// update a users roles
api.post(
  '/:id/admin',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.ADD_OR_REMOVE_GLOBAL_USER_ROLE,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    body: PostUpdateUserInputSchema,
  }),
  async ({body: {role, addrole: addRole}, user, params: {id}}, res) => {
    if (!user) {
      throw new Exceptions.UnauthorizedException(
        'You are not allowed to update user details.'
      );
    }

    // Get the current user from DB
    const foundUser = await getCouchUserFromEmailOrUserId(id);
    if (!foundUser) {
      throw new Exceptions.ItemNotFoundException(
        'Username cannot be found in user database.'
      );
    }

    if (isPeopleUserAccountDisabled(foundUser)) {
      throw new Exceptions.ForbiddenException(
        'This user account is disabled. Re-enable it before changing global roles.'
      );
    }

    // Check that the role is a global role
    if (!(roleDetails[role].scope === RoleScope.GLOBAL)) {
      throw new Exceptions.ValidationException(
        `The provided role ${role} is not a globally scoped role, and therefore cannot be added using this API method.`
      );
    }

    if (id === user.user_id) {
      throw new Exceptions.ForbiddenException(
        'You are not allowed to update your own roles.'
      );
    }

    if (addRole) {
      addGlobalRole({role, user: foundUser});
    } else {
      removeGlobalRole({role, user: foundUser});
    }

    await saveCouchUser(foundUser);
    res.status(200).send();
  }
);

// GET current user
api.get(
  '/current',
  requireAuthenticationAPI,
  async (req, res: Response<GetCurrentUserResponse>) => {
    try {
      if (!req.user) {
        throw new Exceptions.UnauthorizedException('Not authenticated.');
      }

      const {_id: id, name, emails, user_id, profiles} = req.user;

      return res.json({
        id,
        name,
        // email should always be defined but for admin is not
        email: emails[0]?.email ?? user_id,
        isVerified: emails[0]?.verified ?? false,
        hasLocalProfile: !!profiles?.local,
      });
    } catch (e) {
      console.error(e);
      throw e;
    }
  }
);

// GET users — one page in name order. Cursor pagination (`limit`, `startKey`,
// `nextStartKey`); omitting `limit` returns the default page, never the whole
// DB. `includeArchived=true` lists disabled accounts only. `q` searches
// enabled accounts by name and email address and pages in word order.
api.get(
  '/',
  requireAuthenticationAPI,
  isAllowedToMiddleware({action: Action.VIEW_USER_LIST}),
  validate({query: GetListAllUsersQuerySchema}),
  async (req, res: Response<GetListAllUsersResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException('You are not logged in.');
    }

    const includeArchived = req.query.includeArchived === 'true';
    const page = await getUsersPage({
      includeArchived,
      search: resolveListSearch(req.query.q, {
        unavailable: includeArchived
          ? 'q cannot be combined with includeArchived=true.'
          : undefined,
      }),
      limit: resolveListLimit(req.query.limit),
      startKey: resolveListStartKey(req.query.startKey),
    });

    // We explicitly parse here so as to make sure we strip out anything we don't want!
    try {
      return res.json(
        GetListAllUsersResponseSchema.parse(toPaginatedList(page, 'users'))
      );
    } catch (e) {
      throw new Exceptions.InternalSystemError(
        `User data from database could not be parsed into the correct model. Error: ${e}.`
      );
    }
  }
);

api.post(
  '/:id/disable',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.DISABLE_USER_ACCOUNT,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
  }),
  async ({params: {id}, user}, res) => {
    if (!user) {
      throw new Exceptions.UnauthorizedException();
    }

    const target = await getCouchUserFromEmailOrUserId(id);
    if (!target) {
      throw new Exceptions.ItemNotFoundException(
        'Username cannot be found in user database.'
      );
    }

    if (target.user_id === user.user_id) {
      throw new Exceptions.ForbiddenException(
        'You are not allowed to disable your own account.'
      );
    }

    if (userHasGlobalRole({role: Role.GENERAL_ADMIN, user: target})) {
      throw new Exceptions.ForbiddenException(
        'You are not allowed to disable cluster admins.'
      );
    }

    target.disabled = true;
    await saveCouchUser(target);
    // Outstanding unused export grants must not survive account disable
    await revokeUnusedGrantsForUser(target.user_id);
    res.status(200).send();
  }
);

api.post(
  '/:id/enable',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.ENABLE_USER_ACCOUNT,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
  }),
  async ({params: {id}}, res) => {
    const target = await getCouchUserFromEmailOrUserId(id);
    if (!target) {
      throw new Exceptions.ItemNotFoundException(
        'Username cannot be found in user database.'
      );
    }

    target.disabled = false;
    await saveCouchUser(target);
    res.status(200).send();
  }
);

/**
 * Impersonate a user - trade a target user id for credentials authenticating as
 * that user. Restricted to system operations administrators
 * (Action.IMPERSONATE_USER).
 *
 * Legacy (body) clients receive a normal access + refresh token pair for the
 * target user; cookie-mode clients (`X-FAIMS-Auth-Mode: cookie`) receive only
 * `{accessToken}` in the body while the refresh token is set as an HttpOnly
 * cookie. All downstream authorization treats the caller as the target. The
 * access token is tagged with the acting admin's user id for auditing, and the
 * refresh token is given a short lifetime so the impersonation session cannot
 * linger.
 */
api.post(
  '/:id/impersonate',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.IMPERSONATE_USER,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
  }),
  async (req, res: Response<PostImpersonateUserResponse>) => {
    if (isCookieAuthMode(req) && !cookieModeOriginAllowed(req)) {
      throw new Exceptions.InvalidRequestException('Origin is not allowed.');
    }

    const {id} = req.params;
    const user = req.user;
    if (!user) {
      throw new Exceptions.UnauthorizedException();
    }

    const target = await getCouchUserFromEmailOrUserId(id);
    if (!target) {
      throw new Exceptions.ItemNotFoundException(
        'Username cannot be found in user database.'
      );
    }

    if (target.user_id === user.user_id) {
      throw new Exceptions.ForbiddenException(
        'You cannot impersonate yourself.'
      );
    }

    if (isPeopleUserAccountDisabled(target)) {
      throw new Exceptions.ForbiddenException(
        'You cannot impersonate a disabled account.'
      );
    }

    if (userHasGlobalRole({role: Role.GENERAL_ADMIN, user: target})) {
      throw new Exceptions.ForbiddenException(
        'You are not allowed to impersonate cluster admins.'
      );
    }

    // Build a token as the target user, tagged with the acting admin id and
    // given a short-lived refresh token.
    const expressTarget = await upgradeCouchUserToExpressUser({dbUser: target});
    const {token, refreshToken} = await generateUserToken(expressTarget, true, {
      impersonatingUserId: user.user_id,
      refreshExpiryMs: config.impersonationSessionExpiryMinutes * 60 * 1000,
    });

    if (!config.runningUnderTest) {
      console.log(
        `[Impersonation] ${user.user_id} started impersonating ${target.user_id} at ${nowIso()}`
      );
    }

    if (isCookieAuthMode(req)) {
      const record = await getTokenByToken(refreshToken!);
      if (!record) {
        throw new Exceptions.InternalSystemError(
          'Impersonation refresh token was not stored.'
        );
      }
      setRefreshCookie({
        res,
        userId: record.userId,
        token: record.token,
        expiryTimestampMs: record.expiryTimestampMs,
        secure: isRequestHttps(req),
      });
      res.json({accessToken: token});
      return;
    }

    res.json({accessToken: token, refreshToken: refreshToken!});
  }
);

// REMOVE a user
api.delete(
  '/:id',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.DELETE_USER,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
  }),
  async ({params: {id}}, res) => {
    if (!id) throw new Exceptions.ValidationException('User ID not specified');

    const userToRemove = await getCouchUserFromEmailOrUserId(id);

    if (!userToRemove)
      throw new Exceptions.ItemNotFoundException(
        'Username cannot be found in user database.'
      );

    if (userHasGlobalRole({role: Role.GENERAL_ADMIN, user: userToRemove}))
      throw new Exceptions.ForbiddenException(
        'You are not allowed to remove cluster admins.'
      );

    // Outstanding unused export grants must not survive account deletion
    await revokeUnusedGrantsForUser(userToRemove.user_id);

    try {
      await removeUser(userToRemove);
    } catch (e) {
      throw new Exceptions.InternalSystemError('Error removing user');
    }
    res.status(200).send();
  }
);
