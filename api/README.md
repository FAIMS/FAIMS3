# FAIMS3 API

[![codecov](https://codecov.io/gh/FAIMS/FAIMS3-conductor/branch/main/graph/badge.svg?token=CJ4U0H7AKA)](https://codecov.io/gh/FAIMS/FAIMS3-conductor)

The server-side of FAIMS3 handling authentication and authorization

To get started, first set up the `.env` file as specified in Configuration, and
then set up keys as specified in Running.

## Configuration

The deployment is configured via the `.env` file in the root directory
of the project. Copy `.env.dist` to `.env` and the update the values
as required. See the deployment docs for full details of the environment
variables supported.

Environment variables are documented in comments in `.env.dist`.

## Key Generation

```bash
./keymanagement/makeInstanceKeys.sh
```

generates new key pair in the `keys` folder and generates the `local.ini` file for couchdb
that contains the public key and other information.

## Running with Docker

Build the two docker images:

```bash
docker compose build
```

Then we can startup the servers:

```bash

docker compose up -d
```

will start the couchdb and conductor servers to listen on the configured port.

## Running with Node

If you don't plan to use Docker to run or deploy Conductor, you need to get CouchDB
running on your host and enter the appropriate addresses in the `.env` file.
To run the Conductor server you first need to install dependencies:

```bash
pnpm install
```

### GDAL, tippecanoe, and pmtiles (GeoPackage export and map-layer ingest)

GeoPackage (`.gpkg`) export uses `ogr2ogr`. Map-layer ingest uses `ogrinfo`,
`gdalinfo`, `gdalwarp`, `gdal_translate`, `gdaladdo`, `tippecanoe`, and
`pmtiles`. Every layer is stored as one PMTiles archive. Vector zips may be a
shapefile or an ESRI File Geodatabase (`OpenFileGDB`). Georeferenced PDFs need
the PDF driver (Poppler). Raster tiles need the MBTiles and WEBP drivers.
These are included in the API Docker image and devcontainer. For native Node
development, install them on the host:

```bash
# Ubuntu / Debian
sudo apt-get install gdal-bin poppler-utils unzip tippecanoe
```

Install the `pmtiles` CLI from the [go-pmtiles releases](https://github.com/protomaps/go-pmtiles/releases) (v1.28.1). `go install github.com/protomaps/go-pmtiles@v1.28.1` produces `go-pmtiles`, which ingest also accepts. `PMTILES_BIN` and `TIPPECANOE_BIN` override the executable names. Spatial-worker GDAL/tippecanoe thread and memory knobs (`GDAL_NUM_THREADS`, `GDAL_CACHEMAX`, `GDAL_WARP_MEMORY_MB`, `GDAL_WARP_MULTI`, `TIPPECANOE_MAX_THREADS`) are documented in `api/.env.dist` and CDK `spatialCapacity`. File Geodatabase zips also need `unzip` on the worker image.

Pipeline and module layout: [Geospatial export pipeline](../docs/developer/docs/source/markdown/GeospatialExport.md) and [Map Layers](../docs/developer/docs/source/markdown/MapLayers.md).

You should then be able to run the server with:

```bash
pnpm start
```

If you are developing, you may want to run:

```bash
pnpm run watch
```

instead, which will monitor for changes with `nodemon`.

## Service entrypoints

The HTTP API (`src/index.ts`, `pnpm start`) is one of three long-running
processes. The other two live in [`src/entrypoints/`](src/entrypoints/) so it
is obvious they are valid runnable services, not one-off CLI scripts (those
stay in `src/scripts/`).

| Process          | Role                                                                                                                          | Local                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| HTTP API         | Auth, Couch, map-asset HTTP. Does **not** run GDAL ingest.                                                                    | `pnpm start` / `pnpm run watch` |
| Capacity manager | Reads the Couch map-asset queue and asks the capacity provider for workers. Never stops a worker.                             | `pnpm run capacity-manager`     |
| Spatial worker   | Claims one job at a time, runs GDAL / tippecanoe / pmtiles, exits after `SPATIAL_WORKER_IDLE_EXIT_MS` idle (`0` never exits). | `pnpm run spatial-worker`       |

Local compose starts the map-processing extras (`docker compose up -d capacity-manager spatial-worker`) with `CAPACITY_PROVIDER=FIXED` and idle-exit disabled. Without the worker, map-layer uploads stay `pending`. Production uses the same compiled files (`node entrypoints/capacityManager.js` and `node entrypoints/spatialWorker.js --poll` from `WORKDIR` `/app/api/build/src`). See [`src/entrypoints/README.md`](src/entrypoints/README.md) and [Map Layers](../docs/developer/docs/source/markdown/MapLayers.md).

## Initialisation and migration

Once the services are up and running we need to initialise the CouchDB
database.

If you want to include pushing the keys (only recommended for local development):

```bash
pnpm run migrate --keys
```

If you just want to migrate databases without applying any public key
configuration, then exclude this flag

```bash
pnpm run migrate
```

`migrate` does everything API boot does, but forcefully: it pushes design and
security documents regardless of their `db-setup` records, then walks notebook
designs and raises the notebook marker. Add `--skip-notebooks` to skip the
notebook walk.

**Note** If you are running inside a container, then the above command needs to be
run in the container rather than from your local environment:

```bash
docker compose exec conductor pnpm run migrate
```

This ensures that the correct CouchDB URL is used to access the database. The same
applies for the commands below.

### Startup migrations (API boot)

The API migrates every database when it starts, before attaching the full
API, so you normally do not need to run `migrate` by hand. Failures are
logged and the API still starts.

- **Local / `pnpm run dev`:** leave the `.env.dist` defaults (migrate on,
  lock off).
- **Clustered / multi-replica production:** set
  `STARTUP_MIGRATION_LOCK_ENABLED=true` so only one replica migrates.
- The CLI `migrate` does **not** take the startup lock. Do not run it
  against a live cluster that is also starting up.

To inspect or repair migration state (the lock, per-DB versions, the
notebook marker):

```bash
pnpm run debug-migration-lock
pnpm run debug-migration-lock --help
```

Older builds also created a Couch database named `directory`. This build does not. After upgrading, stop the API and remove the leftover database with `pnpm run delete-directory-database` (`--dry-run` lists it first). See `api/doc/DATABASE.md`.

The full explanation (what a run does, settings, the lock, rolling deploys
and rollbacks, failure handling, and every debugger command) is in the
developer docs: `docs/developer/docs/source/markdown/DatabaseMigrationProcess.md`.

For development, there is also a script that will populate the database with projects (notebooks
or surveys) that are
stored in the `notebooks` directory. There should be two sample notebooks in
there but you can also create new ones.

```bash
pnpm run load-projects
```

Similarly, there is a script to populate project templates which again reads
all json files in the `notebooks` folder:

```bash
pnpm run load-templates
```

## Dump user emails (ops)

For maintenance notices, dump addresses from the people DB (requires `.env`
pointing at the target Couch, e.g. via
`infrastructure/aws-cdk/scripts/api-env-from-cdk-stack.sh`):

```bash
pnpm run dump-user-emails                 # one email per line (stdout)
pnpm run dump-user-emails --format=bcc # comma-separated BCC field
pnpm run dump-user-emails --format=csv > users.csv
```

By default skips addresses matching `test` or `demo` (anywhere) or
`example.com`. Override with `--skip=pat1,pat2` (comma-separated regexes) or
`--no-skip`. Disabled accounts are omitted unless `--include-disabled`. Counts
go to stderr.

## TTL cleanup (ops)

One-shot job that deletes expired ephemeral CouchDB documents in `auth` and
`invites` (refresh tokens, email codes, verification challenges, expired
invites; optionally long-lived tokens). Rate-limit retention windows for email
codes / verification challenges are respected. Survey tombstones and
people/project/`data-*` docs are never touched.

```bash
pnpm run ttl-cleanup --dry-run
pnpm run ttl-cleanup
pnpm run ttl-cleanup --include-longlived --compact
```

Exhausted-but-unexpired invites are kept by default (uses may be raised later).
Pass `--delete-exhausted-invites` only if you intentionally want those removed
too. Prefer `--dry-run` first against the target Couch.

Retention rules, flags, and AWS scheduling notes:
[TtlCleanup.md](../docs/developer/docs/source/markdown/TtlCleanup.md).

## Development

There is an alternate docker compose file for development that mounts the
current working directory inside the container so that you can work on
code in real time. To use this you also need a local `node_modules` folder
since the current directory will shadow the one inside the container.

To create `node_modules` run `pnpm install` inside the container:

```bash
docker compose -f docker-compose.dev.yml run conductor pnpm install
```

Then start the services:

```bash
docker compose -f docker-compose.dev.yml up
```

## Tests

API unit tests use [Vitest](https://vitest.dev/) (Node environment), matching
`app` / `web` / `forms`. Assertions use Vitest `expect`; cross-module
dependencies are mocked with `vi.mock` / `vi.spyOn` (Mocha/Chai/Sinon removed).
Tests run serially (`fileParallelism: false`, single fork) because they share
in-memory PouchDB and the Express app singleton. `test/setup.ts` registers the
PouchDB memory adapter and applies the Express async-error Layer patch before
route modules load (see comments in that file and `vitest.config.ts`).

```bash
# From repo root or api/
pnpm --filter=@faims3/api test
pnpm --filter=@faims3/api test:watch
pnpm --filter=@faims3/api coverage
```

Inside Docker:

```bash
docker compose exec conductor pnpm run test
```

## Email Service

The Email Service provides a standardised interface for sending emails from the application with support for multiple implementations and error handling.

### Email Configuration

#### Environment Variables

Add these to your `.env` file or other deployment `.env` configuration (included in `.env.dist`):

```bash
# Email Service Type (SMTP or MOCK)
EMAIL_SERVICE_TYPE=SMTP
# Sender Information
EMAIL_FROM_ADDRESS=notifications@example.com
EMAIL_FROM_NAME=FAIMS Notification
EMAIL_REPLY_TO=support@example.com
# SMTP Configuration
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=true
SMTP_USER=smtp_username
SMTP_PASSWORD=smtp_password
# Test Email for Admin Verification
TEST_EMAIL_ADDRESS=test@example.com
```

### Service Implementations

#### SMTP Service

Production implementation that sends real emails via an SMTP server. Includes connection caching for performance.

#### Mock Service

Test implementation that records sent emails for verification. Use by setting `EMAIL_SERVICE_TYPE=MOCK`.

### Usage

#### Basic Email

```typescript
import {emailService} from '../buildconfig';

await emailService.sendEmail({
  options: {
    to: 'recipient@example.com',
    subject: 'Email Subject',
    text: 'Plain text version',
    html: '<p>HTML version</p>',
  },
});
```

#### With Attachments

```typescript
await emailService.sendEmail({
  options: {
    to: 'recipient@example.com',
    subject: 'Email with Attachment',
    text: 'See attached document',
    attachments: [
      {
        filename: 'document.pdf',
        content: pdfBuffer,
        contentType: 'application/pdf',
      },
    ],
  },
});
```

### Admin Features

#### Test Email Route

Administrators can verify email service configuration:

```HTTP
POST /api/admin/test-email
```

Requires cluster admin authentication. Returns detailed diagnostics including timing and error suggestions.

### Testing

Use the Mock implementation with `EMAIL_SERVICE_TYPE=MOCK` for testing. Access sent emails for verification:

```typescript
const mockEmailService = emailService as MockEmailService;
const sentEmails = mockEmailService.getSentEmails();
```
