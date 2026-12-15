// SPDX-License-Identifier: Apache-2.0

import {APP_TOKEN_AUDIENCE, APP_TOKEN_TYPE, Role} from '@faims3/data-model';
import {afterEach, describe, expect, it} from 'vitest';
import {
  parseToken,
  registerProjectRolesResolver,
  shouldDisplayRecordMinimalMetadata,
} from './users';

function makeAppJwt(overrides: Record<string, unknown> = {}): string {
  const payload: Record<string, unknown> = {
    sub: 'ada',
    exp: Math.floor(Date.now() / 1000) + 3600,
    server: 'https://conductor.example',
    aud: APP_TOKEN_AUDIENCE,
    ...overrides,
  };
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({alg: 'RS256', typ: APP_TOKEN_TYPE})}.${encode(payload)}.sig`;
}

describe('parseToken (Mode 1 App Token)', () => {
  it('extracts identity fields from an identity-only App Token', () => {
    const parsed = parseToken(makeAppJwt());
    expect(parsed.username).toBe('ada');
    expect(parsed.server).toBe('https://conductor.example');
    expect(parsed.impersonatingUserId).toBeUndefined();
  });

  it('preserves impersonatingUserId when present', () => {
    const parsed = parseToken(makeAppJwt({impersonatingUserId: 'grace'}));
    expect(parsed.username).toBe('ada');
    expect(parsed.impersonatingUserId).toBe('grace');
  });

  it('throws when required Mode 1 claims are missing', () => {
    expect(() => parseToken(makeAppJwt({server: undefined}))).toThrow();
  });
});

describe('shouldDisplayRecordMinimalMetadata', () => {
  afterEach(() => {
    registerProjectRolesResolver(() => undefined);
  });

  const makeMeta = (createdBy: string) => ({
    projectId: 'proj-1',
    recordId: 'rec-1',
    revisionId: 'rev-1',
    type: 'Site',
    created: new Date(0),
    createdBy,
    updated: new Date(0),
    updatedBy: createdBy,
    conflicts: false,
    deleted: false,
  });

  it('allows reading any record when effectiveRoles grants READ_ALL', () => {
    const token = parseToken(makeAppJwt({sub: 'ada'}));
    expect(
      shouldDisplayRecordMinimalMetadata({
        contents: token,
        projectId: 'proj-1',
        recordMetadata: makeMeta('someone-else'),
        effectiveRoles: [Role.PROJECT_ADMIN],
      })
    ).toBe(true);
  });

  it('restricts guests to their own records via resolver fallback', () => {
    const token = parseToken(makeAppJwt({sub: 'ada'}));
    registerProjectRolesResolver(id =>
      id === 'proj-1' ? [Role.PROJECT_GUEST] : undefined
    );
    expect(
      shouldDisplayRecordMinimalMetadata({
        contents: token,
        projectId: 'proj-1',
        recordMetadata: makeMeta('ada'),
      })
    ).toBe(true);
    expect(
      shouldDisplayRecordMinimalMetadata({
        contents: token,
        projectId: 'proj-1',
        recordMetadata: makeMeta('bob'),
      })
    ).toBe(false);
  });
});
