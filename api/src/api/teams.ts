// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: teams.ts
 * Description:
 *   This module contains the teams CRUD API routes at /api/teams
 */

import {
  Action,
  actionDetails,
  addTeamRole,
  effectiveRolesForTeam,
  GetListTeamsQuerySchema,
  GetListTeamsResponse,
  GetMapAssetListResponse,
  GetTeamMapAssetListQuerySchema,
  GetTeamByIdResponse,
  getTeamMembershipAction,
  GetTeamMembersQuerySchema,
  GetTeamNotebookStorageResponse,
  GetTeamMembersResponse,
  IdInputSchema,
  PostCreateTeamInputSchema,
  PostCreateTeamResponse,
  PutArchiveTeamRequestSchema,
  PutUpdateTeamInputSchema,
  PutUpdateTeamResponse,
  removeTeamRole,
  resolveListLimit,
  resolveListStartKey,
  Resource,
  Role,
  roleDetails,
  isPeopleUserAccountDisabled,
  TeamMembershipInputSchema,
  toPaginatedList,
} from '@faims3/data-model';
import express, {Response} from 'express';
import {z} from 'zod';
import validate from '../middleware/validate';
import {resolveListSearch} from './listSearch';
import {deleteAllInvitesForTeam} from '../couchdb/invites';
import {listAssetsByTeam} from '../couchdb/mapAssets/store';
import {
  getProjectIdsByTeamId,
  getTeamNotebookStorage,
} from '../couchdb/notebooks';
import {getTemplateIdsByTeamId} from '../couchdb/templates';
import {
  archiveTeam,
  assertTeamNotArchived,
  createTeamDocument,
  deleteTeam,
  getTeamById,
  getTeamsPage,
  restoreTeamFromArchive,
  teamIsArchived,
  updateTeam,
} from '../couchdb/teams';
import {
  getCouchUserFromEmailOrUserId,
  getResourceMembersPage,
  saveCouchUser,
  stripTeamRolesForTeamId,
} from '../couchdb/users';
import * as Exceptions from '../exceptions';
import {
  isAllowedToMiddleware,
  requireAuthenticationAPI,
  userCanDo,
} from '../middleware';
import {listReadableTeamMapAssetsPage} from './mapAssets';
import patch from '../utils/patchExpressAsync';

// This must occur before express api is used
patch();

export const api: express.Router = express.Router();

/**
 * GET list teams — one page of the teams the caller can view, newest
 * `updatedAt` first. Cursor pagination (`limit`, `startKey`, `nextStartKey`);
 * omitting `limit` returns the default page, never the whole DB.
 * `includeArchived=true` lists archived teams only. `q` searches
 * non-archived teams by name and pages in word order.
 */
api.get(
  '/',
  requireAuthenticationAPI,
  validate({query: GetListTeamsQuerySchema}),
  async (req, res: Response<GetListTeamsResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }
    const user = req.user;
    const includeArchived = req.query.includeArchived === 'true';
    const filterAction = req.query.action;
    if (
      filterAction !== undefined &&
      actionDetails[filterAction].resource !== Resource.TEAM
    ) {
      throw new Exceptions.ValidationException(
        `Action ${filterAction} is not a team-scoped action.`
      );
    }
    const page = await getTeamsPage({
      includeArchived,
      search: resolveListSearch(req.query.q, {
        unavailable: includeArchived
          ? 'q cannot be combined with includeArchived=true.'
          : undefined,
      }),
      limit: resolveListLimit(req.query.limit),
      startKey: resolveListStartKey(req.query.startKey),
      // Only teams the caller can see (and perform `action` on, if given) count towards the page.
      canView: team =>
        userCanDo({
          action: Action.VIEW_TEAM_DETAILS,
          user,
          resourceId: team._id,
        }) &&
        (filterAction === undefined ||
          userCanDo({
            action: filterAction,
            user,
            resourceId: team._id,
          })),
    });
    res.json({
      ...page,
      teams: page.teams.map(team => ({
        ...team,
        effectiveRoles: effectiveRolesForTeam({user, teamId: team._id}),
      })),
    });
  }
);

/**
 * GET team by id
 * Gets a specific team by ID from the teams DB.
 */
api.get(
  '/:id',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.VIEW_TEAM_DETAILS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
  }),
  async (req, res: Response<GetTeamByIdResponse>) => {
    const team = await getTeamById(req.params.id);
    res.json({
      ...team,
      effectiveRoles: effectiveRolesForTeam({
        user: req.user!,
        teamId: team._id,
      }),
    });
  }
);

/**
 * GET survey count and storage for a team, overall and per survey status.
 * Sums server-side over every survey the team owns that the caller can read,
 * so the Control Centre never page-sums `byteCount`.
 */
api.get(
  '/:id/notebook-storage',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.VIEW_TEAM_DETAILS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: IdInputSchema.min(1)}),
  }),
  async (req, res: Response<GetTeamNotebookStorageResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }
    const teamId = req.params.id;
    await getTeamById(teamId);
    res.json(await getTeamNotebookStorage(req.user, teamId));
  }
);

/**
 * GET map layers owned by a team — one page, newest `updatedAt` first, with
 * cursor pagination (`limit`, `startKey`, `nextStartKey`).
 *
 * Reads the Couch `assetsByTeam` view (`MAP_ASSETS_BY_TEAM`) rather than
 * listing the library and filtering. Requires `VIEW_TEAM_DETAILS` on the
 * team and `LIST_MAP_ASSETS`. Each returned layer is still subject to
 * `READ_MAP_ASSET` (team virtual roles, or creator ownership).
 */
api.get(
  '/:id/map-assets',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.VIEW_TEAM_DETAILS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: IdInputSchema.min(1)}),
    query: GetTeamMapAssetListQuerySchema,
  }),
  async (req, res: Response<GetMapAssetListResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }
    if (!userCanDo({user: req.user, action: Action.LIST_MAP_ASSETS})) {
      throw new Exceptions.UnauthorizedException();
    }
    const teamId = req.params.id;
    await getTeamById(teamId);
    res.json(
      await listReadableTeamMapAssetsPage(req.user, teamId, {
        search: resolveListSearch(req.query.q),
        limit: resolveListLimit(req.query.limit),
        startKey: resolveListStartKey(req.query.startKey),
      })
    );
  }
);

/**
 * POST create new team
 *
 * Creates a new team. The payload is validated by Zod before reaching this
 * function. Expects a document as the response JSON.
 */
api.post(
  '/',
  requireAuthenticationAPI,
  isAllowedToMiddleware({action: Action.CREATE_TEAM}),
  validate({
    body: PostCreateTeamInputSchema,
  }),
  async (req, res: Response<PostCreateTeamResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }
    // Extract user ID from the authenticated request
    const userId = req.user.user_id;

    // Prepare the team document with timestamps and creator information
    const teamData = {
      ...req.body,
      createdBy: userId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // Create the new team and return it
    const newTeam = await createTeamDocument(teamData);

    res.json(newTeam);
  }
);

/**
 * PUT update existing team
 * Updates an existing team. The payload is validated by Zod before reaching this function.
 * Expects a document as the response JSON.
 */
api.put(
  '/:id',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.UPDATE_TEAM_DETAILS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    body: PutUpdateTeamInputSchema,
  }),
  async (req, res: Response<PutUpdateTeamResponse>) => {
    // Pull out team ID
    const teamId = req.params.id;

    // Update the team and respond with the updated document
    const updatedTeam = await updateTeam(teamId, req.body);
    res.json(updatedTeam);
  }
);

/**
 * PUT archive or restore a team. `{ archive: true }` archives; `{ archive: false }`
 * restores (rejected unless the team is currently archived).
 */
api.put(
  '/:id/archive',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.CHANGE_TEAM_STATUS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    body: PutArchiveTeamRequestSchema,
  }),
  async ({params: {id}, body: {archive}}, res) => {
    if (archive) {
      await archiveTeam(id, true);
    } else {
      await restoreTeamFromArchive(id);
    }
    res.sendStatus(200);
  }
);

/**
 * POST delete existing team
 * Deletes an existing team. The team must already be archived and must not
 * own surveys, templates, or map layers.
 */
api.post(
  '/:id/delete',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.DELETE_TEAM,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
  }),
  async (req, res) => {
    // Pull out team ID
    const teamId = req.params.id;

    const team = await getTeamById(teamId);
    if (!teamIsArchived(team)) {
      throw new Exceptions.InvalidRequestException(
        'Only archived teams can be permanently deleted. Archive the team first, then delete it from the Archive view.'
      );
    }

    const [projectIds, templateIds, mapAssets] = await Promise.all([
      getProjectIdsByTeamId({teamId}),
      getTemplateIdsByTeamId({teamId}),
      listAssetsByTeam(teamId),
    ]);
    if (
      projectIds.length > 0 ||
      templateIds.length > 0 ||
      mapAssets.length > 0
    ) {
      throw new Exceptions.InvalidRequestException(
        'Cannot permanently delete a team that still owns surveys, templates, or map layers. Reassign or delete them first.'
      );
    }

    // Strip membership and invites here (not in deleteTeam). couchdb/teams
    // cannot import users: that module already depends on teams via
    // auth/helpers and notebooks. Invites are removed so leftover codes cannot
    // be redeemed against a missing team (that path 500s).
    await deleteAllInvitesForTeam(teamId);
    await stripTeamRolesForTeamId(teamId);
    await deleteTeam(teamId);

    // Indicate successful deletion
    res.sendStatus(200);
  }
);

/**
 * GET team members — one page of the team's enabled members in name order.
 * Cursor pagination (`limit`, `startKey`, `nextStartKey`); `availableRoles`
 * is on every page.
 */
api.get(
  '/:id/members',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.VIEW_TEAM_MEMBERS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    query: GetTeamMembersQuerySchema,
  }),
  async (req, res: Response<GetTeamMembersResponse>) => {
    const teamId = req.params.id;

    // First verify team exists
    await getTeamById(teamId);

    // One page of the enabled users who have roles for this team
    const page = await getResourceMembersPage({
      resourceId: teamId,
      limit: resolveListLimit(req.query.limit),
      startKey: resolveListStartKey(req.query.startKey),
      include: member => member.teamRoles.length > 0,
    });

    // Define available team roles
    const availableRoles = Object.entries(roleDetails)
      .filter(([, details]) => details.resource === Resource.TEAM)
      .map(([role, details]) => ({
        role: role as Role,
        name: details.name,
        description: details.description,
      }));

    // Format member info
    const members = page.items.map(member => {
      return {
        username: member.user_id,
        name: member.name,
        roles: availableRoles.map(roleInfo => ({
          role: roleInfo.role as Role,
          hasRole: member.teamRoles.includes(roleInfo.role),
        })),
      };
    });

    res.json({
      ...toPaginatedList({...page, items: members}, 'members'),
      availableRoles,
    });
  }
);

/**
 * POST update team membership
 * Adds or removes a user from a team with a specific role
 */
api.post(
  '/:id/members',
  requireAuthenticationAPI,
  validate({
    params: z.object({id: z.string()}),
    body: TeamMembershipInputSchema,
  }),
  async (req, res) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }

    const teamId = req.params.id;
    const {username, role, action} = req.body;

    // Archived teams still grant virtual roles on owned surveys/templates, so
    // removals stay allowed. New membership is what archive is meant to stop.
    if (action === 'ADD_ROLE') {
      await assertTeamNotArchived(teamId);
    } else {
      await getTeamById(teamId);
    }

    // Get user to modify
    const targetUser = await getCouchUserFromEmailOrUserId(username);
    if (!targetUser) {
      throw new Exceptions.ItemNotFoundException(
        'User not found. Please check the username or email address.'
      );
    }

    if (action === 'ADD_ROLE' && isPeopleUserAccountDisabled(targetUser)) {
      throw new Exceptions.ForbiddenException(
        'Cannot assign team roles to a disabled user account.'
      );
    }

    // Cannot modify your own roles as protection unless you have specific permission
    if (
      targetUser.user_id === req.user.user_id &&
      !userCanDo({
        user: req.user,
        action: Action.CHANGE_OWN_ROLE_IN_TEAM,
        resourceId: teamId,
      })
    ) {
      throw new Exceptions.ForbiddenException(
        'You cannot change your own role within a team.'
      );
    }

    // Check appropriate permission based on role and operation
    let rolesOfTargetUser: Role[] = [];
    const requiredActions: Action[] = [];

    if (action === 'REMOVE_USER') {
      rolesOfTargetUser = targetUser.teamRoles
        .filter(r => r.resourceId === teamId)
        .map(r => r.role);
    } else if (action === 'ADD_ROLE' || action === 'REMOVE_ROLE') {
      rolesOfTargetUser = [role!];
    }

    for (const roleToCheck of rolesOfTargetUser) {
      requiredActions.push(
        getTeamMembershipAction(
          roleToCheck,
          // add remove based on action
          action === 'REMOVE_USER' || action === 'REMOVE_ROLE' ? false : true
        )
      );
    }

    for (const actionToCheck of requiredActions) {
      if (
        !userCanDo({user: req.user, action: actionToCheck, resourceId: teamId})
      ) {
        throw new Exceptions.UnauthorizedException(
          'You do not have permission to manage team members for this role.'
        );
      }
    }

    // Apply the role change
    if (action === 'ADD_ROLE') {
      addTeamRole({
        user: targetUser,
        teamId,
        // this is defined - see zod model
        role: role!,
      });
    } else if (action === 'REMOVE_ROLE') {
      removeTeamRole({
        user: targetUser,
        teamId,
        // this is defined - see zod model
        role: role!,
      });
    } else if (action === 'REMOVE_USER') {
      for (const hasRole of rolesOfTargetUser) {
        removeTeamRole({
          user: targetUser,
          teamId,
          role: hasRole,
        });
      }
    }

    // Save the user changes
    await saveCouchUser(targetUser);

    res.sendStatus(200);
  }
);
