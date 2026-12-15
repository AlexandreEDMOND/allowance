#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Builds the extension zip and installs it for the current user.
#   ./install.sh          build + install
#   ./install.sh --pack   build only (writes build/<uuid>.shell-extension.zip)
set -euo pipefail

cd "$(dirname "$0")"
UUID=$(python3 -c 'import json; print(json.load(open("src/metadata.json"))["uuid"])')
DOMAIN="$UUID"
BUILD=build
STAGE="$BUILD/stage"

rm -rf "$BUILD"
mkdir -p "$STAGE"
cp -r src/. "$STAGE/"

# Translations, compiled without needing gettext installed.
for po in po/*.po; do
  lang=$(basename "$po" .po)
  mkdir -p "$STAGE/locale/$lang/LC_MESSAGES"
  python3 tools/po2mo.py "$po" "$STAGE/locale/$lang/LC_MESSAGES/$DOMAIN.mo"
done

gnome-extensions pack "$STAGE" --force --out-dir="$BUILD" \
  --extra-source=lib --extra-source=locale
ZIP="$BUILD/$UUID.shell-extension.zip"
echo "Built $ZIP"

if [[ "${1:-}" == "--pack" ]]; then
  exit 0
fi

gnome-extensions install --force "$ZIP"
echo
echo "Installed. On Wayland, log out and back in, then run:"
echo "  gnome-extensions enable $UUID"
