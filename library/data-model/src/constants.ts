// SPDX-License-Identifier: Apache-2.0
export const ENCODING_SEPARATOR = '||';
export const COUCH_ADMIN_ROLE_NAME = '_admin';

// This is configurable, but it's fine to use the default
export const COUCHDB_ROLES_PATH = '_couchdb.roles';

/** JWT `typ` header for Mode 1 identity-only application tokens (API). */
export const APP_TOKEN_TYPE = 'faims-app+jwt';
/** JWT `typ` header for Mode 2 per-database scoped CouchDB tokens. */
export const DB_TOKEN_TYPE = 'faims-db+jwt';
/** JWT `aud` claim for Mode 1 application tokens. */
export const APP_TOKEN_AUDIENCE = 'faims:api';
/** JWT `aud` claim for Mode 2 per-database CouchDB tokens. */
export const DB_TOKEN_AUDIENCE = 'faims:couchdb';
/** Maximum number of project IDs accepted by a single POST /api/auth/db-tokens call. */
export const MAX_DB_TOKENS_PER_REQUEST = 100;
