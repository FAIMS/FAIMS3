// SPDX-License-Identifier: Apache-2.0
import type {User} from '@/context/auth-provider';
import {Role, type UserCapabilities} from '@faims3/data-model';
import {describe, expect, it} from 'vitest';
import {userCanUpdateSomeProject} from './auth-hooks';

const EMPTY_CAPABILITIES: UserCapabilities = {
  canCreateProjectInAnyTeam: false,
  canCreateTemplateInAnyTeam: false,
  canUploadMapLayerInAnyTeam: false,
  canUpdateSomeProject: false,
};

function user(
  overrides: {
    globalRoles?: Role[];
    capabilities?: Partial<UserCapabilities>;
  } = {}
): User {
  return {
    token: 'token',
    refreshToken: 'refresh',
    user: {
      id: 'u',
      name: 'User',
      email: 'u@example.com',
      isVerified: true,
      globalRoles: overrides.globalRoles ?? [],
      capabilities: {
        ...EMPTY_CAPABILITIES,
        ...overrides.capabilities,
      },
    },
    decodedToken: {
      username: 'u',
      server: 'http://localhost',
      exp: 9e9,
    },
  };
}

describe('userCanUpdateSomeProject', () => {
  it('is true when /api/users/current reports canUpdateSomeProject (e.g. Super User or manager)', () => {
    expect(
      userCanUpdateSomeProject(
        user({
          globalRoles: [Role.GENERAL_ADMIN],
          capabilities: {canUpdateSomeProject: true},
        })
      )
    ).toBe(true);

    expect(
      userCanUpdateSomeProject(
        user({
          capabilities: {canUpdateSomeProject: true},
        })
      )
    ).toBe(true);
  });

  it('is false for a guest who cannot change any survey', () => {
    expect(
      userCanUpdateSomeProject(
        user({
          globalRoles: [Role.GENERAL_USER],
          capabilities: {canUpdateSomeProject: false},
        })
      )
    ).toBe(false);
  });

  it('is false when signed out', () => {
    expect(userCanUpdateSomeProject(null)).toBe(false);
  });
});
