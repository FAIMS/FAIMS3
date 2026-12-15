// SPDX-License-Identifier: Apache-2.0
// =======================================
// Zod schemas for encoded token structure
// =======================================

import {z} from 'zod';
import {
  APP_TOKEN_AUDIENCE,
  COUCHDB_ROLES_PATH,
  DB_TOKEN_AUDIENCE,
} from '../constants';
import {Role} from './model';

/** Coarse capability flags returned by GET /api/users/current. */
export const UserCapabilitiesSchema = z.object({
  canCreateProjectInAnyTeam: z.boolean(),
  canCreateTemplateInAnyTeam: z.boolean(),
  canUploadMapLayerInAnyTeam: z.boolean(),
  canUpdateSomeProject: z.boolean(),
});
export type UserCapabilities = z.infer<typeof UserCapabilitiesSchema>;

/** Mode 1 Application Token (API-only, identity-only JWT payload). */
export const appTokenPayloadSchema = z.object({
  server: z.string().min(1),
  aud: z.literal(APP_TOKEN_AUDIENCE).optional(),
  impersonatingUserId: z.string().optional(),
});
export type AppTokenPayload = z.infer<typeof appTokenPayloadSchema>;

/** Decoded Mode 1 Application Token held by `web` and `app`. */
export interface AppTokenContents {
  username: string;
  server: string;
  exp: number;
  impersonatingUserId?: string;
}

/** Mode 2 Per-DB Scoped Token (CouchDB-only JWT payload). */
export const dbTokenPayloadSchema = z.object({
  [COUCHDB_ROLES_PATH]: z.array(z.string()),
  aud: z.literal(DB_TOKEN_AUDIENCE).optional(),
  impersonatingUserId: z.string().optional(),
});
export type DbTokenPayload = z.infer<typeof dbTokenPayloadSchema>;

// Input schema for the raw TokenStructure (legacy full-permissions JWT)
export const tokenPermissionsSchema = z.object({
  // Encoded resource roles OR global roles available to couch
  // functions. Here we include roles that CouchDB needs for authorization.
  [COUCHDB_ROLES_PATH]: z.array(z.string()),
  // These are roles which apply to specific resources (encoded as above) - NOT
  // visible in couch. NOTE: TEAMS and other associative roles are drilled into
  // this resource roles list
  resourceRoles: z.array(z.string()),
  // These are roles that apply generally - not resource specific - they may
  // imply resources specific actions but for all resources of that type -
  // NOT visible in couch
  globalRoles: z.array(z.string()),
});
export type TokenPermissions = z.infer<typeof tokenPermissionsSchema>;

export const tokenPayloadSchema = z
  .object({
    // The name of the user - this is the full display name
    name: z.string(),
    // The server which generated this token - this is the URL
    server: z.string(),
    // username
    username: z.string(),
    // Present only for impersonation sessions: the user id of the admin who
    // initiated the impersonation. Used for auditing.
    impersonatingUserId: z.string().optional(),
    // Optional this release so tokens without the claim still parse. Absent
    // means false (no local password login). Flip to required later.
    hasLocalProfile: z.boolean().optional(),
  })
  .merge(tokenPermissionsSchema);
export type TokenPayload = z.infer<typeof tokenPayloadSchema>;

export interface TokenContents extends DecodedTokenPermissions {
  // First/last name
  name?: string;
  // Username (i.e. email)
  username: string;
  // Server generating
  server: string;
  // This is required now - all tokens must have an expiry
  exp: number;
  // Present only for impersonation sessions: the user id of the admin who
  // initiated the impersonation. Used for auditing.
  impersonatingUserId?: string;
  // Optional this release; absent means false. Flip to required later.
  hasLocalProfile?: boolean;
}

// =======================================
// Zod schemas for decoded token structure
// =======================================

// Schema for a decoded resource role
export const resourceRoleSchema = z.object({
  resourceId: z.string().min(1),
  role: z.nativeEnum(Role),
});
export type ResourceRole = z.infer<typeof resourceRoleSchema>;

// Schema for a global role
export const globalRoleSchema = z.nativeEnum(Role);

// Complete decoded token structure
export const decodedTokenSchema = z.object({
  resourceRoles: z.array(resourceRoleSchema),
  globalRoles: z.array(globalRoleSchema),
});

// Export the type for the decoded token
export type DecodedTokenPermissions = z.infer<typeof decodedTokenSchema>;
