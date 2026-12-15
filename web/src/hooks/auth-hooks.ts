// SPDX-License-Identifier: Apache-2.0
import {isUserExpired, useAuth, User} from '@/context/auth-provider';
import {
  Action,
  resourceCanDo,
  Role,
  roleGrantsAction,
} from '@faims3/data-model';
import {useMemo} from 'react';

/**
 * Returns the authenticated user, asserting it is present.
 *
 * Every route under `_protected` renders `SessionExpiredOverlay` instead of
 * the `<Outlet />` when the user is null or expired, so components below that
 * layout can never render without a user.
 *
 * @throws If called outside an authenticated route — a programming error, not
 *   a reachable user state.
 */
export const useRequiredUser = (): User => {
  const {user} = useAuth();
  if (!user) {
    throw new Error(
      'useRequiredUser rendered without an authenticated user. It must only be used under the _protected route layout.'
    );
  }
  return user;
};

/**
 * Permission check against global roles (from `GET /api/users/current`) or a
 * resource's server-computed `effectiveRoles`.
 */
export const userCanDo = ({
  user,
  action,
  effectiveRoles,
}: {
  user: User;
  action: Action;
  effectiveRoles?: Role[];
}): boolean => {
  if (effectiveRoles !== undefined) {
    return resourceCanDo({effectiveRoles, action});
  }
  return roleGrantsAction({
    roles: user.user.globalRoles ?? [],
    action,
  });
};

export const webUserHasGlobalRole = ({
  user,
  role,
}: {
  user: User;
  role: Role;
}): boolean => {
  return (user.user.globalRoles ?? []).includes(role);
};

/**
 * True when the user may create a project either globally (`CREATE_PROJECT`)
 * or in at least one team (`CREATE_PROJECT_IN_TEAM`).
 */
export const userCanCreateProject = (user: User | null): boolean => {
  if (!user || !user.decodedToken) {
    return false;
  }
  return (
    userCanDo({user, action: Action.CREATE_PROJECT}) ||
    Boolean(user.user.capabilities?.canCreateProjectInAnyTeam)
  );
};

/**
 * True when the user may create a template either globally (`CREATE_TEMPLATE`)
 * or in at least one team (`CREATE_TEMPLATE_IN_TEAM`).
 */
export const userCanCreateTemplate = (user: User | null): boolean => {
  if (!user || !user.decodedToken) {
    return false;
  }
  return (
    userCanDo({user, action: Action.CREATE_TEMPLATE}) ||
    Boolean(user.user.capabilities?.canCreateTemplateInAnyTeam)
  );
};

/**
 * True when the user may upload a map layer either outside a team
 * (`CREATE_MAP_ASSET_OUTSIDE_TEAM`, Super User) or in at least one team
 * (`CREATE_MAP_ASSET_IN_TEAM`).
 */
export const userCanUploadMapLayer = (user: User | null): boolean => {
  if (!user || !user.decodedToken) {
    return false;
  }
  return (
    userCanDo({user, action: Action.CREATE_MAP_ASSET_OUTSIDE_TEAM}) ||
    Boolean(user.user.capabilities?.canUploadMapLayerInAnyTeam)
  );
};

/**
 * True when the user can change details of at least one survey — the grant
 * needed to link or unlink a map layer.
 */
export const userCanUpdateSomeProject = (user: User | null): boolean => {
  if (!user || !user.decodedToken) {
    return false;
  }
  return Boolean(user.user.capabilities?.canUpdateSomeProject);
};

/** Hook wrapper for {@link userCanCreateProject}. */
export const useCanCreateProject = (): boolean => {
  const {user, isExpired} = useAuth();
  const expired = isExpired();

  return useMemo(() => {
    if (!user || expired) {
      return false;
    }
    return userCanCreateProject(user);
  }, [user, expired]);
};

/** Hook wrapper for {@link userCanUploadMapLayer}. */
export const useCanUploadMapLayer = (): boolean => {
  const {user, isExpired} = useAuth();
  const expired = isExpired();

  return useMemo(() => {
    if (!user || expired) {
      return false;
    }
    return userCanUploadMapLayer(user);
  }, [user, expired]);
};

/** Hook wrapper for {@link userCanCreateTemplate}. */
export const useCanCreateTemplate = (): boolean => {
  const {user, isExpired} = useAuth();
  const expired = isExpired();

  return useMemo(() => {
    if (!user || expired) {
      return false;
    }
    return userCanCreateTemplate(user);
  }, [user, expired]);
};

/**
 * Checks whether the active user can perform `action`, either globally (from
 * `user.user.globalRoles`) or on a specific resource via its API-returned
 * `effectiveRoles`.
 */
export const useIsAuthorisedTo = ({
  action,
  effectiveRoles,
}: {
  action: Action;
  effectiveRoles?: Role[];
}): boolean => {
  const {user} = useAuth();

  return useMemo(() => {
    if (!user || isUserExpired(user)) {
      return false;
    }
    return userCanDo({
      user,
      action,
      effectiveRoles,
    });
  }, [action, effectiveRoles, user]);
};
