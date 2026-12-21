#!/usr/bin/env bash
# Focused harness for generateDevEnv.sh and sync-deployment-config.sh
# (help / missing-file / diff dry-run). Run from the repo root:
#   bash scripts/test/deployment-scripts.test.sh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FAILS=0

assert_eq() {
  local expected="$1"
  local actual="$2"
  local label="$3"
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL: ${label} (expected ${expected}, got ${actual})" >&2
    FAILS=$((FAILS + 1))
  else
    echo "ok: ${label}"
  fi
}

assert_contains() {
  local haystack="$1"
  local needle="$2"
  local label="$3"
  if [[ "$haystack" != *"$needle"* ]]; then
    echo "FAIL: ${label} (missing '${needle}')" >&2
    FAILS=$((FAILS + 1))
  else
    echo "ok: ${label}"
  fi
}

# --- generateDevEnv.sh: missing core.json --------------------------------
GEN_DIR="$(mktemp -d)"
set +e
GEN_OUT="$(cd "$GEN_DIR" && bash "${ROOT_DIR}/scripts/generateDevEnv.sh" 2>&1)"
GEN_CODE=$?
set -e
assert_eq "1" "$GEN_CODE" "generateDevEnv.sh exits 1 when core.json is missing"
assert_contains "$GEN_OUT" "Config file not found" "generateDevEnv.sh reports missing config"

# --- generateDevEnv.sh: --help / unknown flag / --secrets ----------------
GEN_HELP_OUT="$(bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --help)"
assert_contains "$GEN_HELP_OUT" "--secrets" "generateDevEnv.sh --help documents --secrets"
assert_contains "$GEN_HELP_OUT" "--config" "generateDevEnv.sh --help documents --config"
assert_contains "$GEN_HELP_OUT" "-f" "generateDevEnv.sh --help documents -f"

set +e
GEN_BAD_OUT="$(bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --bogus 2>&1)"
GEN_BAD_CODE=$?
set -e
assert_eq "1" "$GEN_BAD_CODE" "generateDevEnv.sh exits 1 on unknown flag"
assert_contains "$GEN_BAD_OUT" "Unknown option" "generateDevEnv.sh reports unknown option"

mkdir -p "${GEN_DIR}/config/dev"
printf '%s\n' '{"couchdb":{"user":"admin"},"branding":{"shortTitle":"Dev"}}' > "${GEN_DIR}/config/dev/core.json"

set +e
GEN_NO_SEC_OUT="$(cd "$GEN_DIR" && bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --secrets 2>&1)"
GEN_NO_SEC_CODE=$?
set -e
assert_eq "1" "$GEN_NO_SEC_CODE" "generateDevEnv.sh --secrets exits 1 when no secrets file exists"
assert_contains "$GEN_NO_SEC_OUT" "Secrets file not found" "generateDevEnv.sh --secrets reports missing secrets file"

printf '%s\n' '{"couchdb":{"password":"super-secret"}}' > "${GEN_DIR}/config/dev/secrets.json"
(
  cd "$GEN_DIR"
  pnpm() {
    local out=""
    while [[ $# -gt 0 ]]; do
      if [[ "$1" == "--out" ]]; then
        out="$2"
        shift 2
      else
        shift
      fi
    done
    mkdir -p "$(dirname "$out")"
    cat > "$out"
  }
  export -f pnpm
  bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --secrets
)
assert_eq "admin" "$(jq -r '.couchdb.user' "${GEN_DIR}/api/.env")" "generateDevEnv.sh --secrets preserves core.json keys"
assert_eq "super-secret" "$(jq -r '.couchdb.password' "${GEN_DIR}/api/.env")" "generateDevEnv.sh --secrets merges secrets.json keys"
assert_eq "super-secret" "$(jq -r '.couchdb.password' "${GEN_DIR}/app/.env")" "generateDevEnv.sh --secrets passes merged config to app"
assert_eq "super-secret" "$(jq -r '.couchdb.password' "${GEN_DIR}/web/.env")" "generateDevEnv.sh --secrets passes merged config to web"
assert_eq "super-secret" "$(jq -r '.couchdb.password' "${GEN_DIR}/docs/.env")" "generateDevEnv.sh --secrets passes merged config to docs"

printf '%s\n' '{"couchdb":{"password":"custom-secret"}}' > "${GEN_DIR}/custom-secrets.json"
(
  cd "$GEN_DIR"
  pnpm() {
    local out=""
    while [[ $# -gt 0 ]]; do
      if [[ "$1" == "--out" ]]; then
        out="$2"
        shift 2
      else
        shift
      fi
    done
    mkdir -p "$(dirname "$out")"
    cat > "$out"
  }
  export -f pnpm
  bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --secrets "${GEN_DIR}/custom-secrets.json"
)
assert_eq "custom-secret" "$(jq -r '.couchdb.password' "${GEN_DIR}/api/.env")" "generateDevEnv.sh --secrets <path> merges explicit secrets file"

# --- generateDevEnv.sh: --config / non-dev confirmation ------------------
mkdir -p "${GEN_DIR}/config/prod"
printf '%s\n' '{"couchdb":{"user":"prod-admin"},"branding":{"shortTitle":"Prod"}}' > "${GEN_DIR}/config/prod/core.json"

set +e
GEN_NO_CONFIG_OUT="$(bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --config 2>&1)"
GEN_NO_CONFIG_CODE=$?
set -e
assert_eq "1" "$GEN_NO_CONFIG_CODE" "generateDevEnv.sh --config without a value exits 1"
assert_contains "$GEN_NO_CONFIG_OUT" "Missing value for --config" "generateDevEnv.sh reports missing --config value"

set +e
GEN_PROD_PROMPT_OUT="$(cd "$GEN_DIR" && bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --config prod 2>&1)"
GEN_PROD_PROMPT_CODE=$?
set -e
assert_eq "1" "$GEN_PROD_PROMPT_CODE" "generateDevEnv.sh --config prod exits 1 without -f on a non-TTY"
assert_contains "$GEN_PROD_PROMPT_OUT" "Are you sure you want to generate a non dev environment" "generateDevEnv.sh warns before generating a non-dev environment"
assert_contains "$GEN_PROD_PROMPT_OUT" "re-run with -f" "generateDevEnv.sh tells headless callers to pass -f"

(
  cd "$GEN_DIR"
  pnpm() {
    local config=""
    local out=""
    while [[ $# -gt 0 ]]; do
      if [[ "$1" == "--config" ]]; then
        config="$2"
        shift 2
      elif [[ "$1" == "--out" ]]; then
        out="$2"
        shift 2
      else
        shift
      fi
    done
    mkdir -p "$(dirname "$out")"
    if [[ "$config" == "-" ]]; then
      cat > "$out"
    else
      cp "$config" "$out"
    fi
  }
  export -f pnpm
  bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --config prod -f
)
assert_eq "prod-admin" "$(jq -r '.couchdb.user' "${GEN_DIR}/api/.env")" "generateDevEnv.sh --config prod -f generates from config/prod/core.json"

(
  cd "$GEN_DIR"
  pnpm() {
    local config=""
    local out=""
    while [[ $# -gt 0 ]]; do
      if [[ "$1" == "--config" ]]; then
        config="$2"
        shift 2
      elif [[ "$1" == "--out" ]]; then
        out="$2"
        shift 2
      else
        shift
      fi
    done
    mkdir -p "$(dirname "$out")"
    if [[ "$config" == "-" ]]; then
      cat > "$out"
    else
      cp "$config" "$out"
    fi
  }
  export -f pnpm
  bash "${ROOT_DIR}/scripts/generateDevEnv.sh" --config config/dev
)
assert_eq "admin" "$(jq -r '.couchdb.user' "${GEN_DIR}/api/.env")" "generateDevEnv.sh --config config/dev generates without a non-dev prompt"

# --- sync-deployment-config.sh: help / missing env -----------------------
HELP_OUT="$("${ROOT_DIR}/scripts/sync-deployment-config.sh" --help)"
assert_contains "$HELP_OUT" "push|pull|diff" "sync --help prints usage"

set +e
MISSING_OUT="$("${ROOT_DIR}/scripts/sync-deployment-config.sh" diff 2>&1)"
MISSING_CODE=$?
set -e
assert_eq "1" "$MISSING_CODE" "sync diff without environment exits 1"
assert_contains "$MISSING_OUT" "Usage:" "sync diff without environment prints usage"

# --- sync-deployment-config.sh: diff dry-run -----------------------------
WORK="$(mktemp -d)"
trap 'rm -rf "$GEN_DIR" "$WORK"' EXIT

mkdir -p "${WORK}/repo/configs/harness"
git -C "${WORK}/repo" init -b main >/dev/null
printf '%s\n' '{"branding":{"appName":"Harness"}}' > "${WORK}/repo/configs/harness/core.json"
git -C "${WORK}/repo" add configs/harness/core.json
git -C "${WORK}/repo" -c user.name=test -c user.email=test@example.com commit -m 'seed' >/dev/null
git init --bare -b main "${WORK}/origin.git" >/dev/null
git -C "${WORK}/repo" remote add origin "${WORK}/origin.git"
git -C "${WORK}/repo" push -u origin main >/dev/null

mkdir -p "${WORK}/local/harness"
cp "${WORK}/repo/configs/harness/core.json" "${WORK}/local/harness/core.json"

CACHE="${WORK}/cache.json"
set +e
DIFF_SAME_OUT="$(
  FAIMS_CONFIG_REPO_CACHE="$CACHE" \
    "${ROOT_DIR}/scripts/sync-deployment-config.sh" diff harness \
    --repo-path "${WORK}/repo" \
    --local-root "${WORK}/local" \
    --config-path configs \
    --no-artifacts \
    --force 2>&1
)"
DIFF_SAME_CODE=$?
set -e
assert_eq "0" "$DIFF_SAME_CODE" "sync diff exits 0 when core.json matches"
assert_contains "$DIFF_SAME_OUT" "no changes pending" "sync diff reports no pending changes"

printf '%s\n' '{"branding":{"appName":"Changed"}}' > "${WORK}/local/harness/core.json"
set +e
DIFF_CHANGED_OUT="$(
  FAIMS_CONFIG_REPO_CACHE="$CACHE" \
    "${ROOT_DIR}/scripts/sync-deployment-config.sh" diff harness \
    --repo-path "${WORK}/repo" \
    --local-root "${WORK}/local" \
    --config-path configs \
    --no-artifacts \
    --force 2>&1
)"
DIFF_CHANGED_CODE=$?
set -e
assert_eq "1" "$DIFF_CHANGED_CODE" "sync diff exits 1 when core.json differs"
assert_contains "$DIFF_CHANGED_OUT" "CHANGED" "sync diff reports a changed core.json"

# --- sync-deployment-config.sh: cache resolution -------------------------
set +e
DIFF_CACHED_OUT="$(
  FAIMS_CONFIG_REPO_CACHE="$CACHE" \
    "${ROOT_DIR}/scripts/sync-deployment-config.sh" diff harness \
    --local-root "${WORK}/local" \
    --config-path configs \
    --no-artifacts \
    --force 2>&1
)"
DIFF_CACHED_CODE=$?
set -e
assert_eq "1" "$DIFF_CACHED_CODE" "sync diff resolves repo from .config-repo.json cache"
assert_contains "$DIFF_CACHED_OUT" "Using cached config repo for 'harness'" "sync diff logs cached repo lookup"

# --- sync-deployment-config.sh: push (core.json + aws.json) --------------
printf '%s\n' '{"stackName":"HarnessStack"}' > "${WORK}/local/harness/aws.json"
git -C "${WORK}/repo" config user.name test
git -C "${WORK}/repo" config user.email test@example.com
PUSH_OUT="$(
  FAIMS_CONFIG_REPO_CACHE="$CACHE" \
    "${ROOT_DIR}/scripts/sync-deployment-config.sh" push harness \
    --repo-path "${WORK}/repo" \
    --local-root "${WORK}/local" \
    --config-path configs \
    --no-artifacts \
    --force 2>&1
)"
assert_contains "$PUSH_OUT" "Done: pushed changes to configs/harness/" "sync push commits and pushes core.json + aws.json"
assert_eq '{"branding":{"appName":"Changed"}}' "$(cat "${WORK}/repo/configs/harness/core.json")" "sync push updated remote core.json"
assert_eq '{"stackName":"HarnessStack"}' "$(cat "${WORK}/repo/configs/harness/aws.json")" "sync push created remote aws.json"

# --- sync-deployment-config.sh: pull + tracked artifact sync -------------
mkdir -p "${WORK}/pull-local"
PULL_OUT="$(
  FAIMS_CONFIG_REPO_CACHE="$CACHE" \
    "${ROOT_DIR}/scripts/sync-deployment-config.sh" pull harness \
    --config-repo "${WORK}/origin.git" \
    --local-root "${WORK}/pull-local" \
    --config-path configs \
    --no-artifacts 2>&1
)"
assert_contains "$PULL_OUT" "Pulled config mirror into ${WORK}/pull-local/harness" "sync pull clones from bare origin and mirrors files"
assert_eq '{"branding":{"appName":"Changed"}}' "$(cat "${WORK}/pull-local/harness/core.json")" "sync pull mirrored core.json"
assert_eq '{"stackName":"HarnessStack"}' "$(cat "${WORK}/pull-local/harness/aws.json")" "sync pull mirrored aws.json"

if [[ "$FAILS" -gt 0 ]]; then
  echo "${FAILS} assertion(s) failed" >&2
  exit 1
fi
echo "All deployment-script checks passed."
