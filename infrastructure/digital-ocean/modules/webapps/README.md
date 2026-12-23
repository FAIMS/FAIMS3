# webapps module

Deploys the two frontend static sites on DigitalOcean App Platform.

## What it creates

- One App Platform static site for the field app (`app`)
- One App Platform static site for the Control Centre (`dashboard`)
- Primary domains for both sites
- Deployment/domain failure alerts

## Build/deploy behaviour

- Builds from a GitHub repository/branch configured in module inputs
- Uses monorepo build command with pnpm
- Passes `VITE_*` variables as build-time environment values
- Supports `deploy_on_push` toggle (typically disabled for controlled releases)
