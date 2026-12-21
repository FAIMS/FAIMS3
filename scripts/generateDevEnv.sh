#!/usr/bin/env bash
set -euo pipefail

# Thin wrapper around generate-build-config for local .env files.
# Covered by scripts/test/deployment-scripts.test.sh.
# Generate .env files for all apps from the shared config JSON.

usage() {
  cat <<'EOF'
Usage: ./scripts/generateDevEnv.sh [--config <path|env>] [--secrets [path/to/secrets.json]] [-f]

Generates local .env files (api, app, web, docs) from ./config/dev/core.json
by default. Pass --config to target another environment's config.

Options:
  --config <path|env>  Config to generate from. Accepts an environment name
                       (prod -> ./config/prod/core.json), an env folder, or a
                       path to core.json. Default: ./config/dev/core.json
  --secrets [path]     Deep-merge a secrets JSON overlay into core.json.
                       When no path is given, uses secrets.json next to the
                       chosen core.json if present, otherwise decrypts
                       secrets.enc.json in that folder with sops. Paths
                       ending in .enc.json are decrypted via sops.
  -f                   Skip the non-dev confirmation prompt (headless).
  -h, --help           Show this help message.

When the resolved config is not the dev environment, the script prints:
  Are you sure you want to generate a non dev environment
and waits for confirmation unless -f is set.
EOF
}

USE_SECRETS=false
SECRETS_PATH=""
CONFIG_TARGET=""
FORCE=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      if [[ $# -lt 2 || "$2" == -* ]]; then
        echo "Missing value for --config" >&2
        usage >&2
        exit 1
      fi
      CONFIG_TARGET="$2"
      shift 2
      ;;
    --config=*)
      CONFIG_TARGET="${1#--config=}"
      if [[ -z "$CONFIG_TARGET" ]]; then
        echo "Missing value for --config" >&2
        usage >&2
        exit 1
      fi
      shift
      ;;
    --secrets)
      USE_SECRETS=true
      if [[ $# -ge 2 && "$2" != -* ]]; then
        SECRETS_PATH="$2"
        shift 2
      else
        shift
      fi
      ;;
    --secrets=*)
      USE_SECRETS=true
      SECRETS_PATH="${1#--secrets=}"
      shift
      ;;
    -f)
      FORCE=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

WORK_DIR="$(pwd)"

# Resolve --config to an absolute core.json path.
# Accepts: env name, env folder, or a core.json file path.
resolve_core_json() {
  local target="$1"
  local candidate=""

  if [[ -z "$target" ]]; then
    candidate="${WORK_DIR}/config/dev/core.json"
  elif [[ -f "$target" ]]; then
    candidate="$(cd "$(dirname "$target")" && pwd)/$(basename "$target")"
  elif [[ -d "$target" ]]; then
    candidate="$(cd "$target" && pwd)/core.json"
  elif [[ -f "${WORK_DIR}/${target}" ]]; then
    candidate="$(cd "$(dirname "${WORK_DIR}/${target}")" && pwd)/$(basename "$target")"
  elif [[ -d "${WORK_DIR}/${target}" ]]; then
    candidate="$(cd "${WORK_DIR}/${target}" && pwd)/core.json"
  elif [[ "$target" != /* && "$target" != .* && "$target" != */* ]]; then
    candidate="${WORK_DIR}/config/${target}/core.json"
  else
    candidate="$target"
  fi

  printf '%s\n' "$candidate"
}

BASE_CONFIG="$(resolve_core_json "$CONFIG_TARGET")"
CONFIG_DIR="$(dirname "$BASE_CONFIG")"
CONFIG_ENV="$(basename "$CONFIG_DIR")"

if [[ ! -f "$BASE_CONFIG" ]]; then
  echo "Config file not found: $BASE_CONFIG" >&2
  exit 1
fi

if [[ "$CONFIG_ENV" != "dev" ]]; then
  echo "Are you sure you want to generate a non dev environment" >&2
  if [[ "$FORCE" != true ]]; then
    if [[ ! -t 0 ]]; then
      echo "No TTY available; re-run with -f to continue." >&2
      exit 1
    fi
    read -r -p "Type yes to continue: " reply
    case "$reply" in
      y|Y|yes|YES) ;;
      *)
        echo "Aborted." >&2
        exit 1
        ;;
    esac
  fi
fi

run_generate() {
  local platform="$1"
  local out="$2"
  if [[ "$USE_SECRETS" == true ]]; then
    pnpm generate-build-config --config - --platform "$platform" --out "$out" <<< "$MERGED_CONFIG"
  else
    pnpm generate-build-config --config "$BASE_CONFIG" --platform "$platform" --out "$out"
  fi
}

if [[ "$USE_SECRETS" == true ]]; then
  if ! command -v jq >/dev/null 2>&1; then
    echo "jq is required to merge secrets (--secrets)." >&2
    exit 1
  fi

  if [[ -z "$SECRETS_PATH" ]]; then
    if [[ -f "${CONFIG_DIR}/secrets.json" ]]; then
      SECRETS_PATH="${CONFIG_DIR}/secrets.json"
    elif [[ -f "${CONFIG_DIR}/secrets.enc.json" ]]; then
      SECRETS_PATH="${CONFIG_DIR}/secrets.enc.json"
    else
      echo "Secrets file not found: expected ${CONFIG_DIR}/secrets.json or ${CONFIG_DIR}/secrets.enc.json" >&2
      exit 1
    fi
  elif [[ ! -f "$SECRETS_PATH" ]]; then
    echo "Secrets file not found: $SECRETS_PATH" >&2
    exit 1
  fi

  if [[ "$SECRETS_PATH" == *.enc.json ]]; then
    if ! command -v sops >/dev/null 2>&1; then
      echo "sops is required to decrypt $SECRETS_PATH." >&2
      exit 1
    fi
    MERGED_CONFIG="$(jq -s '.[0] * .[1]' "$BASE_CONFIG" <(sops --decrypt "$SECRETS_PATH"))"
  else
    MERGED_CONFIG="$(jq -s '.[0] * .[1]' "$BASE_CONFIG" "$SECRETS_PATH")"
  fi
fi

run_generate api "${WORK_DIR}/api/.env"
run_generate apps "${WORK_DIR}/app/.env"
run_generate apps "${WORK_DIR}/web/.env"
run_generate apps "${WORK_DIR}/docs/.env"
