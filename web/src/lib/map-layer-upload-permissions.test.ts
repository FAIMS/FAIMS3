// SPDX-License-Identifier: Apache-2.0
import type {User} from '@/context/auth-provider';
import {userCanUploadMapLayer} from '@/hooks/auth-hooks';
import {Role, type UserCapabilities} from '@faims3/data-model';
import {describe, expect, it} from 'vitest';

const EMPTY_CAPABILITIES: UserCapabilities = {
  canCreateProjectInAnyTeam: false,
  canCreateTemplateInAnyTeam: false,
  canUploadMapLayerInAnyTeam: false,
  canUpdateSomeProject: false,
};

function user(
  username: string,
  extras: {
    globalRoles?: Role[];
    capabilities?: Partial<UserCapabilities>;
  } = {}
): User {
  return {
    user: {
      id: username,
      name: username,
      email: `${username}@example.com`,
      isVerified: true,
      globalRoles: extras.globalRoles ?? [Role.GENERAL_USER],
      capabilities: {
        ...EMPTY_CAPABILITIES,
        ...extras.capabilities,
      },
    },
    token: 't',
    refreshToken: 'r',
    decodedToken: {
      username,
      server: 'http://localhost',
      exp: 9e9,
    },
  };
}

describe('userCanUploadMapLayer', () => {
  it('denies a signed-out session', () => {
    expect(userCanUploadMapLayer(null)).toBe(false);

    const signedOut: User = {
      user: {} as User['user'],
      token: 't',
      refreshToken: 'r',
      decodedToken: null,
    };
    expect(userCanUploadMapLayer(signedOut)).toBe(false);
  });

  it('allows a Super User CREATE_MAP_ASSET_OUTSIDE_TEAM role', () => {
    expect(
      userCanUploadMapLayer(
        user('admin', {
          globalRoles: [Role.GENERAL_USER, Role.GENERAL_ADMIN],
        })
      )
    ).toBe(true);
  });

  it('does not let a content creator upload outside a team', () => {
    expect(
      userCanUploadMapLayer(
        user('creator', {
          globalRoles: [Role.GENERAL_USER, Role.GENERAL_CREATOR],
        })
      )
    ).toBe(false);
  });

  it('allows a team-only CREATE_MAP_ASSET_IN_TEAM capability', () => {
    expect(
      userCanUploadMapLayer(
        user('team-creator', {
          capabilities: {canUploadMapLayerInAnyTeam: true},
        })
      )
    ).toBe(true);
  });

  it('denies a user with neither create action', () => {
    expect(userCanUploadMapLayer(user('member'))).toBe(false);
  });
});
