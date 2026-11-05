// SPDX-License-Identifier: Apache-2.0
/**
 * Shared logout handler. Mounted at `PUT /auth/logout` (legacy body) and
 * `PUT /api/auth/logout` (cookie mode — the refresh cookie's path).
 */

import {PutLogoutInputSchema} from '@faims3/data-model';
import {Router} from 'express';
import {
  clearRefreshCookie,
  cookieModeOriginAllowed,
  isCookieAuthMode,
  selectRefreshCookie,
} from '../authRefreshCookie';
import {revokeUnusedGrantsForUser} from '../couchdb/downloadGrants';
import {getTokenByToken, invalidateToken} from '../couchdb/refreshTokens';
import {isRequestHttps} from '../downloadCookie';
import {
  InternalSystemError,
  InvalidRequestException,
  UnauthorizedException,
  ValidationException,
} from '../exceptions';
import {requireAuthenticationAPI} from '../middleware';
import validate from '../middleware/validate';

export const registerLogoutRoute = (router: Router, path: string): void => {
  router.put(
    path,
    requireAuthenticationAPI,
    validate({body: PutLogoutInputSchema}),
    async (req, res) => {
      const user = req.user;
      if (!user) {
        throw new UnauthorizedException();
      }

      // Logout invalidates unused export grants so a leftover cookie cannot redeem.
      await revokeUnusedGrantsForUser(user.user_id);

      if (isCookieAuthMode(req)) {
        if (!cookieModeOriginAllowed(req)) {
          throw new InvalidRequestException('Origin is not allowed.');
        }

        const selected = await selectRefreshCookie(req, req.body.username);
        if (!selected.ok) {
          return res.sendStatus(200);
        }

        const {record} = selected.selected;
        // Do not reveal whether another user's cookie was present.
        if (record.userId !== user._id) {
          return res.sendStatus(200);
        }

        try {
          await invalidateToken(record.token);
        } catch (e) {
          console.error('Invalidation of token failed unexpectedly.');
          throw new InternalSystemError(
            'Unexpected failure to invalidate token.'
          );
        }

        clearRefreshCookie({
          res,
          userId: record.userId,
          secure: isRequestHttps(req),
        });
        return res.sendStatus(200);
      }

      const refreshToken = req.body.refreshToken;
      if (!refreshToken) {
        throw new ValidationException('Refresh token is required.');
      }

      const refresh = await getTokenByToken(refreshToken);

      if (!refresh) {
        // It's fine - just let client think logout succeeded- this refresh
        // token is invalid anyway
        return res.sendStatus(200);
      }

      // User's should not be able to disable other people's token - but let's
      // not give info here - just return 200
      if (refresh.userId !== user._id) {
        return res.sendStatus(200);
      }

      try {
        await invalidateToken(refreshToken);
      } catch (e) {
        console.error('Invalidation of token failed unexpectedly.');
        throw new InternalSystemError(
          'Unexpected failure to invalidate token.'
        );
      }

      return res.sendStatus(200);
    }
  );
};
