# DigitalOcean sample config

This directory is a starting point for the DigitalOcean deployment configuration layout.

The long-term goal is to follow the same pattern used by the AWS deployment path:

- `core.json` holds shared, non-secret deployment/runtime configuration,
  including the canonical `domains.base` and service hostnames
- `do.json` holds DigitalOcean-only resource settings
  - includes `backup` schedule/retention settings for the CouchDB restic timer
  - can include `ttlCleanup` settings for API `POST_DEPLOY` cleanup job
  - can include `spatialCapacity` overrides for DO App Platform capacity
  - can include `couchAuthProxy` settings for an optional App Platform proxy service
- `secrets.enc.json` is optional and encrypted via SOPS for secret overlays
- `do-secrets.enc.json` is required for deployment and encrypted via SOPS for
  DigitalOcean-only backup credentials, signing keys, maintenance notification
  webhooks, and optional `spatialCapacity.doApiToken`
- config is pulled into a local mirror under `config/<environment>/` via `scripts/sync-deployment-config.sh`

The files in this directory are intentionally illustrative placeholders rather than a production-ready deployment. Replace the example values with the actual environment values for your deployment before using them in a real environment.

Suggested local layout:

```text
config/
  dev/
    core.json
    do.json
    secrets.enc.json
    do-secrets.enc.json
  staging/
    core.json
    do.json
    secrets.enc.json
    do-secrets.enc.json
  prod/
    core.json
    do.json
    secrets.enc.json
    do-secrets.enc.json
```

This is the config structure we need to migrate the DigitalOcean deployment toward.

See [do-secrets.json](/Users/Steve/projects/FAIMS/FAIMS3-clean/infrastructure/digital-ocean/configs/sample/do-secrets.json) for a plaintext sample of the required DigitalOcean secret fields, including `notifications.reportWebhook`, `notifications.alertWebhook`, and `spatialCapacity.doApiToken`.
When `do.json.spatialCapacity.provider` is `DO_APP_PLATFORM`, Terraform manages
both `capacity-manager` and `spatial-worker` apps and wires the worker app ID
automatically.
