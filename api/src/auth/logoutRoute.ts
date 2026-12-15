// SPDX-License-Identifier: Apache-2.0
/**
 * Shared logout handler. Mounted at `PUT /auth/logout` (legacy body) and
 * `PUT /api/auth/logout` (cookie mode — the refresh cookie's path).
 */

import {
  PutLogoutInputSchema,
  type RefreshRecordExistingDocument,
} from '@faims3/data-model';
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
import {optionalAuthenticationJWT} from '../middleware';
import validate from '../middleware/validate';

export const registerLogoutRoute = (router: Router, path: string): void => {
  router.put(
    path,
    optionalAuthenticationJWT,
    validate({body: PutLogoutInputSchema}),
    async (req, res) => {
      const user = req.user;
      const cookieMode = isCookieAuthMode(req);
      let record: RefreshRecordExistingDocument | null = null;

      if (cookieMode) {
        if (!cookieModeOriginAllowed(req)) {
          throw new InvalidRequestException('Origin is not allowed.');
        }

        // Cookie mode accepts expired or missing Bearer tokens because the
        // HttpOnly refresh cookie (plus Origin + custom header) is the
        // credential. When a valid Bearer is present, never touch another
        // user's cookie.
        const selected = await selectRefreshCookie(
          req,
          req.body.username ?? user?._id
        );
        if (!selected.ok) {
          if (user) {
            await revokeUnusedGrantsForUser(user.user_id);
          }
          return res.sendStatus(200);
        }

        record = selected.selected.record;
      } else {
        if (!user) {
          throw new UnauthorizedException();
        }

        // Logout invalidates unused export grants so a leftover cookie cannot redeem.
        await revokeUnusedGrantsForUser(user.user_id);

        const refreshToken = req.body.refreshToken;
        if (!refreshToken) {
          throw new ValidationException('Refresh token is required.');
        }

        record = await getTokenByToken(refreshToken);
        if (!record) {
          // It's fine - just let client think logout succeeded - this refresh
          // token is invalid anyway.
          return res.sendStatus(200);
        }
      }

      // Users should not be able to disable other people's tokens, and we
      // avoid revealing whether another user's token/cookie was present.
      if (user && record.userId !== user._id) {
        if (cookieMode) {
          await revokeUnusedGrantsForUser(user.user_id);
        }
        return res.sendStatus(200);
      }

      if (cookieMode) {
        // Logout invalidates unused export grants so a leftover cookie cannot redeem.
        await revokeUnusedGrantsForUser(user?.user_id ?? record.userId);
      }

      try {
        await invalidateToken(record.token);
      } catch (e) {
        console.error('Invalidation of token failed unexpectedly.');
        throw new InternalSystemError(
          'Unexpected failure to invalidate token.'
        );
      }

      if (cookieMode) {
        clearRefreshCookie({
          res,
          userId: record.userId,
          secure: isRequestHttps(req),
        });
      }

      return res.sendStatus(200);
    }
  );
};
