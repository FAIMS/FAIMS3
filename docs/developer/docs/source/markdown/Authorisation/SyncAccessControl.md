# Per-Document Sync Access Control (`couch-auth-proxy`)

This document describes how FAIMS3 enforces per-document access control when
the offline field app replicates project data databases (`data-{projectId}`)
with CouchDB.

- Role and action definitions: [PermissionModel](../PermissionModel.md)
- Deployment and operations guide: [CouchAuthProxyDeployment](CouchAuthProxyDeployment.md)
- AWS CDK topology: [infrastructure/aws-cdk/README.md](../../../../../../infrastructure/aws-cdk/README.md)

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
[`couch-auth-proxy`](https://github.com/PeterBaker0/couch-auth-proxy) (v2.1+),
a reverse proxy that filters replication and read endpoints per document using
configurable document-level ACL fields and database-level role grants (`dbacl`).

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

### 2. Per-document ACL fields (`created_by` and `record_id`)

`couch-auth-proxy` v2.1+ allows configuring the document field names used for
ACL ownership and inheritance via `ACL_FIELD_ID_*` environment variables. FAIMS
maps those directly onto the fields every project data document already carries:

- `ACL_FIELD_ID_CREATOR=created_by`
- `ACL_FIELD_ID_INHERIT=record_id`

Because every FAIMS record and child document already stores `created_by` (and
every child document already stores `record_id`), **no extra per-document ACL
fields and no DATA document migrations are required**:

- **Record documents (`rec-*`)** carry `created_by` (and must **not** set
  `record_id`). This grants the creator read, write, and delete sync access to
  their own record.
- **Child documents (`frev-*` revisions, `avp-*` attribute-value pairs, and
  `att-*` attachments)** carry both `created_by` and `record_id`. `record_id`
  always points to the parent `rec-*` document ID so `couch-auth-proxy`
  inherits read/write/delete grants from the parent record. This ensures a
  record's creator continues to see revisions or edits made to their record by
  a contributor.

| Field                          | Owner / Purpose                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `created_by`                   | FAIMS creator field — also wired as `ACL_FIELD_ID_CREATOR` for `couch-auth-proxy` r/w/d sync ownership             |
| `record_id`                    | Parent `rec-*` ID on child documents — also wired as `ACL_FIELD_ID_INHERIT` for proxy grant inheritance            |
| `acl:rwd` / `acl:rw` / `acl:r` | Optional `couch-auth-proxy` explicit grant arrays — **forbidden** on non-admin writes by `_design/faims_acl_shape` |
| `parents`                      | Revision DAG ancestor IDs (unrelated to ACLs)                                                                      |
| `relationship.parent`          | Form linked-record relationship (unrelated to ACLs)                                                                |

If a document has no creator field (or explicit `acl:r*` grant),
`couch-auth-proxy` defaults it to member-readable (`r-*`). FAIMS configures the
proxy with `ACL_REQUIRE_CREATOR=true` and installs `_design/faims_acl_shape` so
non-admin clients cannot create documents without `created_by`, cannot strip or
mutate `created_by` or `record_id`, and cannot inject explicit `acl:r*` grants.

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

| FAIMS `Action`               | Sync / CouchDB enforcement                                         |
| ---------------------------- | ------------------------------------------------------------------ |
| `READ_MY_PROJECT_RECORDS`    | Document `created_by` / `record_id` filtered by `couch-auth-proxy` |
| `READ_ALL_PROJECT_RECORDS`   | `_design/acl` `dbacl._r` (patched by FAIMS)                        |
| `EDIT_MY_PROJECT_RECORDS`    | `created_by` write + `_design/permissions`                         |
| `EDIT_ALL_PROJECT_RECORDS`   | `dbacl._w` + `_design/permissions`                                 |
| `DELETE_MY_PROJECT_RECORDS`  | `created_by` delete + `_design/permissions`                        |
| `DELETE_ALL_PROJECT_RECORDS` | `dbacl._d` + `_design/permissions`                                 |

## Ownership and `validate_doc_update` layering

CouchDB executes `validate_doc_update` from **every** design document on a
write; if any function throws, the write is rejected. FAIMS splits validation
across three design documents so the standalone `couch-auth-proxy` project
never embeds FAIMS document-type semantics, and FAIMS never vendors proxy map
or validation code:

```text
Write to data-{projectId}
  ├─ _design/acl              (couch-auth-proxy)  ACL field integrity + require created_by on create
  ├─ _design/faims_acl_shape  (FAIMS)             created_by & record_id presence/immutability/shape + forbid acl:r*
  └─ _design/permissions      (FAIMS)             my/all edit and delete checks on created_by
```

| Design document                             | Owner              | Responsibility                                                                                                                                                                                                                                                                               |
| ------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_design/acl` (map + `validate_doc_update`) | `couch-auth-proxy` | Indexes document ACLs (`views.acl`) using `ACL_FIELD_ID_CREATOR=created_by` and `ACL_FIELD_ID_INHERIT=record_id`. With `ACL_REQUIRE_CREATOR=true`, rejects non-admin creates that omit or forge `created_by`.                                                                                |
| `_design/acl.dbacl`                         | FAIMS              | Project-scoped `*_ALL_PROJECT_RECORDS` grant lists. Patched onto the proxy's `_design/acl` document by `ensureDataDbAclOverlay` without altering the proxy's map, `validate_doc_update`, or `version`.                                                                                       |
| `_design/faims_acl_shape`                   | FAIMS              | Enforces non-admin integrity of `created_by` (non-empty, immutable), `record_id` (absent on records, non-empty/non-self/non-design on child docs, immutable on update, unambiguous doc type), and forbids explicit `acl:r*` (`library/data-model/src/data_storage/dataDB/faimsAclShape.ts`). |
| `_design/permissions`                       | FAIMS              | Enforces my/all write and delete permissions against `created_by` and project roles, plus attachment content-type checks.                                                                                                                                                                    |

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
`COUCHDB_INTERNAL_URL`, creating a project or running startup init bypasses the
proxy and never triggers lazy installation on its own.

**Warming** the proxy (`warmCouchAuthProxyAclDesignDoc` in
`api/src/couchdb/couchAuthProxyAcl.ts`) solves this: Conductor sends an
authenticated admin `GET {COUCH_AUTH_PROXY_INTERNAL_URL || COUCHDB_PUBLIC_URL}/data-{projectId}`
through the proxy so the proxy runs its `ensureDb` → `ensureAclDdoc` path and
creates `_design/acl`. Conductor then calls `ensureDataDbAclOverlay` to patch
`dbacl` and ensure `_design/faims_acl_shape`.

`COUCH_AUTH_PROXY_INTERNAL_URL` is optional and defaults to `COUCHDB_PUBLIC_URL`.
Set it whenever Conductor runs inside a container or VPC where `COUCHDB_PUBLIC_URL`
is browser-facing (for example `http://couch-auth-proxy:8000` in Docker Compose
`--all` mode while browsers keep `http://localhost:5985`, or the VPC-private
Cloud Map URL `http://couch-auth-proxy.proxy.internal.<baseDomain>:8000` on AWS
CDK to avoid hairpinning through the public ALB).

| Lifecycle event                          | What runs                                                                                                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Proxy startup                            | Preloads `/^data-/` databases from `/_all_dbs` (`COUCH_PRELOAD_DB_INCLUDE`) and ensures `_design/acl`                                                                                                                                |
| New project / Conductor startup init     | `initDataDB` installs FAIMS design docs (`permissions`, indexes, `faims_acl_shape` via `DB_SETUP_VERSIONS.DATA.design`); Conductor warms the proxy via `COUCH_AUTH_PROXY_INTERNAL_URL` (or `COUCHDB_PUBLIC_URL`) and patches `dbacl` |
| `repair-data-db-acl --check` / `--write` | Verifies (or warms and repairs) `_design/acl` + `dbacl` + `_design/faims_acl_shape` across all `data-*` databases                                                                                                                    |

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
- FAIMS still installs `_design/faims_acl_shape` so `created_by` / `record_id`
  integrity is continuously enforced and the proxy can be enabled later with
  no data migration.
