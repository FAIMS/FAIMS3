# Deploy Fieldmark to Digital Ocean via Terraform

This directory contains the DigitalOcean deployment modules
and the staging ground for the repo's modernised deployment model.

## Recommended production workflow

For production/staging/client deployments, use these modules from a separate
private "deployment-live" repository and run Terraform from that repository's
CI. Pin FAIMS module refs to immutable tags/commits. Keep environment config in
the private config repo (`core.json`/`do.json`/`do-secrets.enc.json`) and pass
only deployment credentials via CI secrets (for example `TF_VAR_do_token`).
`registry_credentials` is optional and only needed when pulling private images.

Typical operator flow:

1. Update deployment config in the private config repo (`configs/<environment>/`).
2. Update pinned FAIMS module ref in the private deployment-live repo when
   taking infrastructure changes.
3. Open a PR in deployment-live and review Terraform plan output in CI.
4. Apply from a protected GitHub Environment (for example `prod`) after review.
5. Keep Terraform state in a remote backend with locking; do not commit
   `*.tfstate` to git.

## Configuration model

The DO deployment should follow the same pattern as the AWS deployment flow:

- `core.json` for shared non-secret runtime config
- `do.json` for DigitalOcean-specific deployment settings
- optional encrypted `secrets.enc.json` overlays via SOPS
- `do-secrets.enc.json` for DigitalOcean-only backup credentials and
  maintenance notification webhooks
- local mirror under `config/<environment>/`
- sync via `scripts/sync-deployment-config.sh`

`core.json` is the sole source of truth for the deployment domain:
`domains.base` and `domains.services` are shared with the mobile and web
applications. DigitalOcean infrastructure must derive its hostnames from that
contract rather than duplicating a base domain in `do.json`.

The deployment root constructs the full API, app, web, CouchDB, and docs
domains from those shared settings and passes them explicitly into each module.
Modules retain `deployment_domain` for resource naming and DNS zone selection,
but must not synthesize service hostnames from provider-specific defaults.

A sample config layout is provided under `infrastructure/digital-ocean/configs/sample/`.

`do.json` has a strict, DigitalOcean-local schema in `validateConfig.ts`. It
currently covers only the fields consumed by the Terraform deployment and
rejects unknown fields so new settings must be added deliberately as modules
adopt them.

CouchDB backup behaviour is configured from `do.json` under `backup`:

- `bucket` and `endpoint` (required) for the Spaces repository
- optional `schedule.onCalendar` and `schedule.randomizedDelayMinutes` for the
  systemd timer (UTC)
- optional `retention.daily|weekly|monthly`, `tag`, and `logDir`

DigitalOcean App Platform capacity-provider overrides can be configured from
`do.json` under `spatialCapacity`. This supports setting
`CAPACITY_PROVIDER=DO_APP_PLATFORM` and the non-secret `CAPACITY_DO_*`
settings (`workerName`, optional API base URL and retry tuning) without
changing shared `core.json`. When this provider is enabled, Terraform creates
the dedicated `capacity-manager` app, and the manager creates/deletes the
separate spatial-worker app on demand.

Scheduled TTL cleanup can be configured under `do.json.ttlCleanup`. When
enabled, Terraform adds an optional `ttl-cleanup` App Platform **job**
component to the API app. The job runs `node scripts/ttlCleanup.js` as a
`POST_DEPLOY` cleanup pass after successful deployments.

`do.json.couchAuthProxy` can enable deployment of a dedicated
`couch-auth-proxy` App Platform service (image + scaling settings). When
enabled, the proxy owns the canonical public CouchDB hostname. The CouchDB
load balancer becomes VPC-internal with internal DNS, and backend services
use `COUCHDB_INTERNAL_URL` to reach it directly. App Platform proxy, API,
capacity-manager, and derived spatial-worker apps are attached to the same
regional VPC. The internal load balancer has no public IP and is isolated by
the VPC network. DigitalOcean load-balancer firewall rules cannot identify
individual App Platform components, so a source-CIDR rule is not used.

Maintenance notifications can be configured via `do-secrets.enc.json`:

- `notifications.reportWebhook` for success/completion reports
- `notifications.alertWebhook` for failures

These are wired to both CouchDB backups and TTL cleanup runs.

## Architecture

When `couchAuthProxy.enabled=true`, the public CouchDB hostname terminates on
App Platform and direct CouchDB traffic stays inside the regional VPC:

```mermaid
flowchart TB
  client["Browser / mobile app"]
  admin["Control Centre / dashboard"]

  subgraph appPlatform["DigitalOcean App Platform"]
    app["Field data-collection app<br/>Static site"]
    web["Control Centre<br/>Static site"]
    docs["User documentation<br/>Static site"]
    api["Conductor API<br/>VPC-attached service"]
    proxy["couch-auth-proxy<br/>VPC-attached service"]
    capacity["Capacity manager<br/>VPC-attached worker"]
    spatial["Spatial worker<br/>Created on demand, VPC-attached"]
  end

  subgraph vpc["Regional DigitalOcean VPC"]
    internalLb["Internal load balancer<br/>HTTP :80 / couchdb-lb.internal"]
    couch["CouchDB Droplet<br/>HTTP :5984 / couchdb.internal"]
    volume["Block storage volume"]
  end

  spaces["DigitalOcean Spaces<br/>Map assets + CouchDB backups"]

  client -->|"HTTPS app.domain"| app
  client -->|"HTTPS api.domain"| api
  client -->|"HTTPS couch.domain<br/>PouchDB sync"| proxy
  admin -->|"HTTPS web.domain"| web
  admin -->|"HTTPS api.domain"| api

  proxy -->|"HTTP inside VPC<br/>admin + filtered requests"| internalLb
  api -->|"HTTP inside VPC<br/>admin/backend requests"| internalLb
  capacity -->|"HTTP inside VPC"| internalLb
  spatial -->|"HTTP inside VPC"| internalLb
  internalLb -->|"HTTP :5984<br/>LB UID firewall rule"| couch
  couch --- volume

  api -->|"S3-compatible HTTPS"| spaces
  spatial -->|"S3-compatible HTTPS"| spaces
  couch -->|"Restic over HTTPS"| spaces
```

With `couchAuthProxy.enabled=false`, the legacy path remains active: the load
balancer is external and the public CouchDB hostname points directly to it.

Validate an environment directory with:

```bash
pnpm --filter=@faims3/infra-digital-ocean validate-config \
  --config-dir "$PWD/infrastructure/digital-ocean/configs/sample"
```

## CouchDB logs

CouchDB writes application logs to stderr, which the systemd service sends to
the persistent journal. Use the journal for both live and historical access:

```bash
sudo journalctl -u couchdb -f
sudo journalctl -u couchdb --since today
sudo journalctl -u couchdb-backup -f
sudo journalctl -u couchdb-backup --since "7 days ago"
```

Journal storage is persistent and capped at 500 MB on the CouchDB droplet.

## CouchDB backup and restore

Scheduled backups leave CouchDB running. CouchDB's append-only storage supports
copying `.couch` files while live. The backup follows CouchDB's recommended
ordering: secondary indexes under `.shards` are captured first, then the main
database/shard files. Both restic snapshots receive the same backup-run ID so
restore selects the exact pair rather than matching nearby timestamps.

The restore script accepts the new run-matched snapshot pairs, older
timestamp-matched pairs, and the stopped-instance complete snapshots. Restoring
a file-level backup onto a new instance may still require rewriting CouchDB
shard/node metadata because that metadata contains the Erlang node name. Always
restore to an isolated target and verify the databases before switching
production traffic.

New snapshots include a compatibility manifest with the exact installed
CouchDB package version and Erlang node name. A live restore refuses to proceed
when that metadata is missing or does not match the restore target. Prefer
provisioning the target with the backed-up version and node name. This keeps
the existing shard placement metadata valid without rewriting it. Temporary
restores remain available for manual inspection or an explicitly controlled
metadata repair; they are not automatically made live.
