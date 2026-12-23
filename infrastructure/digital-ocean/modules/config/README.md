# config module

Generates deployment `.env` payloads from config-driven JSON inputs (and optional secrets overlay).

## What it does

- Reads `core.json` from the selected deployment config directory
- Optionally decrypts and merges `secrets.enc.json` (via SOPS) when present
- Runs `@faims3/build-config` generator for the selected platform (`api` or `apps`)
- Splits generated env values into:
  - `public_env` (non-secret)
  - `secret_env` (derived from secret overlay)
  - `secret_env_keys`

## Notes

- This module does not create DigitalOcean infrastructure directly.
- It provides normalized env payloads consumed by the deployment modules.
