// SPDX-License-Identifier: Apache-2.0
import {COUCH_ADMIN_ROLE_NAME} from '../constants';
import {roleGrantsAction, shouldEncodeRoleInToken} from './helpers';
import {
  Action,
  actionDetails,
  actionRoles,
  Resource,
  Role,
  roleActions,
  roleDetails,
  RoleScope,
} from './model';
import {decodeAndValidateToken, encodeClaim} from './tokenEncoding';
import {
  TokenPermissions,
  DecodedTokenPermissions,
  ResourceRole,
  UserCapabilities,
} from './types';

/**
 * Minimal user role fields needed for lazy O(1) authorization without
 * pre-exploding team-owned projects or templates into a flat list.
 */
export interface UserRoleContext {
  user_id: string;
  globalRoles: Role[];
  projectRoles: ResourceRole[];
  teamRoles: ResourceRole[];
  templateRoles: ResourceRole[];
}

/**
 * Global roles that grant at least one resource-specific action for each
 * resource type, derived once from {@link roleActions} / {@link actionDetails}.
 */
const globalRolesByResource: Record<Resource, Set<Role>> = (() => {
  const map = Object.values(Resource).reduce(
    (acc, resource) => {
      acc[resource] = new Set<Role>();
      return acc;
    },
    {} as Record<Resource, Set<Role>>
  );
  for (const [roleKey, details] of Object.entries(roleDetails)) {
    if (details.scope !== RoleScope.GLOBAL) {
      continue;
    }
    const role = roleKey as Role;
    for (const [actionKey, actionInfo] of Object.entries(actionDetails)) {
      if (!actionInfo.resourceSpecific) {
        continue;
      }
      if (roleGrantsAction({roles: [role], action: actionKey as Action})) {
        map[actionInfo.resource].add(role);
      }
    }
  }
  return map;
})();

function relevantGlobalRoles(globalRoles: Role[], resource: Resource): Role[] {
  const allowed = globalRolesByResource[resource];
  return globalRoles.filter(role => allowed.has(role));
}

function teamVirtualRolesForResource({
  teamRoles,
  ownedByTeamId,
  resourceType,
}: {
  teamRoles: ResourceRole[];
  ownedByTeamId?: string;
  resourceType: Resource;
}): Role[] {
  if (!ownedByTeamId) {
    return [];
  }
  const roles = new Set<Role>();
  for (const tr of teamRoles) {
    if (tr.resourceId !== ownedByTeamId) {
      continue;
    }
    for (const granted of virtualRolesGrantedBy({
      role: tr.role,
      resourceType,
    })) {
      roles.add(granted);
    }
  }
  return [...roles];
}

/**
 * Effective roles a user holds on a single project (survey), computed lazily
 * from global roles, direct `projectRoles`, and team-proxy `teamRoles` via
 * `ownedByTeamId`.
 */
export function effectiveRolesForProject({
  user,
  projectId,
  ownedByTeamId,
}: {
  user: UserRoleContext;
  projectId: string;
  ownedByTeamId?: string;
}): Role[] {
  const roles = new Set<Role>(
    relevantGlobalRoles(user.globalRoles, Resource.PROJECT)
  );
  for (const pr of user.projectRoles) {
    if (pr.resourceId === projectId) {
      roles.add(pr.role);
    }
  }
  for (const vr of teamVirtualRolesForResource({
    teamRoles: user.teamRoles,
    ownedByTeamId,
    resourceType: Resource.PROJECT,
  })) {
    roles.add(vr);
  }
  return [...roles];
}

/**
 * Effective roles a user holds on a single template, computed lazily from
 * global roles, direct `templateRoles`, and team-proxy `teamRoles`.
 */
export function effectiveRolesForTemplate({
  user,
  templateId,
  ownedByTeamId,
}: {
  user: UserRoleContext;
  templateId: string;
  ownedByTeamId?: string;
}): Role[] {
  const roles = new Set<Role>(
    relevantGlobalRoles(user.globalRoles, Resource.TEMPLATE)
  );
  for (const tr of user.templateRoles) {
    if (tr.resourceId === templateId) {
      roles.add(tr.role);
    }
  }
  for (const vr of teamVirtualRolesForResource({
    teamRoles: user.teamRoles,
    ownedByTeamId,
    resourceType: Resource.TEMPLATE,
  })) {
    roles.add(vr);
  }
  return [...roles];
}

/**
 * Effective roles a user holds on a single team.
 */
export function effectiveRolesForTeam({
  user,
  teamId,
}: {
  user: UserRoleContext;
  teamId: string;
}): Role[] {
  const roles = new Set<Role>(
    relevantGlobalRoles(user.globalRoles, Resource.TEAM)
  );
  for (const tr of user.teamRoles) {
    if (tr.resourceId === teamId) {
      roles.add(tr.role);
    }
  }
  return [...roles];
}

/**
 * Effective roles a user holds on a single map asset, computed lazily from
 * global roles, creator ownership, team proxy, and optional readable linked
 * surveys (which grant {@link Role.MAP_ASSET_GUEST}).
 */
export function effectiveRolesForMapAsset({
  user,
  asset,
  linkedProjects,
}: {
  user: UserRoleContext;
  asset: MapAssetAccessSubject;
  linkedProjects?: Array<{projectId: string; ownedByTeamId?: string}>;
}): Role[] {
  const roles = new Set<Role>(
    relevantGlobalRoles(user.globalRoles, Resource.MAP_ASSET)
  );
  if (asset.createdBy === user.user_id) {
    roles.add(Role.MAP_ASSET_ADMIN);
  }
  for (const vr of teamVirtualRolesForResource({
    teamRoles: user.teamRoles,
    ownedByTeamId: asset.ownedByTeamId,
    resourceType: Resource.MAP_ASSET,
  })) {
    roles.add(vr);
  }
  if (linkedProjects?.length) {
    const canReadLinked = linkedProjects.some(({projectId, ownedByTeamId}) =>
      roleGrantsAction({
        roles: effectiveRolesForProject({user, projectId, ownedByTeamId}),
        action: Action.READ_PROJECT_METADATA,
      })
    );
    if (canReadLinked) {
      roles.add(Role.MAP_ASSET_GUEST);
    }
  }
  return [...roles];
}

/**
 * Lazy map-asset authorization check using {@link effectiveRolesForMapAsset}.
 */
export function userCanDoMapAssetAction({
  user,
  action,
  asset,
  linkedProjects,
}: {
  user: UserRoleContext;
  action: Action;
  asset: MapAssetAccessSubject;
  linkedProjects?: Array<{projectId: string; ownedByTeamId?: string}>;
}): boolean {
  return roleGrantsAction({
    roles: effectiveRolesForMapAsset({user, asset, linkedProjects}),
    action,
  });
}

/**
 * CouchDB `_couchdb.roles` entries for a Mode 2 per-DB scoped token.
 *
 * Always scopes to `projectId` (`<projectId>||<PROJECT_ROLE>`). Even for
 * `Role.GENERAL_ADMIN`, emits `<projectId>||PROJECT_ADMIN` instead of bare
 * `GENERAL_ADMIN` so a leaked DB token cannot unlock any other CouchDB database.
 */
export function couchDbRolesForProject({
  user,
  projectId,
  ownedByTeamId,
}: {
  user: UserRoleContext;
  projectId: string;
  ownedByTeamId?: string;
}): string[] {
  const effective = effectiveRolesForProject({user, projectId, ownedByTeamId});
  const projectRoleSet = new Set<Role>();
  for (const role of effective) {
    if (role === Role.GENERAL_ADMIN) {
      projectRoleSet.add(Role.PROJECT_ADMIN);
      continue;
    }
    const details = roleDetails[role];
    if (
      details.scope === RoleScope.RESOURCE_SPECIFIC &&
      details.resource === Resource.PROJECT &&
      shouldEncodeRoleInToken(role)
    ) {
      projectRoleSet.add(role);
    }
  }
  return [...projectRoleSet].map(role =>
    encodeClaim({resourceId: projectId, claim: role})
  );
}

/**
 * Lazy O(1) authorization check directly against a user's stored roles plus an
 * optional `ownedByTeamId` for team-proxy propagation on projects/templates.
 */
export function userCanDoAction({
  user,
  action,
  resourceId,
  ownedByTeamId,
}: {
  user: UserRoleContext;
  action: Action;
  resourceId?: string;
  ownedByTeamId?: string;
}): boolean {
  try {
    const actionInfo = actionDetails[action];
    if (actionInfo.resourceSpecific && resourceId === undefined) {
      return false;
    }

    if (roleGrantsAction({roles: user.globalRoles, action})) {
      return true;
    }

    if (!actionInfo.resourceSpecific) {
      for (const rr of [
        ...user.projectRoles,
        ...user.teamRoles,
        ...user.templateRoles,
      ]) {
        if (roleGrantsAction({roles: [rr.role], action})) {
          return true;
        }
      }
      return false;
    }

    const id = resourceId!;
    switch (actionInfo.resource) {
      case Resource.PROJECT:
        return roleGrantsAction({
          roles: effectiveRolesForProject({
            user,
            projectId: id,
            ownedByTeamId,
          }),
          action,
        });
      case Resource.TEMPLATE:
        return roleGrantsAction({
          roles: effectiveRolesForTemplate({
            user,
            templateId: id,
            ownedByTeamId,
          }),
          action,
        });
      case Resource.TEAM:
        return roleGrantsAction({
          roles: effectiveRolesForTeam({user, teamId: id}),
          action,
        });
      default:
        return false;
    }
  } catch (error: any) {
    console.error(
      `Authorization failed due to processing error: ${error.message ?? 'Unknown'}.`
    );
    return false;
  }
}

/**
 * Whether a user may read a template document (private/team role or public list),
 * evaluated lazily without pre-exploded `resourceRoles`.
 */
export function userCanReadTemplateWithOwnership({
  user,
  template,
}: {
  user: UserRoleContext;
  template: {_id: string; isPublic?: boolean; ownedByTeamId?: string};
}): boolean {
  if (
    userCanDoAction({
      user,
      action: Action.READ_TEMPLATE_DETAILS,
      resourceId: template._id,
      ownedByTeamId: template.ownedByTeamId,
    })
  ) {
    return true;
  }
  if (
    template.isPublic === true &&
    userCanDoAction({
      user,
      action: Action.READ_PUBLIC_TEMPLATE_DETAILS,
    })
  ) {
    return true;
  }
  return false;
}

/**
 * Coarse UI capability flags for `GET /api/users/current`, computed in
 * O(teamRoles + projectRoles) from the user document alone (no extra DB queries).
 */
export function computeUserCapabilities(
  user: UserRoleContext
): UserCapabilities {
  const canCreateProjectInAnyTeam =
    roleGrantsAction({
      roles: user.globalRoles,
      action: Action.CREATE_PROJECT_IN_TEAM,
    }) ||
    user.teamRoles.some(r =>
      roleGrantsAction({roles: [r.role], action: Action.CREATE_PROJECT_IN_TEAM})
    );
  const canCreateTemplateInAnyTeam =
    roleGrantsAction({
      roles: user.globalRoles,
      action: Action.CREATE_TEMPLATE_IN_TEAM,
    }) ||
    user.teamRoles.some(r =>
      roleGrantsAction({
        roles: [r.role],
        action: Action.CREATE_TEMPLATE_IN_TEAM,
      })
    );
  const canUploadMapLayerInAnyTeam =
    roleGrantsAction({
      roles: user.globalRoles,
      action: Action.CREATE_MAP_ASSET_IN_TEAM,
    }) ||
    user.teamRoles.some(r =>
      roleGrantsAction({
        roles: [r.role],
        action: Action.CREATE_MAP_ASSET_IN_TEAM,
      })
    );
  const canUpdateSomeProject =
    roleGrantsAction({
      roles: user.globalRoles,
      action: Action.UPDATE_PROJECT_DETAILS,
    }) ||
    user.projectRoles.some(r =>
      roleGrantsAction({
        roles: [r.role],
        action: Action.UPDATE_PROJECT_DETAILS,
      })
    ) ||
    user.teamRoles.some(r =>
      roleGrantsAction({
        roles: virtualRolesGrantedBy({
          role: r.role,
          resourceType: Resource.PROJECT,
        }),
        action: Action.UPDATE_PROJECT_DETAILS,
      })
    );

  return {
    canCreateProjectInAnyTeam,
    canCreateTemplateInAnyTeam,
    canUploadMapLayerInAnyTeam,
    canUpdateSomeProject,
  };
}

/**
 * Client-side (or server-side) permission check against a resource's
 * `effectiveRoles` array returned by the API.
 */
export function resourceCanDo({
  effectiveRoles,
  action,
}: {
  effectiveRoles: Role[] | undefined;
  action: Action;
}): boolean {
  if (!effectiveRoles || effectiveRoles.length === 0) {
    return false;
  }
  return roleGrantsAction({roles: effectiveRoles, action});
}

/** Record read check using a project's `effectiveRoles` (works offline). */
export function rolesCanReadProjectRecord({
  effectiveRoles,
  recordCreatedBy,
  actingUserId,
}: {
  effectiveRoles: Role[] | undefined;
  recordCreatedBy: string;
  actingUserId: string;
}): boolean {
  const isMine = recordCreatedBy === actingUserId;
  return resourceCanDo({
    effectiveRoles,
    action: isMine
      ? Action.READ_MY_PROJECT_RECORDS
      : Action.READ_ALL_PROJECT_RECORDS,
  });
}

/** Record edit check using a project's `effectiveRoles` (works offline). */
export function rolesCanEditProjectRecord({
  effectiveRoles,
  recordCreatedBy,
  actingUserId,
}: {
  effectiveRoles: Role[] | undefined;
  recordCreatedBy: string;
  actingUserId: string;
}): boolean {
  const isMine = recordCreatedBy === actingUserId;
  return resourceCanDo({
    effectiveRoles,
    action: isMine
      ? Action.EDIT_MY_PROJECT_RECORDS
      : Action.EDIT_ALL_PROJECT_RECORDS,
  });
}

/** Record delete check using a project's `effectiveRoles` (works offline). */
export function rolesCanDeleteProjectRecord({
  effectiveRoles,
  recordCreatedBy,
  actingUserId,
}: {
  effectiveRoles: Role[] | undefined;
  recordCreatedBy: string;
  actingUserId: string;
}): boolean {
  const isMine = recordCreatedBy === actingUserId;
  return resourceCanDo({
    effectiveRoles,
    action: isMine
      ? Action.DELETE_MY_PROJECT_RECORDS
      : Action.DELETE_ALL_PROJECT_RECORDS,
  });
}

/** Survey roles a caller holding `effectiveRoles` may invite someone into. */
export function projectRolesGrantingInvite(
  effectiveRoles: Role[] | undefined
): Role[] {
  if (!effectiveRoles || effectiveRoles.length === 0) {
    return [];
  }
  return projectInviteRoles().filter(role =>
    roleGrantsAction({
      roles: effectiveRoles,
      action: projectInviteToAction({action: 'create', role}),
    })
  );
}

/**
 * Determines if a token authorizes an action on a resource
 * Handles both resource-specific actions and global actions
 */
export function isTokenAuthorized({
  token,
  action,
  resourceId,
}: {
  token: TokenPermissions;
  action: Action;
  resourceId?: string;
}): boolean {
  try {
    // Firstly - decode and validate token
    const decodedToken = decodeAndValidateToken(token);
    return isAuthorized({decodedToken, action, resourceId});
  } catch (error: any) {
    // Log the error for debugging/auditing
    console.error(
      `Authorization failed due to token validation error: ${error.message ?? 'Unknown'}.`
    );
    // Always fail closed (deny access) when there's an error
    return false;
  }
}

/**
 * Determines if a token authorizes an action on a resource
 * Handles both resource-specific actions and global actions
 */
export function isAuthorized({
  decodedToken,
  action,
  resourceId,
}: {
  decodedToken: DecodedTokenPermissions;
  action: Action;
  resourceId?: string;
}): boolean {
  try {
    // Check if this action needs a resource id
    const actionInfo = actionDetails[action];

    // No resource ID provided for an action which is specific to a resource!
    if (actionInfo.resourceSpecific && resourceId === undefined) {
      return false;
    }

    // If this is a non resource specific action, then resource roles
    // are irrelevant - just check global roles. If none provided, abort.
    if (!actionInfo.resourceSpecific) {
      // Check if any role grants this action in the global scope
      if (roleGrantsAction({roles: decodedToken.globalRoles, action})) {
        return true;
      }

      // Otherwise, resource specific roles can also grant global actions e.g.
      // being a team manager lets you create projects
      for (const resourceRole of decodedToken.resourceRoles) {
        // If this role grants the action - proceed!
        if (roleGrantsAction({roles: [resourceRole.role], action})) {
          return true;
        }
      }
    }

    // So this is a resource specific action - this can be granted through
    // a) global roles which grant this action
    // b) per resource roles which grant this action

    // a) global roles which grant this action
    if (roleGrantsAction({roles: decodedToken.globalRoles, action})) {
      return true;
    }

    // b) per resource roles which grant this action
    for (const resourceRole of decodedToken.resourceRoles) {
      // Only consider if the resource IDs match
      if (resourceRole.resourceId === resourceId) {
        // If this role grants the action - proceed!
        if (roleGrantsAction({roles: [resourceRole.role], action})) {
          return true;
        }
      }
    }

    // Nothing grants this action - no!
    return false;
  } catch (error: any) {
    // Log the error for debugging/auditing
    console.error(
      `Authorization failed due to processing error: ${error.message ?? 'Unknown'}.`
    );
    // Always fail closed (deny access) when there's an error
    return false;
  }
}

/**
 * True if any **global** role (including inherited actions) grants the action.
 * Use when there is no resource id (e.g. list/table UI), including for actions
 * that are resource-specific but granted only via global roles.
 */
export function globalRolesGrantAction(
  decodedToken: DecodedTokenPermissions,
  action: Action
): boolean {
  return roleGrantsAction({roles: decodedToken.globalRoles, action});
}

/**
 * Whether the user may read a template (via private roles or the public list).
 */
export function userCanReadTemplateDocument({
  decodedToken,
  template,
}: {
  decodedToken: DecodedTokenPermissions;
  template: {_id: string; isPublic?: boolean};
}): boolean {
  if (
    isAuthorized({
      decodedToken,
      action: Action.READ_TEMPLATE_DETAILS,
      resourceId: template._id,
    })
  ) {
    return true;
  }
  if (
    template.isPublic === true &&
    isAuthorized({
      decodedToken,
      action: Action.READ_PUBLIC_TEMPLATE_DETAILS,
    })
  ) {
    return true;
  }
  return false;
}

/**
 * Record owner comes from the record document's `created_by` / hydrated `createdBy`
 * — same identifier space as API `user_id` and JWT `sub` / app username.
 */
export function canReadProjectRecord({
  decodedToken,
  projectId,
  recordCreatedBy,
  actingUserId,
}: {
  decodedToken: DecodedTokenPermissions;
  projectId: string;
  recordCreatedBy: string;
  actingUserId: string;
}): boolean {
  const isMine = recordCreatedBy === actingUserId;
  const action = isMine
    ? Action.READ_MY_PROJECT_RECORDS
    : Action.READ_ALL_PROJECT_RECORDS;
  return isAuthorized({decodedToken, action, resourceId: projectId});
}

export function canEditProjectRecord({
  decodedToken,
  projectId,
  recordCreatedBy,
  actingUserId,
}: {
  decodedToken: DecodedTokenPermissions;
  projectId: string;
  recordCreatedBy: string;
  actingUserId: string;
}): boolean {
  const isMine = recordCreatedBy === actingUserId;
  const action = isMine
    ? Action.EDIT_MY_PROJECT_RECORDS
    : Action.EDIT_ALL_PROJECT_RECORDS;
  return isAuthorized({decodedToken, action, resourceId: projectId});
}

export function canDeleteProjectRecord({
  decodedToken,
  projectId,
  recordCreatedBy,
  actingUserId,
}: {
  decodedToken: DecodedTokenPermissions;
  projectId: string;
  recordCreatedBy: string;
  actingUserId: string;
}): boolean {
  const isMine = recordCreatedBy === actingUserId;
  const action = isMine
    ? Action.DELETE_MY_PROJECT_RECORDS
    : Action.DELETE_ALL_PROJECT_RECORDS;
  return isAuthorized({decodedToken, action, resourceId: projectId});
}

/**
 * What resources does this user have permission for with a resource-specific
 * action?
 */
export function getUserResourcesForAction({
  decodedToken,
  action,
}: {
  decodedToken?: DecodedTokenPermissions | null;
  action: Action;
}): Array<string> {
  const authorizedResources: Array<string> = [];

  // if token is not there, we can't access any resources
  if (!decodedToken) return authorizedResources;

  // Check resource-specific roles for access
  for (const resourceRole of decodedToken.resourceRoles) {
    if (
      resourceRole.resourceId &&
      roleGrantsAction({roles: [resourceRole.role], action})
    ) {
      authorizedResources.push(resourceRole.resourceId);
    }
  }

  return authorizedResources;
}

/**
 * Maps a add/remove role operation to the corresponding action needed
 * @param add Whether this is an add operation (true) or remove operation (false)
 * @param role The role being added or removed
 * @returns The action needed to perform this operation
 */
export function projectRoleToAction({
  add,
  role,
}: {
  add: boolean;
  role: Role;
}): Action {
  // Trying to add a role is a specific action for each role level
  let actionNeeded = undefined;
  if (role === Role.PROJECT_ADMIN) {
    if (add) {
      actionNeeded = Action.ADD_ADMIN_TO_PROJECT;
    } else {
      actionNeeded = Action.REMOVE_ADMIN_FROM_PROJECT;
    }
  } else if (role === Role.PROJECT_MANAGER) {
    if (add) {
      actionNeeded = Action.ADD_MANAGER_TO_PROJECT;
    } else {
      actionNeeded = Action.REMOVE_MANAGER_FROM_PROJECT;
    }
  } else if (role === Role.PROJECT_CONTRIBUTOR) {
    if (add) {
      actionNeeded = Action.ADD_CONTRIBUTOR_TO_PROJECT;
    } else {
      actionNeeded = Action.REMOVE_CONTRIBUTOR_FROM_PROJECT;
    }
  } else if (role === Role.PROJECT_GUEST) {
    if (add) {
      actionNeeded = Action.ADD_GUEST_TO_PROJECT;
    } else {
      actionNeeded = Action.REMOVE_GUEST_FROM_PROJECT;
    }
  }

  if (!actionNeeded) {
    throw Error('Could not find suitable action for this role change!');
  }

  return actionNeeded;
}

/**
 * Maps a create/delete invite operation to the corresponding action needed
 * @param action Whether this is a create or delete operation
 * @param role The role level for the invitation
 * @returns The action needed to perform this operation
 */
export function projectInviteToAction({
  action,
  role,
}: {
  action: 'create' | 'delete';
  role: Role;
}): Action {
  // Creating or deleting an invite is a specific action for each role level
  let actionNeeded = undefined;
  if (role === Role.PROJECT_ADMIN) {
    if (action === 'create') {
      actionNeeded = Action.CREATE_ADMIN_PROJECT_INVITE;
    } else {
      actionNeeded = Action.DELETE_ADMIN_PROJECT_INVITE;
    }
  } else if (role === Role.PROJECT_MANAGER) {
    if (action === 'create') {
      actionNeeded = Action.CREATE_MANAGER_PROJECT_INVITE;
    } else {
      actionNeeded = Action.DELETE_MANAGER_PROJECT_INVITE;
    }
  } else if (role === Role.PROJECT_CONTRIBUTOR) {
    if (action === 'create') {
      actionNeeded = Action.CREATE_CONTRIBUTOR_PROJECT_INVITE;
    } else {
      actionNeeded = Action.DELETE_CONTRIBUTOR_PROJECT_INVITE;
    }
  } else if (role === Role.PROJECT_GUEST) {
    if (action === 'create') {
      actionNeeded = Action.CREATE_GUEST_PROJECT_INVITE;
    } else {
      actionNeeded = Action.DELETE_GUEST_PROJECT_INVITE;
    }
  }

  if (!actionNeeded) {
    throw Error('Could not find suitable action for this role change!');
  }

  return actionNeeded;
}

/**
 * Survey roles that can be granted by a project invite, lowest access first.
 * Taken from {@link roleDetails} so a new project role shows up here when it
 * has a resource of {@link Resource.PROJECT}.
 */
export function projectInviteRoles(): Role[] {
  return (Object.keys(roleDetails) as Role[])
    .filter(role => {
      const details = roleDetails[role];
      return (
        details.scope === RoleScope.RESOURCE_SPECIFIC &&
        details.resource === Resource.PROJECT
      );
    })
    .sort((a, b) => (roleDetails[a].order ?? 0) - (roleDetails[b].order ?? 0));
}

/**
 * Survey roles this user is allowed to invite someone into.
 * Uses the same create-invite actions as the control centre.
 */
export function projectRolesUserCanInvite({
  decodedToken,
  resourceId,
}: {
  decodedToken: DecodedTokenPermissions;
  resourceId: string;
}): Role[] {
  return projectInviteRoles().filter(role =>
    isAuthorized({
      decodedToken,
      action: projectInviteToAction({action: 'create', role}),
      resourceId,
    })
  );
}

/**
 * Maps a create/delete invite operation to the corresponding action needed
 * for teams
 * @param action Whether this is a create or delete operation
 * @param role The role level for the invitation
 * @returns The action needed to perform this operation
 */
export function teamInviteToAction({
  action,
  role,
}: {
  action: 'create' | 'delete';
  role: Role;
}): Action {
  // Trying to add a role is a specific action for each role level
  let actionNeeded = undefined;
  if (role === Role.TEAM_ADMIN) {
    if (action === 'create') {
      actionNeeded = Action.CREATE_ADMIN_TEAM_INVITE;
    } else {
      actionNeeded = Action.DELETE_ADMIN_TEAM_INVITE;
    }
  } else if (role === Role.TEAM_MANAGER) {
    if (action === 'create') {
      actionNeeded = Action.CREATE_MANAGER_TEAM_INVITE;
    } else {
      actionNeeded = Action.DELETE_MANAGER_TEAM_INVITE;
    }
  } else if (role === Role.TEAM_MEMBER || role === Role.TEAM_MEMBER_CREATOR) {
    if (action === 'create') {
      actionNeeded = Action.CREATE_MEMBER_TEAM_INVITE;
    } else {
      actionNeeded = Action.DELETE_MEMBER_TEAM_INVITE;
    }
  }

  if (!actionNeeded) {
    throw Error('Could not find suitable action for this role change!');
  }

  return actionNeeded;
}

/**
 * Maps a role and operation to the corresponding action
 * @param role The role being modified
 * @param add Whether adding (true) or removing (false)
 * @returns The corresponding permission action
 */
export function getTeamMembershipAction(role: Role, add: boolean): Action {
  console.log('getTeamMembershipAction', role, add);
  switch (role) {
    case Role.TEAM_ADMIN:
      return add ? Action.ADD_ADMIN_TO_TEAM : Action.REMOVE_ADMIN_FROM_TEAM;
    case Role.TEAM_MANAGER:
      return add ? Action.ADD_MANAGER_TO_TEAM : Action.REMOVE_MANAGER_FROM_TEAM;
    case Role.TEAM_MEMBER:
      return add ? Action.ADD_MEMBER_TO_TEAM : Action.REMOVE_MEMBER_FROM_TEAM;
    case Role.TEAM_MEMBER_CREATOR:
      return add ? Action.ADD_MEMBER_TO_TEAM : Action.REMOVE_MEMBER_FROM_TEAM;
    default:
      throw new Error(`Invalid team role: ${role}`);
  }
}

/**
 * Type definition for a resource identifier
 */
interface ResourceIdentifier {
  resourceId: string;
  resourceType: Resource;
}

/**
 * Type definition for resource associations
 */
export interface ResourceAssociation {
  // The resource that has the association (e.g., a team)
  resource: ResourceIdentifier;
  // Resources associated with this resource (e.g., projects owned by the team)
  associatedResources: ResourceIdentifier[];
}

/**
 * Ownership fields needed to authorize a map-layer action without a per-asset
 * role in the token. Team proxy is applied from team roles already in the token.
 */
export type MapAssetAccessSubject = {
  _id: string;
  createdBy: string;
  ownedByTeamId?: string;
};

/**
 * Virtual resource roles a team (or other) role grants for a resource type.
 * Used at request time for map layers, which are not exploded into the JWT.
 */
export function virtualRolesGrantedBy({
  role,
  resourceType,
}: {
  role: Role;
  resourceType: Resource;
}): Role[] {
  return roleActions[role].virtualRoles?.get(resourceType) ?? [];
}

/**
 * Map-layer roles implied by the token for one asset: `createdBy` is
 * administrator, and team membership grants the team's virtual MAP_ASSET role.
 * Does not include global roles — {@link isAuthorized} covers those.
 */
export function effectiveMapAssetRoles({
  decodedToken,
  asset,
  actingUserId,
}: {
  decodedToken: DecodedTokenPermissions;
  asset: MapAssetAccessSubject;
  actingUserId: string;
}): Role[] {
  const roles = new Set<Role>();
  if (asset.createdBy === actingUserId) {
    roles.add(Role.MAP_ASSET_ADMIN);
  }
  if (asset.ownedByTeamId) {
    for (const resourceRole of decodedToken.resourceRoles) {
      if (resourceRole.resourceId !== asset.ownedByTeamId) {
        continue;
      }
      for (const granted of virtualRolesGrantedBy({
        role: resourceRole.role,
        resourceType: Resource.MAP_ASSET,
      })) {
        roles.add(granted);
      }
    }
  }
  return [...roles];
}

/**
 * Whether a team role on `teamId` (already in the token) virtually grants a
 * map-layer action on every layer owned by that team.
 */
export function teamGrantsMapAssetAction({
  decodedToken,
  teamId,
  action,
}: {
  decodedToken: DecodedTokenPermissions;
  teamId: string;
  action: Action;
}): boolean {
  if (globalRolesGrantAction(decodedToken, action)) {
    return true;
  }
  for (const resourceRole of decodedToken.resourceRoles) {
    if (resourceRole.resourceId !== teamId) {
      continue;
    }
    if (
      roleGrantsAction({
        roles: virtualRolesGrantedBy({
          role: resourceRole.role,
          resourceType: Resource.MAP_ASSET,
        }),
        action,
      })
    ) {
      return true;
    }
  }
  return false;
}

/** Token, ownership, and optional survey links used to authorize one layer. */
export type MapAssetAuthorizationInput = {
  decodedToken: DecodedTokenPermissions;
  asset: MapAssetAccessSubject;
  actingUserId: string;
  /** Survey ids linked to this layer. Grants {@link Action.READ_MAP_ASSET} only. */
  linkedProjectIds?: string[];
};

/**
 * Authorize a map-layer action using global roles, team proxy, creator
 * ownership, and optional survey-link read access.
 *
 * Per-asset map-layer roles are not stored on the user or encoded in the token.
 */
export function isAuthorizedForMapAsset({
  decodedToken,
  action,
  asset,
  actingUserId,
  linkedProjectIds,
}: MapAssetAuthorizationInput & {action: Action}): boolean {
  if (isAuthorized({decodedToken, action, resourceId: asset._id})) {
    return true;
  }
  if (
    roleGrantsAction({
      roles: effectiveMapAssetRoles({decodedToken, asset, actingUserId}),
      action,
    })
  ) {
    return true;
  }
  if (action !== Action.READ_MAP_ASSET || !linkedProjectIds?.length) {
    return false;
  }
  return linkedProjectIds.some(projectId =>
    isAuthorized({
      decodedToken,
      action: Action.READ_PROJECT_METADATA,
      resourceId: projectId,
    })
  );
}

/** {@link isAuthorizedForMapAsset} for a fixed {@link Action}. */
function authorizeMapAssetAction(
  action: Action,
  input: MapAssetAuthorizationInput
): boolean {
  return isAuthorizedForMapAsset({...input, action});
}

/** True when the user may view the layer and download it for offline use. */
export function isAuthorizedToReadMapAsset(
  input: MapAssetAuthorizationInput
): boolean {
  return authorizeMapAssetAction(Action.READ_MAP_ASSET, input);
}

/** True when the user may rename the layer or edit its description. */
export function isAuthorizedToUpdateMapAssetDetails(
  input: MapAssetAuthorizationInput
): boolean {
  return authorizeMapAssetAction(Action.UPDATE_MAP_ASSET_DETAILS, input);
}

/** Replace the uploaded files and re-process. */
export function isAuthorizedToReplaceMapAssetFiles(
  input: MapAssetAuthorizationInput
): boolean {
  return authorizeMapAssetAction(Action.UPDATE_MAP_ASSET_FILES, input);
}

/** True when the user may delete the layer. */
export function isAuthorizedToDeleteMapAsset(
  input: MapAssetAuthorizationInput
): boolean {
  return authorizeMapAssetAction(Action.DELETE_MAP_ASSET, input);
}

/** True when the user may rename, replace, or delete the layer. */
export function isAuthorizedToMutateMapAsset(
  input: MapAssetAuthorizationInput
): boolean {
  return (
    isAuthorizedToUpdateMapAssetDetails(input) ||
    isAuthorizedToReplaceMapAssetFiles(input) ||
    isAuthorizedToDeleteMapAsset(input)
  );
}

/**
 * Generates virtual resource roles for a user based on their existing roles and
 * resource associations
 *
 * @param decodedToken The user's decoded token with their actual roles
 * @param resourceAssociations Mapping of resources to their associated resources
 * @returns Array of virtual resource roles that should be added
 */
export function generateVirtualResourceRoles({
  resourceRoles,
  resourceAssociations,
}: {
  resourceRoles: ResourceRole[];
  resourceAssociations: ResourceAssociation[];
}): ResourceRole[] {
  // Use a Map to track virtual roles with effective deduplication
  // Map key is 'resourceId:role' to ensure uniqueness
  const virtualRolesMap = new Map<string, ResourceRole>();

  /**
   * Helper function to process a role and generate virtual roles
   */
  function processRole({
    role,
    resourceId,
    resourceType,
  }: {
    role: Role;
    resourceId: string;
    resourceType: Resource | undefined;
  }): void {
    const roleConfig = roleActions[role];

    // Skip if role doesn't have virtual roles function
    if (!roleConfig.virtualRoles) {
      return;
    }

    // Find applicable resource associations
    let applicableResources: ResourceIdentifier[] = [];

    // Find matching associations (there can be multiple such associations so
    // concat the list!)
    for (const association of resourceAssociations) {
      if (
        association.resource.resourceType === resourceType &&
        association.resource.resourceId === resourceId
      ) {
        applicableResources = applicableResources.concat(
          association.associatedResources
        );
      }
    }

    // Generate virtual roles for applicable resources
    for (const {resourceId, resourceType} of applicableResources) {
      if (roleConfig.virtualRoles.has(resourceType)) {
        // Get the roles this grants for this resource type
        const grantedRoles = roleConfig.virtualRoles.get(resourceType)!;

        // Add each granted role to the map (unless a higher role already exists)
        for (const grantedRole of grantedRoles) {
          if (!shouldEncodeRoleInToken(grantedRole)) {
            continue;
          }
          const mapKey = `${resourceId}:${grantedRole}`;

          // If we haven't seen this resource+role combination yet, add it
          if (!virtualRolesMap.has(mapKey)) {
            virtualRolesMap.set(mapKey, {resourceId, role: grantedRole});
          }
        }
      }
    }
  }

  // Process resource-specific roles
  for (const resourceRole of resourceRoles) {
    const details = roleDetails[resourceRole.role];
    if (!details.resource) {
      // This role is not resource specific - skip
      console.warn(
        'Skipping virtual role distribution for a non resource specific role: ',
        details.name,
        details.description
      );
      continue;
    }

    processRole({
      role: resourceRole.role,
      resourceId: resourceRole.resourceId,
      resourceType: details.resource,
    });
  }

  // Return the unique values from the Map
  return Array.from(virtualRolesMap.values());
}

/**
 * Extends a decoded token with virtual roles based on resource associations
 */
export function extendTokenWithVirtualRoles({
  decodedToken,
  resourceAssociations,
}: {
  decodedToken: DecodedTokenPermissions;
  resourceAssociations: ResourceAssociation[];
}): DecodedTokenPermissions {
  const virtualRoles = generateVirtualResourceRoles({
    resourceRoles: decodedToken.resourceRoles,
    resourceAssociations,
  });

  return {
    ...decodedToken,
    resourceRoles: [...decodedToken.resourceRoles, ...virtualRoles],
  };
}

/**
 * From a given ACTION, reverse looks up roles which grant that action,
 * and then encodes both the resource specific version i.e. <resource Id> ||
 * <role> and the global version <role> implying that either is
 * suitable for CouchDB authorization
 *
 * @returns list of roles to be used in couch db security documents
 */
export function necessaryActionToCouchRoleList({
  action,
  resourceId,
}: {
  action: Action;
  resourceId: string;
}): string[] {
  const roles: string[] = [];

  // Get all roles that can perform this action
  const rolesForAction = actionRoles[action];

  rolesForAction.forEach(role => {
    const details = roleDetails[role];
    if (!shouldEncodeRoleInToken(role)) {
      return;
    }

    // For global roles, just use the role name
    if (details.scope === RoleScope.GLOBAL) {
      roles.push(role);
    }

    // For resource-specific roles, encode with resourceId
    else {
      roles.push(
        encodeClaim({
          resourceId,
          claim: role,
        })
      );
    }
  });
  // Finally, add the global admin role
  roles.push(COUCH_ADMIN_ROLE_NAME);
  return roles;
}
