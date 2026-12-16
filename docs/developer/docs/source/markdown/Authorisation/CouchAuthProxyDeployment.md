# Deploying and Operating `couch-auth-proxy`

Operational guide for running
[`couch-auth-proxy`](https://github.com/PeterBaker0/couch-auth-proxy) in front
of CouchDB to enforce per-document sync access control.

- Architecture and security model: [SyncAccessControl](SyncAccessControl.md)
- RBAC overview: [PermissionModel](../PermissionModel.md)
- AWS CDK infrastructure: [infrastructure/aws-cdk/README.md](../../../../../infrastructure/aws-cdk/README.md)

---

## Environments

### Local development (`docker-compose.yml`)

The local stack wires CouchDB and `couch-auth-proxy` together by default:

1. `couchdb` listens on host port `COUCHDB_EXTERNAL_PORT` (default **5984**).
2. `couch-auth-proxy` listens on `COUCH_AUTH_PROXY_EXTERNAL_PORT` (default
   **5985**), pinned to **`ghcr.io/peterbaker0/couch-auth-proxy:2.0.0`** (matching
   AWS CDK).
3. `api/.env` sets:
   - `COUCH_AUTH_PROXY_ENABLED=true`
   - `COUCHDB_INTERNAL_URL=http://localhost:5984`
   - `COUCHDB_PUBLIC_URL=http://localhost:5985`

`./localdev.sh` starts both services and waits for
`/_couch-auth-proxy/health` before running migrations and dev servers.

To run locally **without** the proxy: stop the `couch-auth-proxy` container,
set `COUCH_AUTH_PROXY_ENABLED=false`, and set
`COUCHDB_PUBLIC_URL=http://localhost:5984`. FAIMS continues writing
`acl:creator` / `acl:inherit` fields and running DATA migrations, but Conductor
will not attempt to warm the proxy.

> **Testing note (browser cookies):** When manually testing guest isolation in
> a browser, make sure you are not simultaneously logged into Fauxton
> (`/_utils`) as the CouchDB admin in the same browser session. CouchDB
> `AuthSession` cookies can override token auth on localhost and make a guest
> appear to have admin access. Use a private/incognito window for manual guest
> tests.

### Production on AWS (CDK)

In AWS CDK, `couch-auth-proxy` is controlled by `aws.couchAuthProxy.enabled`
in `aws.json` (default **`false`**). See
[infrastructure/aws-cdk/README.md](../../../../../infrastructure/aws-cdk/README.md)
and [DeployingAWSStack](../DeployingAWSStack.md).

| `couchAuthProxy.enabled` | Public ALB `couch.*`             | Conductor environment                                                                                                                                     |
| ------------------------ | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `false` (default)        | → CouchDB EC2                    | `COUCH_AUTH_PROXY_ENABLED=false`, `COUCHDB_PUBLIC_URL=https://couch.<base>`, `COUCHDB_INTERNAL_URL=http://couchdb.internal.<base>:5984`                   |
| `true`                   | → `couch-auth-proxy` ECS Fargate | `COUCH_AUTH_PROXY_ENABLED=true`, `COUCHDB_PUBLIC_URL=https://couch.<base>`, `COUCHDB_INTERNAL_URL=http://couchdb.internal.<base>:5984` (VPC-only CouchDB) |

When enabled, CouchDB `:5984` is detached from the public ALB and reachable
only from the Conductor, worker, and proxy security groups. Laptop operational
scripts (such as `migrate-with-keys`) must tunnel to CouchDB via
`infrastructure/aws-cdk/scripts/ssmCouchTunnel.sh`.

### Production on DigitalOcean or custom infrastructure

To deploy `couch-auth-proxy` outside AWS CDK:

1. Run `ghcr.io/peterbaker0/couch-auth-proxy:2.0.0` (match the version pinned
   in `docker-compose.yml` and AWS CDK).
2. Configure the required proxy environment variables:

   ```bash
   COUCH_URL=<internal CouchDB URL>
   COUCH_ADMIN_USER=...
   COUCH_ADMIN_PASSWORD=...
   ACL_DB_INCLUDE=/^data-/
   ACL_ROUTE_INCLUDE=pouch-sync,session,root
   ACL_AUTO_INSTALL=true
   ACL_REQUIRE_CREATOR=true
   COUCH_PRELOAD_DB_INCLUDE=/^data-/
   AUTH_RESOLVE_VIA_COUCH_SESSION=true
   CORS_ORIGINS=<app origin(s)>
   ```

3. Route the public CouchDB hostname / load balancer to **`couch-auth-proxy`**
   only — never directly to CouchDB.
4. Restrict CouchDB firewall / security group rules so only Conductor, workers,
   and `couch-auth-proxy` can reach port `5984`.
5. Configure Conductor:
   - `COUCH_AUTH_PROXY_ENABLED=true`
   - `COUCHDB_INTERNAL_URL` → internal CouchDB URL (admin Basic auth)
   - `COUCHDB_PUBLIC_URL` → public proxy base URL (**no trailing slash**)

---

## Verifying ACL health and operations

### Health and overlay checks

```bash
# Proxy health endpoint (expect HTTP 200)
curl -f "$COUCHDB_PUBLIC_URL/_couch-auth-proxy/health"

# Check every data-* DB has _design/acl with matching dbacl (read-only)
pnpm --filter=@faims3/api run repair-data-db-acl --check

# Warm proxy + repair dbacl / _design/faims_acl_shape only if --check reports drift
pnpm --filter=@faims3/api run repair-data-db-acl --write
pnpm --filter=@faims3/api run repair-data-db-acl --check
```

`repair-data-db-acl --check` reports each `data-*` database as `OK`, `MISSING`,
or `DBACL_MISMATCH` and exits non-zero on drift when the proxy is enabled.
Normal Conductor startup initialisation and migrations already warm the proxy
and patch `dbacl`, so `--write` is only needed to recover from drift or after a
permission-model change.

### Direct CouchDB inspection (internal URL)

```bash
# List project data databases
curl -s -u "$COUCHDB_USER:$COUCHDB_PASSWORD" \
  "$COUCHDB_INTERNAL_URL/_all_dbs" | jq '.[] | select(startswith("data-"))'

# Inspect proxy version and FAIMS dbacl overlay for one project
curl -s -u "$COUCHDB_USER:$COUCHDB_PASSWORD" \
  "$COUCHDB_INTERNAL_URL/data-<projectId>/_design/acl" | jq '{version, dbacl}'
```

### Integration verification

Run the live proxy ACL integration suite against a running local stack:

```bash
pnpm --filter=@faims3/api run test:couch-auth-proxy
```

For manual end-to-end verification (using clean/private browser sessions):

1. Invite Guest A, Guest B, and a Contributor to the same notebook.
2. Guest A creates a record (ideally with an attachment) and syncs.
3. Guest B syncs and confirms Guest A's record is not received.
4. Contributor syncs, confirms Guest A's record is visible, and edits it; Guest
   A syncs and confirms the updated record is visible.

---

## Upgrading an existing deployment (DATA v2→v3)

Existing deployments that previously exposed CouchDB directly can enable
`couch-auth-proxy` without a multi-stage cutover:

1. **Optional preparation:** Deploy a FAIMS build that writes `acl:creator` /
   `acl:inherit` and runs DATA v2→v3 while `couchAuthProxy.enabled` is still
   `false`.
2. **Enable the proxy:** Set `couchAuthProxy.enabled: true` in `aws.json` and
   deploy (or start the proxy service in compose/custom deployments).
3. **Run migrations and verify:**

   ```bash
   pnpm run migrate-with-keys
   pnpm --filter=@faims3/api run repair-data-db-acl --check
   ```

   DATA migration **v2→v3** (`dataV2toV3Migration` +
   `dataV2toV3BeforeDatabase`):
   - Populates `acl:creator` on record documents (`rec-*`) from `created_by`
     (falling back to `__faims_acl_orphan__` when `created_by` is missing so
     orphan records stay closed to guests while remaining visible to all-record
     roles via `dbacl`).
   - Populates `acl:creator` and `acl:inherit = record_id` on child documents
     (revisions, AVPs, attachments).
   - Patches `dbacl` when `_design/acl` exists and ensures
     `_design/faims_acl_shape`.

   Until migration completes on a database, documents without ACL fields remain
   member-readable (`r-*`) — matching direct CouchDB behaviour rather than
   causing an outage or regression. Confirm in the `migrations` database that
   every `data-{projectId}` entry is at version **3** with `status: healthy`.

### Known limitation: pre-existing client IndexedDB

Enabling the proxy filters replication traffic on the wire, but does **not**
wipe existing local IndexedDB databases on field devices.

- **Fresh clients** (or devices that clear site data / re-activate the
  notebook) only ever sync documents the user is permitted to read.
- **Already-activated guest devices** that synced before the proxy was enabled
  may retain previously downloaded records locally until the user clears site
  data or re-activates the notebook. Read schemas keep `acl:creator` and
  `acl:inherit` optional so those cached documents do not break parsing.

---

## Disabling / rollback

| Situation                                           | Action                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proxy outage or misconfiguration (AWS)              | Set `couchAuthProxy.enabled: false` in `aws.json` and redeploy (re-attaches CouchDB to the public ALB and sets `COUCH_AUTH_PROXY_ENABLED=false`). **Note:** this restores direct member-level CouchDB read access. Existing `acl:*` fields and `_design/acl` are harmless to leave in place. |
| Proxy outage or misconfiguration (compose / custom) | Set `COUCH_AUTH_PROXY_ENABLED=false`, point `COUCHDB_PUBLIC_URL` at CouchDB, stop the proxy service, and restart Conductor.                                                                                                                                                                  |
| Outdated `dbacl` after permission-model changes     | Run `repair-data-db-acl --check`, then `--write` if mismatched.                                                                                                                                                                                                                              |
| Database missing ACL fields on legacy documents     | Re-run `pnpm run migrate-with-keys` (idempotent), then `repair-data-db-acl --check`.                                                                                                                                                                                                         |

---

## Common failure modes

1. **Migrations not run on an upgraded database:** Legacy documents without
   `acl:creator` remain member-readable (`r-*`). Run `migrate-with-keys` and
   verify with `repair-data-db-acl --check`.
2. **CouchDB still publicly reachable:** If clients can bypass the proxy and
   reach CouchDB directly, per-document read isolation is bypassed. Lock
   CouchDB port `5984` to internal/VPC security groups only.
3. **CORS rejections in PWA or Capacitor WebView:** Ensure `CORS_ORIGINS`
   includes the PWA origin, Control Centre origin, and native WebView origins
   (`https://localhost`, `capacitor://localhost`, and `{appId}://localhost` for
   iOS).
4. **URL-shaped keys in `migrations` DB:** `migrations` entries for data
   databases must use logical names (`data-{projectId}`), not full CouchDB
   URLs.
5. **Orphan documents (`acl:creator === __faims_acl_orphan__`):** Hidden from
   guests and visible to all-record roles via `dbacl`. Check source documents
   missing `created_by` if unexpected.
6. **Image version drift:** Keep the `couch-auth-proxy` image tag aligned
   between `docker-compose.yml` and AWS CDK (`2.0.0`), because the image owns
   the `_design/acl` map and protocol `validate_doc_update`.
