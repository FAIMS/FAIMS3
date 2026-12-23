# capacity-manager module

Deploys the capacity manager as a dedicated DigitalOcean App Platform worker and wires it to manage spatial-worker capacity dynamically.

## What it creates

- One App Platform app containing a single worker component:
  - Worker name: `capacity-manager`
  - Run command: `node entrypoints/capacityManager.js`
  - Image: same Conductor API image configured for deployment

## What it configures

- Standard runtime env from generated non-secret and secret payloads
- Attachment to the deployment VPC; dynamically created spatial-worker apps
  inherit the same VPC configuration
- DigitalOcean capacity-provider env for runtime control:
  - `CAPACITY_PROVIDER=DO_APP_PLATFORM`
  - `CAPACITY_DO_APP_NAME` (capacity-manager app name)
  - `CAPACITY_DO_WORKER_APP_NAME` (dynamic spatial worker app name)
  - `CAPACITY_DO_WORKER_NAME`
  - `CAPACITY_DO_WORKER_INSTANCE_SIZE`
  - `CAPACITY_DO_WORKER_DELETE_IDLE_MS`
  - Optional API/retry overrides (`CAPACITY_DO_API_BASE_URL`, retry knobs)
- Secret API token for control-plane operations:
  - `CAPACITY_DO_API_TOKEN`

## Runtime behaviour (high level)

- The capacity-manager worker monitors queue demand.
- When work appears, it creates the spatial-worker app on demand.
- When demand remains idle for the configured buffer (`worker_delete_idle_ms`), it deletes that worker app.
- This avoids App Platform `instance_count = 0` limitations by using create/delete lifecycle semantics.

## Inputs that matter most

- `instance_size`: size for the capacity-manager worker itself
- `worker_instance_size`: size for dynamically created spatial-worker app
- `worker_delete_idle_ms`: idle buffer before deleting dynamic worker app
- `worker_app_name`: deterministic app name used for dynamic worker lifecycle
