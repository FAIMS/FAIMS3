// SPDX-License-Identifier: Apache-2.0
import type {User} from '@/context/auth-provider';
import {
  Role,
  type AppTokenContents,
  type ExistingMapAsset,
} from '@faims3/data-model';
import {describe, expect, it} from 'vitest';
import {
  canDeleteMapAsset,
  canMutateMapAsset,
  canReplaceMapAsset,
  canUpdateMapAssetDetails,
} from './map-layer-permissions';

const teamId = 'team-1';
type AssetWithRoles = ExistingMapAsset & {effectiveRoles?: Role[]};

function makeAsset(effectiveRoles?: Role[]): AssetWithRoles {
  return {
    _id: 'asset-1',
    createdBy: 'owner',
    ownedByTeamId: teamId,
    effectiveRoles,
  } as AssetWithRoles;
}

function user(
  username: string,
  extras: Partial<AppTokenContents> = {}
): User {
  return {
    user: {
      id: username,
      name: username,
      email: `${username}@example.com`,
      isVerified: true,
      globalRoles: [Role.GENERAL_USER],
      capabilities: {
        canCreateProjectInAnyTeam: false,
        canCreateTemplateInAnyTeam: false,
        canUploadMapLayerInAnyTeam: false,
        canUpdateSomeProject: false,
      },
    },
    token: 't',
    refreshToken: 'r',
    decodedToken: {
      username,
      server: 'http://localhost',
      exp: 9e9,
      ...extras,
    },
  };
}

describe('map layer permission wrappers', () => {
  it('denies access when the session has no decoded token or username', () => {
    const asset = makeAsset([Role.GENERAL_ADMIN]);
    const signedOut: User = {
      user: {} as User['user'],
      token: 't',
      refreshToken: 'r',
      decodedToken: null,
    };
    expect(canMutateMapAsset(signedOut, asset)).toBe(false);
    expect(canUpdateMapAssetDetails(signedOut, asset)).toBe(false);

    const noUsername = user('owner', {username: ''});
    expect(canDeleteMapAsset(noUsername, asset)).toBe(false);
    expect(canReplaceMapAsset(noUsername, asset)).toBe(false);
  });

  it('lets a creator (effectiveRole MAP_ASSET_ADMIN) mutate a team-owned layer', () => {
    const owner = user('owner');
    const asset = makeAsset([Role.MAP_ASSET_ADMIN]);
    expect(canUpdateMapAssetDetails(owner, asset)).toBe(true);
    expect(canReplaceMapAsset(owner, asset)).toBe(true);
    expect(canDeleteMapAsset(owner, asset)).toBe(true);
    expect(canMutateMapAsset(owner, asset)).toBe(true);
  });

  it("does not let a team member (MAP_ASSET_GUEST) mutate someone else's layer", () => {
    const member = user('other');
    const asset = makeAsset([Role.MAP_ASSET_GUEST]);
    expect(canUpdateMapAssetDetails(member, asset)).toBe(false);
    expect(canReplaceMapAsset(member, asset)).toBe(false);
    expect(canDeleteMapAsset(member, asset)).toBe(false);
    expect(canMutateMapAsset(member, asset)).toBe(false);
  });

  it("lets a team manager (MAP_ASSET_MANAGER) rename or replace but not delete another member's layer", () => {
    const manager = user('manager');
    const asset = makeAsset([Role.MAP_ASSET_MANAGER]);
    expect(canUpdateMapAssetDetails(manager, asset)).toBe(true);
    expect(canReplaceMapAsset(manager, asset)).toBe(true);
    expect(canDeleteMapAsset(manager, asset)).toBe(false);
    expect(canMutateMapAsset(manager, asset)).toBe(true);
  });
});
