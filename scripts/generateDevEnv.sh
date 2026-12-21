#!/usr/bin/env bash
set -euo pipefail

# Thin wrapper around generate-build-config for local .env files.
# Covered by scripts/test/deployment-scripts.test.sh.
# Generate .env files for all apps from the shared config JSON.

usage() {
  cat <<'EOF'
Usage: ./scripts/generateDevEnv.sh [--secrets [path/to/secrets.json]]

Generates local .env files (api, app, web, docs) from ./config/dev/core.json.

Options:
  --secrets [path]  Deep-merge a secrets JSON overlay into core.json.
                    When no path is given, uses ./config/dev/secrets.json if
                    present, otherwise decrypts ./config/dev/secrets.enc.json
                    with sops. Paths ending in .enc.json are decrypted via sops.
  -h, --help        Show this help message.
EOF
}

USE_SECRETS=false
SECRETS_PATH=""

while [[ $# -gt 0 ]]; do
  case "$1" in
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
BASE_CONFIG="${WORK_DIR}/config/dev/core.json"

if [[ ! -f "$BASE_CONFIG" ]]; then
  echo "Config file not found: $BASE_CONFIG" >&2
  exit 1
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
    if [[ -f "${WORK_DIR}/config/dev/secrets.json" ]]; then
      SECRETS_PATH="${WORK_DIR}/config/dev/secrets.json"
    elif [[ -f "${WORK_DIR}/config/dev/secrets.enc.json" ]]; then
      SECRETS_PATH="${WORK_DIR}/config/dev/secrets.enc.json"
    else
      echo "Secrets file not found: expected ${WORK_DIR}/config/dev/secrets.json or ${WORK_DIR}/config/dev/secrets.enc.json" >&2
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
