# couch-auth-proxy module

Deploys `couch-auth-proxy` as a DigitalOcean App Platform service.

## What it creates

- One App Platform app containing one service component (`couch-auth-proxy`)
- Deployment failure alert policy
- The canonical public CouchDB hostname as the primary App Platform domain
- VPC attachment for access to the internal CouchDB load balancer

## Runtime configuration

The module configures the same ACL-related environment contract used in AWS:

- `ACL_DB_INCLUDE=/^data-/`
- `ACL_ROUTE_INCLUDE=pouch-sync,session,root`
- `ACL_AUTO_INSTALL=true`
- `ACL_REQUIRE_CREATOR=true`
- `ACL_FIELD_ID_CREATOR=created_by`
- `ACL_FIELD_ID_INHERIT=record_id`
- `COUCH_PRELOAD_DB_INCLUDE=/^data-/`
- `AUTH_RESOLVE_VIA_COUCH_SESSION=true`
- `CORS_ORIGINS` from module input

`COUCH_ADMIN_USER` and `COUCH_ADMIN_PASSWORD` are injected as App Platform
secret environment variables.

## Notes

- The parent deployment owns the cutover between external CouchDB and proxy
  public DNS through `couchAuthProxy.enabled`.
