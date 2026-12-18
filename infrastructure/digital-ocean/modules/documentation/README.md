# documentation module

Deploys the documentation site as a DigitalOcean App Platform static site.

## What it creates

- One App Platform static site for docs
- Primary domain binding for docs hostname
- Deployment/domain failure alerts

## Build/deploy behaviour

- Builds from configured GitHub repository/branch
- Uses configurable docs build command/source/output directories
- Injects docs build-time env:
  - `VITE_*` values
  - mobile app store URLs (`ANDROID_APP_PUBLIC_URL`, `IOS_APP_PUBLIC_URL`) when present
