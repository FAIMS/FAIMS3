# couchdb module

Deploys CouchDB on a dedicated DigitalOcean Droplet, fronted by a managed HTTPS load balancer.

## What it creates

- One CouchDB Droplet (cloud-init provisioned)
- One attached block storage volume for CouchDB data (`/mnt/couchdb`)
- One DigitalOcean Load Balancer terminating TLS on `443` and forwarding to CouchDB on `5984`
- DNS records for the CouchDB host in the deployment zone and child zone
- A DigitalOcean firewall allowing:
  - CouchDB port `5984` only from the load balancer
  - Optional SSH `22` from configured admin CIDRs
- Optional managed certificate:
  - Reuses an existing cert if `certificate_name` is supplied
  - Otherwise creates a Let's Encrypt certificate
- Systemd-managed restic backup setup (timer + service) targeting DO Spaces/S3-compatible storage

## Operational notes

- CouchDB package version is pinned via `couchdb_version`.
- The module supports volume restore via `couchdb_volume_snapshot_id`.
- The module includes a readiness path used by higher-level deployment orchestration.
- Backup notifications support separate webhooks for success reports and failure
  alerts.
