// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: users.ts
 * Description:
 *   This contains the user/visibility control subsystem, and management/storage
 *   of Mode 1 Application tokens. This does not do access control (as that must
 *   be handled by Conductor/CouchDB) but instead tries to avoid exposing
 *   information to keep users on the happy path of not seeing access denied, or
 *   at least in ways the GUI can meaningfully handle.
 */

import {decodeJwt} from 'jose';

import {
  APP_TOKEN_AUDIENCE,
  AppTokenContents,
  appTokenPayloadSchema,
  MinimalRecordMetadata,
  RecordMetadata,
  Role,
  rolesCanReadProjectRecord,
  TokenContents,
} from '@faims3/data-model';
import {config} from './buildconfig';

type ProjectRolesResolver = (projectId: string) => Role[] | undefined;

let resolveProjectRoles: ProjectRolesResolver | undefined;

/**
 * Registers a callback that looks up the active user's persisted
 * `effectiveRoles` for a project from Redux state. Used by
 * {@link shouldDisplayRecord} when invoked through `@faims3/data-model`'s
 * `registerClient` callback (which does not receive `effectiveRoles` directly).
 */
export function registerProjectRolesResolver(
  resolver: ProjectRolesResolver
): void {
  resolveProjectRoles = resolver;
}

/**
 * Decodes a Mode 1 Application JWT ready for use in app.
 *
 * NOTE: This does not verify the signature or check expiry. Decodes the token
 * and validates its Mode 1 claims into {@link AppTokenContents}.
 *
 * NOTE: If `config.ignoreTokenExp = true`, then `exp` is spoofed one year ahead.
 *
 * @param token The raw JWT
 * @returns The parsed token as an AppTokenContents object
 */
export function parseToken(token: string): AppTokenContents {
  const raw = decodeJwt(token);
  const payload = appTokenPayloadSchema.parse(raw);

  if (payload.aud !== undefined && payload.aud !== APP_TOKEN_AUDIENCE) {
    throw new Error(`Unexpected token audience: ${payload.aud}`);
  }

  const username = raw.sub ?? undefined;

  // Either interpret exp from the JWT or if the backwards compatibility build
  // flag is used, will spoof an expiry one year from now.
  let exp: number | undefined = undefined;
  if (config.ignoreTokenExp) {
    // a year from now
    exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 365;
  } else {
    exp = raw.exp;
  }

  // These are all required
  if (!exp) {
    console.error('Cannot accept a JWT which has no exp field defined.');
    throw new Error('Cannot accept a JWT which has no exp field defined.');
  }
  if (!payload.server) {
    throw Error('Server not specified in token');
  }
  if (username === undefined) {
    throw Error('Username not specified in token');
  }

  return {
    username,
    server: payload.server,
    exp,
    ...(payload.impersonatingUserId
      ? {impersonatingUserId: payload.impersonatingUserId}
      : {}),
  };
}

export async function shouldDisplayRecord({
  contents,
  recordMetadata: record_metadata,
  projectId,
  effectiveRoles,
}: {
  contents: AppTokenContents | TokenContents;
  projectId: string;
  recordMetadata: RecordMetadata;
  effectiveRoles?: Role[];
}): Promise<boolean> {
  const roles = effectiveRoles ?? resolveProjectRoles?.(projectId);
  return rolesCanReadProjectRecord({
    effectiveRoles: roles,
    recordCreatedBy: record_metadata.created_by,
    actingUserId: contents.username,
  });
}

export function shouldDisplayRecordMinimalMetadata({
  contents,
  recordMetadata,
  projectId,
  effectiveRoles,
}: {
  contents: AppTokenContents | TokenContents;
  projectId: string;
  recordMetadata: MinimalRecordMetadata;
  effectiveRoles?: Role[];
}): boolean {
  const roles = effectiveRoles ?? resolveProjectRoles?.(projectId);
  return rolesCanReadProjectRecord({
    effectiveRoles: roles,
    recordCreatedBy: recordMetadata.createdBy,
    actingUserId: contents.username,
  });
}
