# Per-Document Sync Access Control (`couch-auth-proxy`)

This document describes how FAIMS3 enforces per-document access control when
the offline field app replicates project data databases (`data-{projectId}`)
with CouchDB.

- Role and action definitions: [PermissionModel](../PermissionModel.md)
- Deployment and operations guide: [CouchAuthProxyDeployment](CouchAuthProxyDeployment.md)
- AWS CDK topology: [infrastructure/aws-cdk/README.md](../../../../../infrastructure/aws-cdk/README.md)

## Why a proxy sits in front of CouchDB

CouchDB's built-in `_security` object controls access only at the **database**
level: any user listed in `_security.members` can read every document in the
database over replication (`_changes`, `_bulk_get`, document GETs, and
attachments).

In FAIMS3, roles such as `PROJECT_GUEST` are granted
`READ_MY_PROJECT_RECORDS` — they must be able to sync their **own** records
offline without receiving records created by other users in the same project.
Meanwhile, roles such as `PROJECT_CONTRIBUTOR`, `PROJECT_ADMIN`, and
`GENERAL_ADMIN` hold `READ_ALL_PROJECT_RECORDS` and sync the full project
database.

To bridge this gap, public PouchDB ↔ CouchDB replication routes through
[`couch-auth-proxy`](https://github.com/PeterBaker0/couch-auth-proxy), a
reverse proxy that filters replication and read endpoints per document using
document-level ACL fields and database-level role grants (`dbacl`).

```text
App (PouchDB + JWT) ──COUCHDB_PUBLIC_URL──► couch-auth-proxy ──► CouchDB
Conductor (admin)   ──COUCHDB_INTERNAL_URL─────────────────────► CouchDB
```

- **Clients (PWA / mobile app)** replicate against `COUCHDB_PUBLIC_URL`
  (served by `couch-auth-proxy`) using a user JWT whose `_couchdb.roles` claim
  contains the user's FAIMS role tokens.
- **Conductor API** connects directly to CouchDB on `COUCHDB_INTERNAL_URL`
  using CouchDB admin credentials and enforces API-level record permissions in
  application code (`canReadRecord` / Records CRUD).
- **UI filtering** (`shouldDisplayRecord` in the app) is a UX convenience only
  and is not a security boundary.

## Access-control model

FAIMS3 owns **policy** (roles, actions, and which users/roles may access which
records). `couch-auth-proxy` owns the **sync filter** and the **ACL protocol**.

### 1. Database membership (`_security.members`)

`_security.members` answers _"may this user connect to `data-{projectId}` at
all?"_ FAIMS populates it with every Couch role that grants
`READ_MY_PROJECT_RECORDS` (including `PROJECT_GUEST`).

### 2. Per-document ACL fields (`acl:creator` and `acl:inherit`)

Every project data document carries proxy-recognised ACL fields written by
`@faims3/data-model`:

- **Record documents (`rec-*`)** set `acl:creator` to the creating user's
  username (via `recordAclFields` in
  `library/data-model/src/data_storage/dataDB/acl.ts`). This grants the creator
  read, write, and delete sync access to their own record.
- **Child documents (`frev-*` revisions, `avp-*` attribute-value pairs, and
  attachments)** set both `acl:creator` and `acl:inherit` (via
  `childAclFields`). `acl:inherit` is always set to the parent `rec-*` document
  ID so `couch-auth-proxy` inherits read/write/delete grants from the parent
  record. This ensures a record's creator continues to see revisions or edits
  made to their record by a contributor.

These namespaced `acl:*` fields are distinct from existing FAIMS domain fields:

| Field                          | Owner / Purpose                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `created_by`                   | FAIMS audit field used by `_design/permissions` for write/delete checks                                 |
| `acl:creator`                  | `couch-auth-proxy` document owner (read/write/delete sync access)                                       |
| `acl:inherit`                  | `couch-auth-proxy` document ID to inherit grants from (always the parent `rec-*` ID on child documents) |
| `acl:rwd` / `acl:rw` / `acl:r` | Optional `couch-auth-proxy` explicit grant arrays (not written by FAIMS)                                |
| `parents`                      | Revision DAG ancestor IDs (unrelated to ACLs)                                                           |
| `relationship.parent`          | Form linked-record relationship (unrelated to ACLs)                                                     |

If a legacy document has no `acl:creator` (or explicit `acl:r*` grant),
`couch-auth-proxy` defaults it to member-readable (`r-*`). FAIMS configures the
proxy with `ACL_REQUIRE_CREATOR=true` so non-admin clients cannot create new
documents without `acl:creator`, and DATA migration v2→v3 populates ACL fields
on existing documents (using the synthetic `ACL_ORPHAN_CREATOR` sentinel
`__faims_acl_orphan__` when a legacy document lacks `created_by`, keeping it
hidden from guests while still accessible to all-record roles via `dbacl`).

### 3. Project-wide grants (`_design/acl.dbacl`)

Users with `*_ALL_PROJECT_RECORDS` actions need sync access to every document
in the project database, not just documents they created. FAIMS computes a
`dbacl` object from the RBAC model (`buildDbAclOverlay` in
`library/data-model/src/data_storage/dataDB/acl.ts`) and patches it onto
`_design/acl`:

| `dbacl` key | Sync capability                                  | Derived from FAIMS `Action`  |
| ----------- | ------------------------------------------------ | ---------------------------- |
| `_r`        | Read any document, attachment, or `_changes` row | `READ_ALL_PROJECT_RECORDS`   |
| `_w`        | Write or update any document                     | `EDIT_ALL_PROJECT_RECORDS`   |
| `_d`        | Delete any document                              | `DELETE_ALL_PROJECT_RECORDS` |

Because `couch-auth-proxy` treats bare grant strings as usernames (`u-…`),
FAIMS prefixes role tokens with `r-` via `toProxyRoleGrant`. Guest / my-only
roles are intentionally excluded from `dbacl`.

`GENERAL_ADMIN` is a JWT/CouchDB role rather than CouchDB's `_admin`
superuser; it receives full sync access through `dbacl` tokens produced by
`necessaryActionToCouchRoleList`.

### Mapping FAIMS actions to enforcement

| FAIMS `Action`               | Sync / CouchDB enforcement                                            |
| ---------------------------- | --------------------------------------------------------------------- |
| `READ_MY_PROJECT_RECORDS`    | Document `acl:creator` / `acl:inherit` filtered by `couch-auth-proxy` |
| `READ_ALL_PROJECT_RECORDS`   | `_design/acl` `dbacl._r` (patched by FAIMS)                           |
| `EDIT_MY_PROJECT_RECORDS`    | `acl:creator` write + `_design/permissions`                           |
| `EDIT_ALL_PROJECT_RECORDS`   | `dbacl._w` + `_design/permissions`                                    |
| `DELETE_MY_PROJECT_RECORDS`  | `acl:creator` delete + `_design/permissions`                          |
| `DELETE_ALL_PROJECT_RECORDS` | `dbacl._d` + `_design/permissions`                                    |

## Ownership and `validate_doc_update` layering

CouchDB executes `validate_doc_update` from **every** design document on a
write; if any function throws, the write is rejected. FAIMS splits validation
across three design documents so the standalone `couch-auth-proxy` project
never embeds FAIMS-specific field names, and FAIMS never vendors proxy map or
validation code:

```text
Write to data-{projectId}
  ├─ _design/acl              (couch-auth-proxy)  ACL field integrity + require acl:creator
  ├─ _design/faims_acl_shape  (FAIMS)             if record_id is set, acl:inherit === record_id
  └─ _design/permissions      (FAIMS)             my/all edit and delete checks on created_by
```

| Design document                             | Owner              | Responsibility                                                                                                                                                                                         |
| ------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `_design/acl` (map + `validate_doc_update`) | `couch-auth-proxy` | Indexes document ACLs (`views.acl`) and prevents clients from forging or mutating `acl:*` fields. With `ACL_REQUIRE_CREATOR=true`, rejects non-admin creates that omit `acl:creator`.                  |
| `_design/acl.dbacl`                         | FAIMS              | Project-scoped `*_ALL_PROJECT_RECORDS` grant lists. Patched onto the proxy's `_design/acl` document by `ensureDataDbAclOverlay` without altering the proxy's map, `validate_doc_update`, or `version`. |
| `_design/faims_acl_shape`                   | FAIMS              | Enforces that for non-admin writes, any document carrying `record_id` sets `acl:inherit === record_id` (`library/data-model/src/data_storage/dataDB/faimsAclShape.ts`).                                |
| `_design/permissions`                       | FAIMS              | Enforces my/all write and delete permissions against `created_by` and project roles, plus attachment content-type checks.                                                                              |

Pin the `couch-auth-proxy` container image version in `docker-compose.yml` and
AWS CDK (`infrastructure/aws-cdk/lib/config.ts`); the image is the single
source of truth for `_design/acl`'s map and validation code.

## Installing `_design/acl` and "warming" the proxy

`couch-auth-proxy` does not hard-code FAIMS database names; instead it installs
(or upgrades) `_design/acl` on matching databases (`ACL_DB_INCLUDE=/^data-/`,
`ACL_AUTO_INSTALL=true`) in two situations:

1. **At proxy boot (preload):** With `COUCH_PRELOAD_DB_INCLUDE=/^data-/`, the
   proxy queries `/_all_dbs` on startup and installs/migrates `_design/acl` on
   every existing project data database while preserving any existing `dbacl`.
2. **Lazily on first proxy request:** When a new `data-{projectId}` database is
   created after the proxy is already running, the proxy does not know about it
   until an HTTP request for that database arrives through the proxy.

Because Conductor normally talks to CouchDB directly on
`COUCHDB_INTERNAL_URL`, creating a project or running migrations bypasses the
proxy and never triggers lazy installation on its own.

**Warming** the proxy (`warmCouchAuthProxyAclDesignDoc` in
`api/src/couchdb/couchAuthProxyAcl.ts`) solves this: Conductor sends an
authenticated admin `GET {COUCHDB_PUBLIC_URL}/data-{projectId}` through the
proxy so the proxy runs its `ensureDb` → `ensureAclDdoc` path and creates
`_design/acl`. Conductor then calls `ensureDataDbAclOverlay` to patch `dbacl`
and ensure `_design/faims_acl_shape`.

| Lifecycle event                          | What runs                                                                                                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proxy startup                            | Preloads `/^data-/` databases from `/_all_dbs` (`COUCH_PRELOAD_DB_INCLUDE`) and ensures `_design/acl`                                                       |
| New project / Conductor startup init     | `initDataDB` installs FAIMS design docs (`permissions`, indexes, `faims_acl_shape`); Conductor warms the proxy via `COUCHDB_PUBLIC_URL` and patches `dbacl` |
| DATA migration v2→v3                     | Populates `acl:creator`/`acl:inherit` on legacy docs, ensures `_design/faims_acl_shape`, and patches `dbacl` if `_design/acl` is already present            |
| `repair-data-db-acl --check` / `--write` | Verifies (or warms and repairs) `_design/acl` + `dbacl` + `_design/faims_acl_shape` across all `data-*` databases                                           |

If `_design/acl` is still missing after warming, FAIMS returns
`missing_proxy_ddoc` rather than synthesising a local copy of the proxy design
document.

## Running without the proxy (optional mode)

`couch-auth-proxy` is optional and controlled by:

- **`COUCH_AUTH_PROXY_ENABLED`** in `api/.env` (`true` by default in local dev;
  set `false` and point `COUCHDB_PUBLIC_URL` at CouchDB to bypass the proxy).
- **`aws.couchAuthProxy.enabled`** in AWS CDK `aws.json` (defaults to `false`).

When disabled:

- Public sync (`COUCHDB_PUBLIC_URL`) talks directly to CouchDB, so guests have
  database-level read access on replication (API and UI filtering still apply).
- Conductor skips proxy warming (`warmCouchAuthProxyAclDesignDoc` is a no-op)
  and does not fail when `_design/acl` is absent.
- FAIMS still writes `acl:creator` / `acl:inherit` on documents, installs
  `_design/faims_acl_shape`, and runs DATA v2→v3 migrations so the proxy can be
  enabled later without data rework.

## Read-schema compatibility

Zod schemas and TypeScript types in `@faims3/data-model` keep `acl:creator`
and `acl:inherit` **optional on read** even though all write paths always set
them. This allows the app to parse documents already cached in a device's local
IndexedDB (or pre-migration fixtures) without throwing schema validation errors.
