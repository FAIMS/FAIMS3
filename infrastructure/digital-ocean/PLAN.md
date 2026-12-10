# Digital Ocean Deployment Plan (Outstanding Work Only)

This document now tracks only the remaining work after the major DigitalOcean
deployment refactor.

## Status summary

### ✅ Completed

- Config-driven deployment model is in place (`core.json` + `do.json` +
  optional `secrets.enc.json` + `do-secrets.enc.json`).
- Terraform root/module wiring is consolidated and reads from config files.
- CouchDB deployment is automated (Droplet + volume + LB + firewall + backup
  timer/retention settings from config).
- API, app, web, and docs App Platform modules are wired through the unified
  deployment module.
- Spatial capacity flow is implemented for DigitalOcean App Platform:
  capacity manager + dynamic spatial-worker app lifecycle.
- App naming constraints and deterministic naming support are implemented.
- Module-level documentation has been added under
  `infrastructure/digital-ocean/modules/*/README.md`.
- Wired TTL cleanup as an App Platform Job
- Added maintenance notifications for backup + TTL jobs using separate
  report/failure webhooks from `do-secrets.enc.json`

### 🚧 Outstanding

### 1) Finalise CI validation for Terraform deployment changes

Config validation exists, but Terraform deployment validation for this stack
should be explicit in CI.

Required work:

- Add/confirm CI checks for DigitalOcean Terraform changes:
  - `terraform fmt -check`
  - `terraform validate`
  - `terraform plan` (at least against a safe/staging config)
- Capture command usage and required secrets/permissions in docs.

Acceptance criteria:

- PRs affecting DO Terraform receive automated Terraform validation feedback.

### 2) Confirm and document production-grade Terraform state workflow

The long-term target is remote state with locking and controlled access per
environment.

Required work:

- Document the selected backend/locking approach per environment.
- Remove any remaining guidance that implies checked-in/local state as normal
  practice.
- Add operator runbook steps for initial backend bootstrap and migration.

Acceptance criteria:

- State handling is documented and reproducible for a new maintainer.
- No ambiguity remains about state location/locking/access model.

### 3) Post-migration cleanup (after stable rollout)

Required work:

- Remove the legacy standalone spatial-worker Terraform shim/module once no
  environment depends on it.
- Prune legacy deployment example artifacts that are no longer part of the
  supported workflow.

Acceptance criteria:

- Deployment tree reflects only supported paths and migration-era shims are
  retired.

## Recommended execution order

1. Implement scheduled TTL cleanup. (Done)
2. Add/confirm Terraform CI validation.
3. Finalise/document remote state workflow.
4. Remove migration shims and legacy artifacts.
