# do-secrets module

Decrypts and validates deployment secrets used by DigitalOcean Terraform modules.

## What it does

- Decrypts `do-secrets.enc.json` with SOPS
- Validates and reshapes values through `@faims3/infra-digital-ocean` config validation
- Exposes typed secret outputs for downstream modules, including:
  - backup credentials and restic password
  - maintenance report/alert webhooks
  - signing key pair
  - capacity-manager DigitalOcean API token

## Notes

- This module does not create DigitalOcean infrastructure directly.
- It is a secrets ingestion/validation boundary for the deployment stack.
