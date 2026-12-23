# couchdb module

Deploys CouchDB on a dedicated DigitalOcean Droplet, fronted by a managed HTTPS load balancer.

When `couch_auth_proxy_enabled=false`, the load balancer remains external and
owns the public CouchDB hostname. When `true`, the load balancer is internal,
uses an internal DNS name, and may only be reached from the deployment VPC.

## What it creates

- One CouchDB Droplet (cloud-init provisioned)
- One attached block storage volume for CouchDB data (`/mnt/couchdb`)
- One DigitalOcean Load Balancer forwarding to CouchDB on `5984`; it terminates
  public TLS on `443` in legacy mode and serves VPC-internal HTTP on `80` in
  proxy mode
- Public CouchDB DNS while proxy mode is disabled
- Internal load-balancer and Droplet DNS records while proxy mode is enabled
- A DigitalOcean firewall allowing:
  - CouchDB port `5984` only from the load balancer
  - Optional SSH `22` from configured admin CIDRs
- Network-level internal load balancer isolation: in proxy mode its private
  address is reachable only from the VPC, avoiding a brittle source-CIDR allow
  rule that cannot identify App Platform components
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
