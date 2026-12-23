# api module

Deploys the Conductor API as a DigitalOcean App Platform service.

## What it creates

- One App Platform app with one service component (`api-service`)
- Optional App Platform job component (`ttl-cleanup`) when
  `ttl_cleanup_enabled=true`
- Primary domain binding for the API hostname
- Deployment/domain failure alerts

## Runtime configuration

- Injects generated public + secret env payloads
- Sets `COUCHDB_PUBLIC_URL` to the client-facing Couch endpoint (proxy URL when
  enabled, otherwise direct Couch load balancer URL)
- Sets `COUCHDB_INTERNAL_URL` to the backend direct CouchDB endpoint
- Sets `COUCH_AUTH_PROXY_ENABLED` based on deployment wiring, and optionally
  `COUCH_AUTH_PROXY_INTERNAL_URL` when provided
- Attaches the app to the deployment VPC for direct internal CouchDB access
- Injects signing keys via secret env vars
- Uses container image settings (registry/repository/tag) supplied by parent module
- When enabled, the TTL cleanup job runs once after each deployment
  (`kind=POST_DEPLOY`) using a fixed `node scripts/ttlCleanup.js` command
  plus optional `ttl_cleanup_args` on the same image/env/secrets
- TTL cleanup can emit completion/failure webhook notifications when
  `TTL_CLEANUP_NOTIFY_REPORT_WEBHOOK` / `TTL_CLEANUP_NOTIFY_ALERT_WEBHOOK`
  are set as secret env vars

## Safety checks

- Requires a CouchDB readiness token before allowing API deployment
  (prevents deploying API before CouchDB LB endpoint is reachable)
