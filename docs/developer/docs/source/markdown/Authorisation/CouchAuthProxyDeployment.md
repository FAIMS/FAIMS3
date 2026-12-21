# Deploying and Operating `couch-auth-proxy`

Operational guide for running
[`couch-auth-proxy`](https://github.com/PeterBaker0/couch-auth-proxy) in front
of CouchDB to enforce per-document sync access control.

- Architecture and security model: [SyncAccessControl](SyncAccessControl.md)
- RBAC overview: [PermissionModel](../PermissionModel.md)
- AWS CDK infrastructure: [infrastructure/aws-cdk/README.md](../../../../../../infrastructure/aws-cdk/README.md)

---

## Environments

### Local development (`docker-compose.yml`)

The local stack wires CouchDB and `couch-auth-proxy` together by default:

1. `couchdb` listens on host port `COUCHDB_EXTERNAL_PORT` (default **5984**).
2. `couch-auth-proxy` listens on `COUCH_AUTH_PROXY_EXTERNAL_PORT` (default
   **5985**), pinned to **`ghcr.io/peterbaker0/couch-auth-proxy:2.1.0`** (matching
   AWS CDK), configured with `ACL_FIELD_ID_CREATOR=created_by` and
   `ACL_FIELD_ID_INHERIT=record_id`.
3. `api/.env` sets:
   - `COUCH_AUTH_PROXY_ENABLED=true`
   - `COUCHDB_INTERNAL_URL=http://localhost:5984`
   - `COUCHDB_PUBLIC_URL=http://localhost:5985`
   - In Docker Compose `--all` mode, `docker-compose.yml` (and `./localdev.sh --all`) additionally sets `COUCH_AUTH_PROXY_INTERNAL_URL=http://couch-auth-proxy:8000` so the containerized API warms the proxy over Docker DNS while browsers keep `COUCHDB_PUBLIC_URL=http://localhost:5985`.

`./localdev.sh` starts both services and waits for
`/_couch-auth-proxy/health` before running migrations and dev servers.

To run locally **without** the proxy: stop the `couch-auth-proxy` container,
set `COUCH_AUTH_PROXY_ENABLED=false`, and set
`COUCHDB_PUBLIC_URL=http://localhost:5984`. FAIMS continues installing
`_design/faims_acl_shape`, and Conductor will not attempt to warm the proxy.

> **Testing note (browser cookies):** When manually testing guest isolation in
> a browser, make sure you are not simultaneously logged into Fauxton
> (`/_utils`) as the CouchDB admin in the same browser session. CouchDB
> `AuthSession` cookies can override token auth on localhost and make a guest
> appear to have admin access. Use a private/incognito window for manual guest
> tests.

### Production on AWS (CDK)

In AWS CDK, `couch-auth-proxy` is controlled by `aws.couchAuthProxy.enabled`
in `aws.json` (default **`false`**). See
[infrastructure/aws-cdk/README.md](../../../../../../infrastructure/aws-cdk/README.md)
and [DeployingAWSStack](../DeployingAWSStack.md).

| `couchAuthProxy.enabled` | Public ALB `couch.*`             | Conductor environment                                                                                                                                                                                                                 |
| ------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `false` (default)        | → CouchDB EC2                    | `COUCH_AUTH_PROXY_ENABLED=false`, `COUCHDB_PUBLIC_URL=https://couch.<base>`, `COUCHDB_INTERNAL_URL=http://couchdb.internal.<base>:5984`                                                                                               |
| `true`                   | → `couch-auth-proxy` ECS Fargate | `COUCH_AUTH_PROXY_ENABLED=true`, `COUCHDB_PUBLIC_URL=https://couch.<base>`, `COUCH_AUTH_PROXY_INTERNAL_URL=http://couch-auth-proxy.proxy.internal.<base>:8000`, `COUCHDB_INTERNAL_URL=http://couchdb.internal.<base>:5984` (VPC-only) |

When enabled, CouchDB `:5984` is detached from the public ALB and reachable
only from the Conductor, worker, and proxy security groups, and `couch-auth-proxy`
registers a VPC-private Cloud Map endpoint (`couch-auth-proxy.proxy.internal.<base>:8000`)
for in-VPC warming. Laptop operational scripts (such as `migrate-with-keys`)
must tunnel to CouchDB via `infrastructure/aws-cdk/scripts/ssmCouchTunnel.sh`
and remove/unset `COUCH_AUTH_PROXY_INTERNAL_URL` so warming falls back to
`COUCHDB_PUBLIC_URL`.

### Production on DigitalOcean or custom infrastructure

To deploy `couch-auth-proxy` outside AWS CDK:

1. Run `ghcr.io/peterbaker0/couch-auth-proxy:2.1.0` (match the version pinned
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
   ACL_FIELD_ID_CREATOR=created_by
   ACL_FIELD_ID_INHERIT=record_id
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
   - `COUCH_AUTH_PROXY_INTERNAL_URL` → _(optional)_ internal proxy base URL for Conductor warm calls when `COUCHDB_PUBLIC_URL` is browser-only or behind a public load balancer (defaults to `COUCHDB_PUBLIC_URL`)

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
Normal Conductor startup initialisation already warms the proxy, installs
`_design/faims_acl_shape`, and patches `dbacl`, so `--write` is only needed to
recover from drift or after a permission-model change.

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

## Enabling on an existing deployment

Because `couch-auth-proxy` v2.1+ reads FAIMS's existing `created_by` and
`record_id` fields directly, **no data-document migration is needed**:

1. **Enable the proxy:** Set `couchAuthProxy.enabled: true` in `aws.json` and
   deploy (or start the proxy service in compose/custom deployments).
2. **Initialise design docs and verify:**

   ```bash
   pnpm run migrate-with-keys
   pnpm --filter=@faims3/api run repair-data-db-acl --check
   ```

   Startup initialisation / `migrate-with-keys` rolls out
   `_design/faims_acl_shape` (via `DB_SETUP_VERSIONS.DATA.design`), warms the
   proxy so `_design/acl` is installed on every `data-{projectId}` DB, and
   patches project-scoped `dbacl`.

### Known limitation: pre-existing client IndexedDB

Enabling the proxy filters replication traffic on the wire, but does **not**
wipe existing local IndexedDB databases on field devices.

- **Fresh clients** (or devices that clear site data / re-activate the
  notebook) only ever sync documents the user is permitted to read.
- **Already-activated guest devices** that synced before the proxy was enabled
  may retain previously downloaded records locally until the user clears site
  data or re-activates the notebook.

---

## Disabling / rollback

| Situation                                           | Action                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proxy outage or misconfiguration (AWS)              | Set `couchAuthProxy.enabled: false` in `aws.json` and redeploy (re-attaches CouchDB to the public ALB and sets `COUCH_AUTH_PROXY_ENABLED=false`). **Note:** this restores direct member-level CouchDB read access. Existing `_design/acl` and `_design/faims_acl_shape` are harmless to leave in place. |
| Proxy outage or misconfiguration (compose / custom) | Set `COUCH_AUTH_PROXY_ENABLED=false`, point `COUCHDB_PUBLIC_URL` at CouchDB, stop the proxy service, and restart Conductor.                                                                                                                                                                             |
| Outdated `dbacl` after permission-model changes     | Run `repair-data-db-acl --check`, then `--write` if mismatched.                                                                                                                                                                                                                                         |

---

## Common failure modes

1. **Missing `ACL_FIELD_ID_CREATOR` / `ACL_FIELD_ID_INHERIT` env vars:** If
   those are omitted on the proxy, it falls back to `acl:creator` /
   `acl:inherit`, leaving FAIMS documents member-readable (`r-*`) and rejecting
   non-admin creates. Always set `ACL_FIELD_ID_CREATOR=created_by` and
   `ACL_FIELD_ID_INHERIT=record_id`.
2. **CouchDB still publicly reachable:** If clients can bypass the proxy and
   reach CouchDB directly, per-document read isolation is bypassed. Lock
   CouchDB port `5984` to internal/VPC security groups only.
3. **CORS rejections in PWA or Capacitor WebView:** Ensure `CORS_ORIGINS`
   includes the PWA origin, Control Centre origin, and native WebView origins
   (`https://localhost`, `capacitor://localhost`, and `{appId}://localhost` for
   iOS).
4. **Missing or stale `dbacl`:** Run `repair-data-db-acl --check`, then
   `--write` if any `data-*` DB reports `MISSING` or `DBACL_MISMATCH`.
5. **Image version drift:** Keep the `couch-auth-proxy` image tag aligned
   between `docker-compose.yml` and AWS CDK (`2.1.0`), because the image owns
   the `_design/acl` map and protocol `validate_doc_update`.
