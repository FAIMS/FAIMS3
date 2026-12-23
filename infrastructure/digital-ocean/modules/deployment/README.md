# deployment module

Top-level composition module for the full DigitalOcean stack.

## What it orchestrates

- Config and secret loading:
  - [`config`](../config/)
  - [`do-secrets`](../do-secrets/)
- Core infrastructure:
  - [`couchdb`](../couchdb/) (Droplet + volume + LB + firewall + backups)
  - optional [`couch-auth-proxy`](../couch-auth-proxy/) App Platform service
- Application layer:
  - [`api`](../api/)
  - [`webapps`](../webapps/)
  - [`documentation`](../documentation/)
  - optional API `ttl-cleanup` POST_DEPLOY job when `do.json.ttlCleanup.enabled=true`
- Spatial capacity:
  - [`capacity-manager`](../capacity-manager/) when `spatialCapacity.provider=DO_APP_PLATFORM`
  - [`spatial-worker`](../spatial-worker/) migration shim (disabled by default)

## Key responsibilities

- Reads `core.json` + `do.json` to derive domains, image settings, sizing, and feature toggles
- Builds deterministic App Platform names within DO limits
- Merges generated env with DigitalOcean capacity settings
- Wires shared maintenance report/alert webhooks into backup + TTL job paths
- When `do.json.couchAuthProxy.enabled=true`, wires API `COUCHDB_PUBLIC_URL`
  to the proxy app URL while keeping `COUCHDB_INTERNAL_URL` pointed at CouchDB
- Gates API deployment on CouchDB load-balancer readiness

## Outputs

- Generated non-secret env maps for API/apps
- Secret key-name inventory for generated env
- CouchDB backup timer configuration
- Capacity manager / spatial worker app IDs when managed
- couch-auth-proxy app ID when enabled
