// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: src/middleware.ts
 * Description:
 *   Authentication and lazy O(1) authorization middlewares for Conductor API.
 */

import {
  Action,
  actionDetails,
  Resource,
  userCanDoAction,
} from '@faims3/data-model';
import Express from 'express';
import {decodeJwt} from 'jose';
import {validateToken} from './auth/keySigning/read';
import {getProjectOwnedByTeamId} from './couchdb/notebooks';
import {getTemplateOwnedByTeamId} from './couchdb/templates';
import * as Exceptions from './exceptions';
import {logImpersonatedRequest} from './logging';

/**
 * Synchronous lazy O(1) authorization check against a user's stored roles.
 *
 * For project or template actions where team-proxy access may apply, pass
 * `ownedByTeamId` from the loaded document (or use {@link userCanDoAsync}
 * when the owning team has not yet been loaded).
 */
export const userCanDo = ({
  user,
  action,
  resourceId,
  ownedByTeamId,
}: {
  user: globalThis.Express.User;
  action: Action;
  resourceId?: string;
  ownedByTeamId?: string;
}): boolean => {
  return userCanDoAction({
    user,
    action,
    resourceId,
    ownedByTeamId,
  });
};

/**
 * Lazy O(1) authorization check that resolves `ownedByTeamId` on demand ONLY
 * when direct/global roles do not already grant `action` and the user holds at
 * least one team role.
 */
export const userCanDoAsync = async ({
  user,
  action,
  resourceId,
  ownedByTeamId,
}: {
  user: globalThis.Express.User;
  action: Action;
  resourceId?: string;
  ownedByTeamId?: string;
}): Promise<boolean> => {
  if (userCanDoAction({user, action, resourceId, ownedByTeamId})) {
    return true;
  }

  if (
    ownedByTeamId !== undefined ||
    resourceId === undefined ||
    user.teamRoles.length === 0
  ) {
    return false;
  }

  const actionInfo = actionDetails[action];
  if (!actionInfo.resourceSpecific) {
    return false;
  }

  let resolvedTeamId: string | undefined;
  if (actionInfo.resource === Resource.PROJECT) {
    resolvedTeamId = await getProjectOwnedByTeamId(resourceId);
  } else if (actionInfo.resource === Resource.TEMPLATE) {
    resolvedTeamId = await getTemplateOwnedByTeamId(resourceId);
  } else {
    return false;
  }

  if (!resolvedTeamId) {
    return false;
  }

  return userCanDoAction({
    user,
    action,
    resourceId,
    ownedByTeamId: resolvedTeamId,
  });
};

/**
 * Extracts the Bearer token from the Authorization header of an Express
 * request.
 */
export function extractBearerToken(req: Express.Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }
  return undefined;
}

/**
 * `exp` (unix seconds) of a bearer token. Only call this after
 * {@link validateToken} has accepted the same string: `decodeJwt` does not
 * check the signature.
 */
function verifiedAccessTokenExpiresAt(token: string): number | undefined {
  const exp = decodeJwt(token).exp;
  return typeof exp === 'number' && Number.isFinite(exp) ? exp : undefined;
}

export async function requireAuthenticationAPI(
  req: Express.Request,
  res: Express.Response,
  next: Express.NextFunction
) {
  const token = extractBearerToken(req);

  if (!token) {
    res.status(401).json({error: 'authentication required'});
    return;
  }

  const user = await validateToken(token);

  if (!user) {
    res.status(401).json({error: 'authentication required'});
    return;
  }

  req.user = user;
  req.accessTokenExpiresAt = verifiedAccessTokenExpiresAt(token);
  logImpersonatedRequest(req);
  next();
}

/**
 * Logs when an authenticated request uses an impersonation token. Intended to
 * run after {@link requireAuthenticationAPI} or {@link optionalAuthenticationJWT}.
 */
export function logImpersonatedRequestMiddleware(
  req: Express.Request,
  res: Express.Response,
  next: Express.NextFunction
) {
  logImpersonatedRequest(req);
  next();
}

/**
 * Middleware checking if the authenticated user can perform an action,
 * resolving project/template team ownership lazily when needed.
 *
 * By default a denied caller gets 401. Pass `forbiddenOnDeny: true` for
 * authenticated-but-unauthorized 403.
 */
export const isAllowedToMiddleware = ({
  action,
  getAction,
  getResourceId,
  forbiddenOnDeny = false,
}: {
  action?: Action;
  getAction?: (req: Express.Request) => Action;
  getResourceId?: (req: Express.Request) => string | undefined;
  /** When true, an authenticated but unauthorized caller gets 403 instead of 401. */
  forbiddenOnDeny?: boolean;
}) => {
  return async (
    req: Express.Request,
    res: Express.Response,
    next: Express.NextFunction
  ) => {
    try {
      if (!action && !getAction) {
        throw new Exceptions.InternalSystemError(
          'Invalid use of isAllowedToMiddleware - must provide either an action or getAction'
        );
      }
      if (action && getAction) {
        throw new Exceptions.InternalSystemError(
          'Ambiguous usage of isAllowedToMiddleware - must provide either an action or getAction, not both!'
        );
      }

      const relevantAction: Action = action ? action : getAction!(req);

      const user = req.user;
      if (!user) {
        throw new Exceptions.UnauthorizedException('Authentication required.');
      }

      const resourceId = getResourceId ? getResourceId(req) : undefined;

      const isAllowed = await userCanDoAsync({
        user,
        action: relevantAction,
        resourceId,
      });

      if (isAllowed) {
        next();
      } else if (forbiddenOnDeny) {
        throw new Exceptions.ForbiddenException(
          'You are not authorized to perform this action.'
        );
      } else {
        throw new Exceptions.UnauthorizedException(
          'You are not authorized to perform this action.'
        );
      }
    } catch (err) {
      next(err);
    }
  };
};

/**
 * Opportunistically parses the user and populates req.user from DB if JWT is
 * valid. If not, then passes through with no-op.
 */
export async function optionalAuthenticationJWT(
  req: Express.Request,
  res: Express.Response,
  next: Express.NextFunction
) {
  if (req.user) {
    next();
    return;
  }

  const token = extractBearerToken(req);
  if (!token) {
    next();
    return;
  }

  const user = await validateToken(token);
  if (!user) {
    next();
    return;
  }

  req.user = user;
  req.accessTokenExpiresAt = verifiedAccessTokenExpiresAt(token);
  logImpersonatedRequest(req);
  next();
}
