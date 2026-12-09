#!/bin/bash
set -e

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)
PROJECT_DIR="${SCRIPT_DIR}/../"

# Check the npm package version is set
if [ "$npm_package_version" == "" ]; then
  echo "Error: npm_package_version is not set in package.json"
  exit 1
else
  echo "Package version during build: '${npm_package_version}'"
fi

# Same fallbacks as parseAppEnv. A generated app/.env sets each key. A clean
# turbo build, or an older .env that only has the long/short title, still
# gets a launcher name. App id matches capacitor.config.dist.json.
long_title="${VITE_APP_LONG_TITLE:-${VITE_APP_NAME:-FAIMS}}"
short_title="${VITE_APP_SHORT_TITLE:-$long_title}"
export VITE_NATIVE_SELECTOR_TITLE="${VITE_NATIVE_SELECTOR_TITLE:-$short_title}"
export VITE_APP_CATALOGUE_TITLE="${VITE_APP_CATALOGUE_TITLE:-$long_title}"
export VITE_APP_CATALOGUE_SHORT_TITLE="${VITE_APP_CATALOGUE_SHORT_TITLE:-$short_title}"
export VITE_NATIVE_CAPACITOR_NAME="${VITE_NATIVE_CAPACITOR_NAME:-$long_title}"
export VITE_APP_ID="${VITE_APP_ID:-org.fedarch.faims3}"

xml_escape() (
  shopt -u patsub_replacement 2>/dev/null || true
  local value="$1"
  value=${value//&/&amp;}
  value=${value//</&lt;}
  value=${value//>/&gt;}
  value=${value//\'/&apos;}
  value=${value//\"/&quot;}
  printf '%s' "${value}"
)

LAUNCHER_NAME_XML=$(xml_escape "${VITE_NATIVE_SELECTOR_TITLE}")

echo "Configuring launcher ${VITE_NATIVE_SELECTOR_TITLE}, catalogue ${VITE_APP_CATALOGUE_TITLE} / ${VITE_APP_CATALOGUE_SHORT_TITLE}, id ${VITE_APP_ID}"

# app name, appId, and WebView debugging → capacitor.config.json
# (also honors CAP_ANDROID_ADB_FORWARD / CAP_SERVER_URL)
./bin/generateCapacitorConfig.sh

# public/manifest.json

jq \
  --arg name "${VITE_APP_CATALOGUE_TITLE}" \
  --arg short "${VITE_APP_CATALOGUE_SHORT_TITLE}" \
  '.name = $name | .short_name = $short' \
  ./public/manifest.dist.json >./public/manifest.json

# Launcher label lives in strings.xml (app_name / title_activity_main), not the manifest.
cp android/app/src/main/AndroidManifest-dist.xml ./android/app/src/main/AndroidManifest.xml

# android/app/src/main/res/values/strings.xml

cat <<EOT >./android/app/src/main/res/values/strings.xml
<?xml version='1.0' encoding='utf-8'?>
<resources>
    <string name="app_name">${LAUNCHER_NAME_XML}</string>
    <string name="title_activity_main">${LAUNCHER_NAME_XML}</string>
    <string name="custom_url_scheme">${VITE_APP_ID}</string>
</resources>
EOT

## Now run the asset generation script

THEME=${VITE_THEME:-default}

echo "Generating assets for ${THEME} theme"

pnpm dlx sssf-capacitor-assets generate --assetPath "./public/base-assets/${THEME}" \
  --pwaManifestPath ./public/manifest.json \
  --iconBackgroundColorDark '#001d34' \
  --splashBackgroundColorDark '#001d34'

## capacitor-assets can put the pwa icons in the wrong place sometimes
if test -f icons/icon-192.png; then
  echo "Moving icons into public"
  mkdir -p ./public/assets
  mv icons ./public/assets/icons
fi

## copy the icons over to web/ as well (check they exist first)
if test -f ./public/assets/icons/icon-192.png; then
  rm -rf ../web/public/assets/icons
  mkdir -p ../web/public/assets/
  cp -r ./public/assets/icons ../web/public/assets/icons
fi

## Copy theme logos to the Sphinx user documentation
DOCS_LOGO_DIR="../docs/user/_static/img"
mkdir -p "$DOCS_LOGO_DIR"
for theme_dir in ./public/base-assets/*/; do
  theme_name=$(basename "$theme_dir")
  logo="${theme_dir}logo.png"
  if test -f "$logo"; then
    cp "$logo" "${DOCS_LOGO_DIR}/${theme_name}-logo.png"
  else
    echo "Warning: Logo not found for ${theme_name} theme at ${logo}" >&2
  fi
done

# Warn if the loading screen icon was not generated
if ! test -f ./public/assets/icons/icon-512.png; then
  echo "Warning: icon-512.png was not generated, the app loading screen logo may be missing."
fi
