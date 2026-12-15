// SPDX-License-Identifier: Apache-2.0
import {
  Action,
  APP_TOKEN_AUDIENCE,
  appTokenPayloadSchema,
  computeUserCapabilities,
  couchDbRolesForProject,
  DB_TOKEN_AUDIENCE,
  dbTokenPayloadSchema,
  effectiveRolesForMapAsset,
  effectiveRolesForProject,
  effectiveRolesForTeam,
  effectiveRolesForTemplate,
  encodeClaim,
  PostDbTokensInputSchema,
  PostDbTokensResponseSchema,
  projectRolesGrantingInvite,
  resourceCanDo,
  Role,
  rolesCanDeleteProjectRecord,
  rolesCanEditProjectRecord,
  rolesCanReadProjectRecord,
  userCanDoAction,
  userCanDoMapAssetAction,
  userCanReadTemplateWithOwnership,
  UserRoleContext,
} from '../src';

function makeUser(overrides: Partial<UserRoleContext> = {}): UserRoleContext {
  return {
    user_id: 'alice',
    globalRoles: [],
    projectRoles: [],
    teamRoles: [],
    templateRoles: [],
    ...overrides,
  };
}

describe('lazy O(1) authorization helpers', () => {
  it('computes effectiveRolesForProject from global, direct, and team proxy roles', () => {
    const user = makeUser({
      globalRoles: [Role.CLUSTER_ADMIN],
      projectRoles: [{resourceId: 'p1', role: Role.PROJECT_CONTRIBUTOR}],
      teamRoles: [{resourceId: 't1', role: Role.TEAM_MANAGER}],
    });

    // Direct + team proxy on p1 owned by t1
    const p1Roles = effectiveRolesForProject({
      user,
      projectId: 'p1',
      ownedByTeamId: 't1',
    });
    expect(p1Roles).toContain(Role.PROJECT_CONTRIBUTOR);
    expect(p1Roles).toContain(Role.PROJECT_MANAGER);
    // CLUSTER_ADMIN does not grant project-specific actions
    expect(p1Roles).not.toContain(Role.CLUSTER_ADMIN);

    // Team proxy only on p2 owned by t1
    const p2Roles = effectiveRolesForProject({
      user,
      projectId: 'p2',
      ownedByTeamId: 't1',
    });
    expect(p2Roles).toEqual([Role.PROJECT_MANAGER]);

    // Unrelated project
    const p3Roles = effectiveRolesForProject({
      user,
      projectId: 'p3',
      ownedByTeamId: 't2',
    });
    expect(p3Roles).toEqual([]);
  });

  it('downgrades GENERAL_ADMIN to project-scoped PROJECT_ADMIN in couchDbRolesForProject', () => {
    const superUser = makeUser({globalRoles: [Role.GENERAL_ADMIN]});
    const couchRoles = couchDbRolesForProject({
      user: superUser,
      projectId: 'proj-42',
    });
    expect(couchRoles).toEqual([
      encodeClaim({resourceId: 'proj-42', claim: Role.PROJECT_ADMIN}),
    ]);
    expect(couchRoles).not.toContain(Role.GENERAL_ADMIN);
  });

  it('emits scoped CouchDB roles for team-proxied and direct project access', () => {
    const teamAdmin = makeUser({
      teamRoles: [{resourceId: 'team-1', role: Role.TEAM_ADMIN}],
      projectRoles: [{resourceId: 'proj-1', role: Role.PROJECT_GUEST}],
    });
    const couchRoles = couchDbRolesForProject({
      user: teamAdmin,
      projectId: 'proj-1',
      ownedByTeamId: 'team-1',
    });
    expect(couchRoles).toEqual(
      expect.arrayContaining([
        encodeClaim({resourceId: 'proj-1', claim: Role.PROJECT_ADMIN}),
        encodeClaim({resourceId: 'proj-1', claim: Role.PROJECT_GUEST}),
      ])
    );
    expect(couchRoles).toHaveLength(2);

    expect(
      couchDbRolesForProject({
        user: teamAdmin,
        projectId: 'proj-other',
        ownedByTeamId: 'team-2',
      })
    ).toEqual([]);
  });

  it('computes effectiveRolesForTemplate and public template reads', () => {
    const user = makeUser({
      globalRoles: [Role.GENERAL_USER],
      teamRoles: [{resourceId: 't1', role: Role.TEAM_ADMIN}],
    });
    expect(
      effectiveRolesForTemplate({
        user,
        templateId: 'tpl-1',
        ownedByTeamId: 't1',
      })
    ).toEqual([Role.TEMPLATE_ADMIN]);

    expect(
      userCanReadTemplateWithOwnership({
        user,
        template: {_id: 'tpl-1', ownedByTeamId: 't1'},
      })
    ).toBe(true);
    expect(
      userCanReadTemplateWithOwnership({
        user,
        template: {_id: 'tpl-2', ownedByTeamId: 't2', isPublic: false},
      })
    ).toBe(false);
    expect(
      userCanReadTemplateWithOwnership({
        user,
        template: {_id: 'tpl-2', ownedByTeamId: 't2', isPublic: true},
      })
    ).toBe(true);
  });

  it('computes effectiveRolesForTeam and userCanDoAction', () => {
    const user = makeUser({
      teamRoles: [{resourceId: 't1', role: Role.TEAM_MEMBER_CREATOR}],
    });
    expect(effectiveRolesForTeam({user, teamId: 't1'})).toEqual([
      Role.TEAM_MEMBER_CREATOR,
    ]);
    expect(
      userCanDoAction({
        user,
        action: Action.CREATE_PROJECT_IN_TEAM,
        resourceId: 't1',
      })
    ).toBe(true);
    expect(
      userCanDoAction({
        user,
        action: Action.DELETE_TEAM,
        resourceId: 't1',
      })
    ).toBe(false);
  });

  it('computes effectiveRolesForMapAsset including creator, team proxy, and linked survey read', () => {
    const creator = makeUser({user_id: 'creator-1'});
    expect(
      effectiveRolesForMapAsset({
        user: creator,
        asset: {_id: 'ma-1', createdBy: 'creator-1'},
      })
    ).toContain(Role.MAP_ASSET_ADMIN);

    const surveyor = makeUser({
      user_id: 'surveyor-1',
      projectRoles: [{resourceId: 'p-linked', role: Role.PROJECT_GUEST}],
    });
    expect(
      userCanDoMapAssetAction({
        user: surveyor,
        action: Action.READ_MAP_ASSET,
        asset: {_id: 'ma-1', createdBy: 'other', ownedByTeamId: 't-other'},
        linkedProjects: [{projectId: 'p-linked', ownedByTeamId: 't-other'}],
      })
    ).toBe(true);
    expect(
      userCanDoMapAssetAction({
        user: surveyor,
        action: Action.DELETE_MAP_ASSET,
        asset: {_id: 'ma-1', createdBy: 'other', ownedByTeamId: 't-other'},
        linkedProjects: [{projectId: 'p-linked', ownedByTeamId: 't-other'}],
      })
    ).toBe(false);
  });

  it('computes coarse capabilities in O(teamRoles + projectRoles)', () => {
    const plain = makeUser({globalRoles: [Role.GENERAL_USER]});
    expect(computeUserCapabilities(plain)).toEqual({
      canCreateProjectInAnyTeam: false,
      canCreateTemplateInAnyTeam: false,
      canUploadMapLayerInAnyTeam: false,
      canUpdateSomeProject: false,
    });

    const teamMemberCreator = makeUser({
      teamRoles: [{resourceId: 't1', role: Role.TEAM_MEMBER_CREATOR}],
    });
    expect(computeUserCapabilities(teamMemberCreator)).toEqual({
      canCreateProjectInAnyTeam: true,
      canCreateTemplateInAnyTeam: false,
      canUploadMapLayerInAnyTeam: true,
      canUpdateSomeProject: false,
    });

    const teamManager = makeUser({
      teamRoles: [{resourceId: 't1', role: Role.TEAM_MANAGER}],
    });
    expect(computeUserCapabilities(teamManager)).toEqual({
      canCreateProjectInAnyTeam: true,
      canCreateTemplateInAnyTeam: true,
      canUploadMapLayerInAnyTeam: true,
      canUpdateSomeProject: true,
    });

    const superAdmin = makeUser({globalRoles: [Role.GENERAL_ADMIN]});
    expect(computeUserCapabilities(superAdmin)).toEqual({
      canCreateProjectInAnyTeam: true,
      canCreateTemplateInAnyTeam: true,
      canUploadMapLayerInAnyTeam: true,
      canUpdateSomeProject: true,
    });
  });

  it('evaluates offline record and invite permissions from effectiveRoles', () => {
    expect(
      resourceCanDo({
        effectiveRoles: [Role.PROJECT_GUEST],
        action: Action.CREATE_PROJECT_RECORD,
      })
    ).toBe(true);
    expect(
      resourceCanDo({
        effectiveRoles: undefined,
        action: Action.CREATE_PROJECT_RECORD,
      })
    ).toBe(false);

    expect(
      rolesCanReadProjectRecord({
        effectiveRoles: [Role.PROJECT_GUEST],
        recordCreatedBy: 'alice',
        actingUserId: 'alice',
      })
    ).toBe(true);
    expect(
      rolesCanReadProjectRecord({
        effectiveRoles: [Role.PROJECT_GUEST],
        recordCreatedBy: 'bob',
        actingUserId: 'alice',
      })
    ).toBe(false);
    expect(
      rolesCanEditProjectRecord({
        effectiveRoles: [Role.PROJECT_CONTRIBUTOR],
        recordCreatedBy: 'bob',
        actingUserId: 'alice',
      })
    ).toBe(true);
    expect(
      rolesCanDeleteProjectRecord({
        effectiveRoles: [Role.PROJECT_GUEST],
        recordCreatedBy: 'alice',
        actingUserId: 'alice',
      })
    ).toBe(true);
    expect(
      rolesCanDeleteProjectRecord({
        effectiveRoles: [Role.PROJECT_GUEST],
        recordCreatedBy: 'bob',
        actingUserId: 'alice',
      })
    ).toBe(false);

    expect(projectRolesGrantingInvite([Role.PROJECT_ADMIN])).toEqual(
      expect.arrayContaining([
        Role.PROJECT_GUEST,
        Role.PROJECT_CONTRIBUTOR,
        Role.PROJECT_MANAGER,
        Role.PROJECT_ADMIN,
      ])
    );
    expect(projectRolesGrantingInvite([Role.PROJECT_CONTRIBUTOR])).toEqual([]);
  });

  it('validates Mode 1 App Token and Mode 2 DB Token payload schemas', () => {
    const appPayload = appTokenPayloadSchema.parse({
      sub: 'alice',
      iss: 'faims',
      aud: APP_TOKEN_AUDIENCE,
      server: 'default',
      iat: 1700000000,
      exp: 1700000900,
    });
    expect(appPayload.aud).toBe(APP_TOKEN_AUDIENCE);

    expect(() =>
      appTokenPayloadSchema.parse({
        sub: 'alice',
        iss: 'faims',
        aud: DB_TOKEN_AUDIENCE,
        server: 'default',
      })
    ).toThrow();

    const dbPayload = dbTokenPayloadSchema.parse({
      sub: 'alice',
      iss: 'faims',
      aud: DB_TOKEN_AUDIENCE,
      '_couchdb.roles': ['p1||PROJECT_CONTRIBUTOR'],
      iat: 1700000000,
      exp: 1700000300,
    });
    expect(dbPayload['_couchdb.roles']).toEqual(['p1||PROJECT_CONTRIBUTOR']);

    const req = PostDbTokensInputSchema.parse({projectIds: ['p1', 'p2']});
    expect(req.projectIds).toEqual(['p1', 'p2']);

    const res = PostDbTokensResponseSchema.parse({
      tokens: {
        p1: {
          token: 'jwt-1',
          exp: 1700000300,
          effectiveRoles: [Role.PROJECT_CONTRIBUTOR],
        },
      },
      denied: {p2: 'forbidden'},
    });
    expect(res.denied.p2).toBe('forbidden');
  });
});
