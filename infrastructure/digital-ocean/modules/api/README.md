# api module

Deploys the Conductor API as a DigitalOcean App Platform service.

## What it creates

- One App Platform app with one service component (`api-service`)
- Primary domain binding for the API hostname
- Deployment/domain failure alerts

## Runtime configuration

- Injects generated public + secret env payloads
- Forces CouchDB connectivity through the public HTTPS load balancer endpoint
- Injects signing keys via secret env vars
- Uses container image settings (registry/repository/tag) supplied by parent module

## Safety checks

- Requires a CouchDB readiness token before allowing API deployment
  (prevents deploying API before CouchDB LB endpoint is reachable)
