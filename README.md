# FAIMS3

FAIMS3 is an open-source tool for offline field data-collection brought to you by the FAIMS Project. The FAIMS Project was funded by the ARDC ([https://dx.doi.org/10.47486/PL110]), Macquarie University, and CSIRO along with our other partners.

## Licence

FAIMS3 is licensed under the Apache License 2.0; the text is in
[LICENSE](LICENSE). Copyright is held by the organisations listed in
[AUTHORS](AUTHORS).

Source files carry an SPDX identifier and no copyright notice of their own:

```
// SPDX-License-Identifier: Apache-2.0
```

New files should follow that convention. Copyright belongs in `AUTHORS`,
where it can be kept correct in one place, rather than in a per-file header
that goes stale as the code is rewritten.

Contributions are made under the Developer Certificate of Origin: sign off
each commit with `git commit -s`. See [app/DCO](app/DCO).

An automated license check is run via `pnpm license-check` in the CI build-lint script, it will fail if the license line is missing from any new files. To inject the license into new files you can run `pnpm license-check --inject`.

## Contributors

FAIMS3 is developed by people at CSIRO's
[National Bushfire Intelligence Capability](https://research.csiro.au/nbic/)
(NBIC), Electronic Field Notebooks, Macquarie University, and elsewhere.
People are named here if they wrote at least 1% of the lines in the current
code, or made 100 or more commits in the last three years, or if the
maintainers name them for sustained contributions to the project's design and
direction. The list is checked whenever it is updated.
Everyone else who has contributed is in the commit history, and the
organisations that hold copyright are in [AUTHORS](AUTHORS).

- Jayen Ashar, contractor to Electronic Field Notebooks
- Peter Baker, NBIC (CSIRO)
- Brian Ballsun-Stanton, Macquarie University
- Tom Bevan, Electronic Field Notebooks
- Steve Cassidy, Electronic Field Notebooks (previously Macquarie University)
- Ranisa Gupta, NBIC (CSIRO)
- Xinyu Hou, NBIC (CSIRO)
- Ryan Kontos, Electronic Field Notebooks (intern, 2024 to 2025)
- Luke McFarlane, contractor to NBIC (CSIRO)
- Shawn Ross, Electronic Field Notebooks

## Directory Structure

The repository contains the following:

- /api: contains the conductor
- /app: contains the web, Android and iOS applications
- /web: contains the Control Centre and embedded designer
- /docs: contains the high level documentation for the project
- /infrastructure: contains the AWS CDK and DigitalOcean deployment scripts
- /library: shared library for the project
- /e2e: contains the WebdriverIO end-to-end tests

## Local development quick start

### Prerequisites

You'll need Node.js 24 and pnpm installed. We strongly recommend
using [`nvm`](https://github.com/nvm-sh/nvm) (node version manager).

Install and activate Node v24:

```bash
nvm install 24
nvm use 24
```

You will also need Docker and Docker Compose installed.

GeoPackage export and map-layer ingest require [GDAL](https://gdal.org/)
(`ogr2ogr`, `gdalinfo`, `gdalwarp`, `gdal_translate`, `gdaladdo` on PATH),
[tippecanoe](https://github.com/felt/tippecanoe), and the
[pmtiles](https://github.com/protomaps/go-pmtiles) CLI. Georeferenced PDF
uploads also need GDAL's PDF driver (Poppler), and raster tiles need the
MBTiles and WEBP drivers. This is included in the API Docker image and
devcontainer. For native development, `./dev.sh` warns if any of them are
missing:

```bash
# Ubuntu / Debian
sudo apt-get install gdal-bin poppler-utils unzip tippecanoe

# macOS (Homebrew)
brew install gdal poppler tippecanoe
```

Install the `pmtiles` binary from the go-pmtiles releases (or `go install
github.com/protomaps/go-pmtiles@v1.28.1`, which produces `go-pmtiles`). Set
`PMTILES_BIN` if the executable has another name.

### Starting all services

Run the script to get all services running locally:

```bash
./localdev.sh --all
```

This spins up the application services plus CouchDB, RustFS, and the spatial worker pool:

- Conductor API (`/api`) live reloading on http://localhost:8080
- FAIMS3 app (`/app`) live reloading on http://localhost:3000
- Web app (`/web`) live reloading on http://localhost:3001
- CouchDB on http://localhost:5984/\_utils
- RustFS (S3-compatible object store) on http://localhost:9000 (console http://localhost:9001)
- `capacity-manager` and `spatial-worker` (map-layer ingest; uploads stay `pending` without the worker)

On the **first run** this also installs all monorepo dependencies
(`pnpm install`), creates the `.env` files for `api`, `app` and `web` from
the `.env.dist` templates, and builds the workspace (`turbo build`) before the
Docker images are built, so expect it to take several minutes. Local signing
keys are generated for you.

### Additional options

- **Rebuild containers**: Use `--build` flag to rebuild Docker images

  ```bash
  ./localdev.sh --all --build
  ```

- **Clear database**: Use `--clear-db` flag to prune volumes and so clear
  any existing database content

  ```bash
  ./localdev.sh --all --clear-db
  ```

- **Spatial stack**: `./dev.sh` and `./localdev.sh` start only CouchDB by
  default (skipping RustFS and the spatial worker pool for faster startup).
  Pass `--spatial` to enable GDAL checks, RustFS, and the spatial worker pool
  (`--all` always includes the full stack):

  ```bash
  ./dev.sh --spatial
  ```

### Loading sample notebooks and templates

The services start with an empty database. To populate it with the sample
notebooks and templates:

1. Open the Conductor at http://localhost:8080/ and log in as the local `admin`
   user (the password is `COUCHDB_PASSWORD` in `api/.env`).
2. On the Conductor home page, scroll to **"Copy Bearer Token to Clipboard"** and
   paste the value into the root `.env` file as `USER_TOKEN`.
3. Load the samples:

   ```bash
   pnpm run load-notebooks
   pnpm run load-templates
   ```

## Native services with Docker dependencies (recommended for live-reloading)

If you prefer to run the application services natively and only use Docker for CouchDB, RustFS, and the spatial worker pool:

1. Start CouchDB and migrate Couch (default behaviour without `--all` or `--spatial`), or pass `--spatial` to also start RustFS and the spatial worker pool:

```bash
./localdev.sh          # CouchDB only
./localdev.sh --spatial # CouchDB + RustFS + spatial worker pool
```

With `--spatial`, this starts CouchDB on http://localhost:5984/\_utils, RustFS on http://localhost:9000 (console http://localhost:9001), runs `pnpm run migrate-with-keys`, then starts `capacity-manager` / `spatial-worker`. Map-layer files are stored in RustFS; CouchDB holds only the metadata (including an S3 resource URI). If your existing `api/.env` predates these settings, copy the `ATTACHMENT_*` block from `api/.env.dist`.

2. Run development services natively (in a separate terminal):

```bash
pnpm run dev
```

This runs:

- web: http://localhost:3001
- app: http://localhost:3000
- api: http://localhost:8080

Use the admin user/password from `api/.env` to login.

These two commands are bundled into `dev.sh` (skips RustFS and the spatial
worker pool by default for faster startup):

```bash
./dev.sh
```

To also start RustFS and the spatial worker pool for map-layer ingest, pass
`--spatial`:

```bash
./dev.sh --spatial
```

Another way to run the applications on MacOS or Linux is to use the `Procfile` and
a tool such as [Overmind](https://github.com/DarthSim/overmind). The `Procfile`
contains the commands to run the different services and Overmind can be used
to run them together. The advantage over `pnpm run dev` is that you can
run them in the background, restart individual services easily and attach/detach
the output from the servers in the terminal. The repo ships with `Procfile.dev` which you can rename to `Procfile` locally - committing `Procfile` would mess up some
automated deployments.

Run `pnpm build` before `overmind start`, because Overmind starts every process
at once, so a service can compile against a library whose watch build is still
writing. With valid output already on disk, a service that compiles immediately
resolves the library, leaving only the watch builds' re-emit as a short race.
Restart `api` with `overmind restart api` if it logs a compile error and waits
for file changes in that window.

Example commands:

```bash
# Build first, then run all services and detach
pnpm build
overmind start -d

# Echo output to the terminal
overmind echo

# Restart the app
overmind restart app

# Restart everything
overmind restart
```

## Manual Setup

These steps are done by the `localdev.sh` script but in case you want to do them manually they are listed here.

### Initial step-by step setup

Clone the repository and install node modules (note this only needs to be run from the parent folder)

```bash
pnpm install
```

Create the .env file by copying the .env.dist file and updating the values

```bash
cp ./api/.env.dist ./api/.env &&
cp ./app/.env.dist ./app/.env &&
code ./api/.env &&
code ./app/.env
```

### Generating the local config from `core.json`

Instead of hand-editing the `.env` files, you can generate **all** of them from a
single shared config file (`config/dev/core.json`) using the same schema every other
platform (mobile CI, AWS CDK) uses:

```bash
cp library/build-config/config/core.sample.json config/dev/core.json
scripts/generateDevEnv.sh   # -> api/.env, app/.env, web/.env, docs/.env
scripts/generateDevEnv.sh --config prod -f   # same files from config/prod/core.json
```

`config/dev/` is git-ignored. Set its `domains.localOverride` (or concrete
`endpoints`) to the `localhost` hosts so the generated env points at the local
services. `--config` accepts an environment name, an env folder, or a path to
`core.json`. Generating from a non-dev config asks for confirmation unless `-f`
is passed. The JSON is the source of truth — the generated env var names are derived
by the shared contract. See the
[Build Configuration](docs/developer/docs/source/markdown/Build-Configuration.md)
page for the JSON structure.

### API Setup

#### Key Generation

The system requires a key pair to sign the JWT used for communication with the CouchDB database.
The private key must be known to the API server and is used to sign the JWT. The public key is shared
with the CouchDB instance to verify JWTs.

There are different ways for the API to get hold of the keys at runtime based on the KEY_SOURCE
environment variable:

- `KEY_SOURCE='FILE'` - look in the `keys` folder for the keys (default)
- `KEY_SOURCE='ENV'` - look in the environment for `PRIVATE_SIGNING_KEY` and `PUBLIC_SIGNING_KEY` which
  should be base64 encoded versions of the keys
- `KEY_SOURCE='AWS_SM'` - use an AWS secret store, `AWS_SECRET_KEY_ARN` must be set to allow access

For development the simplest way to work is with a file based source. You can generate suitable keys
by running:

```bash
pnpm run generate-local-keys
```

this generates new key pair in the `keys` folder in the `api` folder and generates the `local.ini` file
for couchdb that contains the public key and other information. This uses the script
located at `./api/keymanagement/makeInstanceKeys.sh`.

#### Running with Docker

Build the two docker images:

```bash
docker compose -f api/docker-compose.dev.yml build
```

Then we can startup the servers - if you want to monitor the output use

```bash
docker compose -f api/docker-compose.dev.yml up
```

Or if you'd like to run it in the background

```bash
docker compose -f api/docker-compose.dev.yml up -d
```

will start the couchdb and conductor servers to listen on the configured port.

#### Running with Node

If you don't plan to use Docker to run or deploy Conductor, you need to get CouchDB
running on your host and enter the appropriate addresses in the `.env` file.

You should then be able to run the server with:

```bash
pnpm run start-api
```

If you are developing, you may want to run:

```bash
pnpm run watch-api
```

instead, which will monitor for changes with `nodemon`.

#### Initialisation

Once the services are up and running we need to initialise the CouchDB
database. This is done by sending a request to the API via a short script.
This operation will create a local user called `admin` with the same password
as configured for CouchDB (`COUCHDB_PASSWORD` in `.env`). The script will
have no effect if the admin user is already set up. Run the script with:

```bash
pnpm run migrate-with-keys
```

There is also a script that will populate the database with notebooks that are
stored in the `notebooks` directory. There should be two sample notebooks in
there but you can also create new ones.

```bash
pnpm run load-notebooks
```

### Sample Data

There is a script to generate a set of sample users with different roles,
teams and sample templates and notebooks. In the `api` directory run:

```bash
pnpm seed-test-dataset
```

This assumes that the database is empty of users etc, so either do this as the first
action after setting up your environment or run:

```bash
./scripts/clearCouchDb.sh
```

which will remove the local docker volume containing the database and force recreation.

Seed personas, notebook defaults, and role matrix are documented in
[Test Dataset Seeding](docs/developer/docs/source/markdown/TestDatasetSeeding.md).
Copy matching credentials into `e2e/.env` from `e2e/.env.dist` when running e2e.

To fill Control Centre lists for pagination testing (100 teams, templates,
surveys, users, map layers, and invites), from `api/`:

```bash
pnpm seed-pagination-dataset
```

That script refuses to run unless the Couch/Conductor URL looks like a
development target (`localhost`, `http://`, or `dev`).

### End-to-end tests

Browser e2e lives in [`e2e/`](e2e/) (WebdriverIO 9 + Mocha). With CouchDB,
migrate, seed, and `pnpm run dev` already up:

```bash
cd e2e
pnpm test:e2e:headless:ci   # smoke → web/conductor/journeys → app
```

CI runs the same path via [`.github/workflows/ci.yml`](.github/workflows/ci.yml)
and uploads HTML galleries under `e2e/artifacts/`. Details, personas, and
workflow inventory: [e2e/README.md](e2e/README.md) and [e2e/SUITE.md](e2e/SUITE.md).

## IOS Notes

To build the IOS app locally you need to be on MacOS. A number of the build
files for IOS are generated from configuration variables in the `app/.env`
file. These must be set for the build to work, in particular the
development team might need to be set to a valid team id for the build
to work.

Before building the IOS app run

```bash
pnpm run configIOSbuild
```

in the `app` directory. This modifies two build files. See the notes on
[IOS Deployment](docs/developer/docs/source/markdown/IOS-Deployment.md) for
more details. That documents the CI workflows but some of it applies for
local builds.

## Developer notes to run test copies of FAIMS

Before you do anything (apart from cloning this repository), you should run
pnpm install`to get all the dependencies
for the scripts installed (If you have been doing some development, either
stashing or committing your changes before
running`pnpm install` would be wise).

Once the dependencies are installed, you should check any changes that have been
made, and commit them if needed.

There are a number of helper scripts (which can be seen in the `package.json`),
but the ones that should always exist
are:

- `pnpm run build-app`: builds the webapp (not the Android/iOS apps)
- `pnpm run test-app`: runs the main test suite
- `pnpm run serve-app`: builds the webapp and serves it in a browser, so it runs
  the same bundle the phone apps do.
- `pnpm run start-app`: runs the webapp in a browser (unoptimized dev build).

You should also be aware of the
[cli interface to capacitor](https://capacitorjs.com/docs/cli), as that does the
building/management of the Android/iOS
apps.

Further build/install instructions can be found at
<https://github.com/FAIMS/FAIMS3/wiki/building-the-webapp>.

## Build mobile app

1. Build the source code
   - `pnpm run webapp-build`
1. Synchronise Gradle files
   - `pnpm run webapp-sync` OR `cap sync`
1. [Optional] Allow to copy to /Library/Ruby/Gems/2.3.0:
   - `export GEM_HOME="$HOME/.gem"`
1. [Optional] Resolve `xcode-select` error
   - `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`
1. Build the apk from the build/build bundle/build apk section

## Live reload Android studio workflow (WSL)

On WSL, the following setup and procedure allows live reloading of the app on an Android emulator (or physical device through adb [though I haven't gotten this working due to adb config issues]).

### Prereqs

- install Android studio on your WSL instance with suitable JDK (this usually comes bundled)

### Setup

First run `pnpm i` to install all dependencies, and move into `/app`. Then `pnpm i` to be certain local deps are installed, then

- open android studio in one tab i.e. `./<studio path>/studio.sh`
- in the open studio window, configure/start the emulator you want to run it on
- in another tab, build the app i.e. `pnpm run build && npx cap sync android`
- run the server `npx vite --force`
- in another tab, start live reload `npx cap run android -l --external` and select the desired running emulator (it's important you use the existing running emulator rather than starting another which is unstable with WSL)

This then live reloads on the emulator device from the running server.

## API Development

There is an alternate docker compose file for development that mounts the
current working directory inside the container so that you can work on
code in real time. To use this you also need a local `node_modules` folder
since the current directory will shadow the one inside the container.

To create `node_modules` run `pnpm install` inside the container:

```bash
docker compose -f api/docker-compose.dev.yml run conductor pnpm install
```

Then start the services:

```bash
docker compose -f api/docker-compose.dev.yml up
```

## API Tests

Run tests inside the conductor instance:

```bash

docker compose exec conductor pnpm run test
```

## Production docker builds

This repo contains a `Dockerfile.build` which is designed to build and package a Node.js application in a multi-stage process, optimized for monorepo structures using Turborepo.

### Stages:

1. **Base**: Sets up the Alpine Node.js 20 environment with necessary dependencies.
2. **Pruner**: Uses Turborepo to prune the monorepo, isolating the specified package and its dependencies.
3. **Builder**: Installs dependencies, builds the project, and bundles necessary files.
4. **Runner**: Creates a minimal production image to run the built application.

### Usage:

To build a package (e.g., `@faims3/api`) with the build output in a specific directory (e.g., `/api/build/src`):

```bash
docker build -f Dockerfile.build \
             --build-arg PACKAGE_NAME=@faims3/api \
             --build-arg NODE_RUN_DIR=api/build/src \
             -t your-image-name .
```

### bundle.sh

`bundle.sh` is a script which utilises the output of the `turbo prune <target> --docker` command. It leverages the existence of `package.json` files at directories to determine necessary build paths to copy when bundling a Node based Dockerimage. It currently copies the following folder

- node_modules
- build
- dist
- views (for the API specifically)

`realpath` could not be used because `alpine` images do not support `--relative-to` meaning a custom function is included which finds relative paths.

I would not recommend using this script for local work, it is predominately to help the Docker build be able to resolve dependencies without any manual intervention while still building a pruned output image.

```bash
# Helper script used for docker builds.

# bundle.sh: A script to copy specific directories from a source to an output location
# based on the presence of package.json files in a JSON dump directory.

# Usage: ./bundle.sh <json_dump_path> <source_path> <output_path>
#
# Arguments:
#   json_dump_path: Path to the directory containing package.json files
#   source_path: Path to the source directory containing files to be copied
#   output_path: Path to the output directory where files will be copied
```

## Creating a Release

The release process is automated with the script `scripts/release.sh` which has
two options:

`prepare` (run from main before any review):

- Creates and checks out release/v1.5.0
- Bumps all version files
- Generates the CHANGELOG section
- Opens $EDITOR for you to review/edit the changelog — script waits
- Commits, pushes the branch, opens a draft PR via gh with instructions in the PR body

`finalize` (run from main after the PR is merged):

- Strict pre-flight — always requires clean main (no dry-run relaxation)
- Checks via gh that a PR from release/v1.5.0 → main is actually merged
- Creates the annotated tag
- Pushes it if --push is passed

```bash
# Step 1 — kick off the release
./scripts/release.sh prepare 1.5.0

# Step 2 — review, approve, and merge the PR on GitHub

# Step 3 — git pull, then tag
git pull
./scripts/release.sh finalize 1.5.0 --push
```

## Contributing to FAIMS3 and DCO

Contributions to this Open Source project are welcome in the form of pull requests. If you
wish to get involved with the project please contact one of the developers.

This project uses the [Developer Certificate of Origin](https://developercertificate.org/) to
ensure that contributors certify that they wrote or otherwise have the right to submit
the code they are contributing to the project. All commits should be signed with the
`-s` flag on `git commit`.

If you forget to sign an individual commit, you can push a subsequent commit with a remediation
message of the form:

```text
I, A. User <user@example.com>, hereby add my Signed-off-by to this commit: <commit-hash>
```
