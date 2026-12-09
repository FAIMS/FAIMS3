#!/bin/bash
# Generate capacitor.config.json from capacitor.config.dist.json.
# Substitutes VITE_NATIVE_CAPACITOR_NAME / VITE_APP_ID, sets iOS and Android WebView
# inspection from VITE_WEB_CONTENTS_DEBUGGING_ENABLED (default false), sets
# the Android bool resource from VITE_SCREEN_CAPTURE_BLOCKED (default false, so
# capture is allowed), and optionally enables live-reload ADB settings when
# CAP_ANDROID_ADB_FORWARD=true or CAP_SERVER_URL is set.

set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)
PROJECT_DIR="${SCRIPT_DIR}/../"
cd "${PROJECT_DIR}"

APP_NAME="${VITE_NATIVE_CAPACITOR_NAME:-APPNAME}"
APP_ID="${VITE_APP_ID:-org.fedarch.faims3}"

# Same boolean vocabulary as @faims3/build-config (true/1/on/yes, false/0/off/no).
# Blank or unset stays off so a production env that omits the key cannot
# leave the risky setting on.
parse_env_bool() {
  local name="$1"
  local default="$2"
  local raw="${!name-$default}"
  raw="$(printf '%s' "${raw}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]' | tr -d "'\"")"
  case "${raw}" in
    true|1|on|yes) printf '%s' true ;;
    false|0|off|no|'') printf '%s' false ;;
    *)
      echo "Error: invalid ${name}='${!name-}'" >&2
      echo "Expected one of: true, 1, on, yes, false, 0, off, no" >&2
      exit 1
      ;;
  esac
}

WEB_CONTENTS_DEBUGGING="$(parse_env_bool VITE_WEB_CONTENTS_DEBUGGING_ENABLED false)"
SCREEN_CAPTURE_BLOCKED="$(parse_env_bool VITE_SCREEN_CAPTURE_BLOCKED false)"

if [ ! -f ./capacitor.config.dist.json ]; then
  echo "Error: capacitor.config.dist.json not found in ${PROJECT_DIR}"
  exit 1
fi

echo "Generating capacitor.config.json (appName=${APP_NAME}, appId=${APP_ID}, webContentsDebuggingEnabled=${WEB_CONTENTS_DEBUGGING}, screenCaptureBlocked=${SCREEN_CAPTURE_BLOCKED})"

jq \
  --arg appName "${APP_NAME}" \
  --arg appId "${APP_ID}" \
  --argjson webContentsDebuggingEnabled "${WEB_CONTENTS_DEBUGGING}" \
  '
    .appId = $appId
    | .appName = $appName
    | .server.iosScheme = $appId
    | .android.webContentsDebuggingEnabled = $webContentsDebuggingEnabled
    | .ios.webContentsDebuggingEnabled = $webContentsDebuggingEnabled
  ' \
  ./capacitor.config.dist.json >./capacitor.config.json

# Optional live-reload / ADB-forward server settings (used by ./dev-adb.sh)
if [ "${CAP_ANDROID_ADB_FORWARD:-}" = "true" ] || [ -n "${CAP_SERVER_URL:-}" ]; then
  DEV_SERVER_URL="${CAP_SERVER_URL:-http://localhost:3000}"
  echo "Enabling Capacitor live-reload server at ${DEV_SERVER_URL}"
  jq --arg url "${DEV_SERVER_URL}" '
    .plugins.CapacitorHttp.enabled = true
    | .server.url = $url
    | .server.cleartext = true
  ' ./capacitor.config.json >./capacitor.config.json.tmp
  mv ./capacitor.config.json.tmp ./capacitor.config.json
fi

# Read natively before the WebView starts; no Capacitor bridge is needed.
cat >./android/app/src/main/res/values/screen_capture.xml <<EOF
<resources>
    <bool name="screen_capture_blocked">${SCREEN_CAPTURE_BLOCKED}</bool>
</resources>
EOF
