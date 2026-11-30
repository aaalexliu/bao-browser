#!/usr/bin/env bash
# Make Bao.dmg from a built Bao.app: a window with Bao's icon, an arrow and an Applications link,
# on a background that says "Drag Bao to Applications". Signs the image unless the build is ad-hoc.
# package-app.sh runs it for a local build; mac-release.yml runs it after notarizing the app,
# then notarize-app.sh notarizes and staples the image.
# usage: make-dmg.sh path/to/Bao.app OUT.dmg
set -euo pipefail
APP="${1:?usage: make-dmg.sh path/to/Bao.app OUT.dmg}"
OUT="${2:?usage: make-dmg.sh path/to/Bao.app OUT.dmg}"
HERE="$(cd "$(dirname "$0")" && pwd)"
IDENTITY="${BAO_SIGN_IDENTITY:-bao dev signing}"
DMGBUILD_VERSION=1.6.5
VENV="${BAO_DMGBUILD_VENV:-$HOME/Library/Caches/bao-build/dmgbuild-$DMGBUILD_VERSION}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/bao-dmg.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

if [[ ! -x "$VENV/bin/dmgbuild" ]]; then
  /usr/bin/python3 -m venv "$VENV"
  "$VENV/bin/pip" install --quiet --disable-pip-version-check "dmgbuild==$DMGBUILD_VERSION"
fi
swift "$HERE/dmg-background.swift" "$WORK"
# One TIFF with both sizes, so Finder draws the 2x art on a Retina screen.
tiffutil -cathidpicheck "$WORK/bg.png" "$WORK/bg@2x.png" -out "$WORK/bg.tiff" > /dev/null
rm -f "$OUT"
"$VENV/bin/dmgbuild" -s "$HERE/dmg-settings.py" -D app="$APP" -D background="$WORK/bg.tiff" Bao "$OUT"
# A Developer ID signature needs a timestamp for notarization; a self-signed certificate cannot make one,
# so --timestamp goes with BAO_APPLE_TEAM_ID, as in sign-runtime.sh.
if [[ "$IDENTITY" != "-" ]]; then
  args=(--force --sign "$IDENTITY")
  [[ -z "${BAO_APPLE_TEAM_ID:-}" ]] || args+=(--timestamp)
  codesign "${args[@]}" "$OUT"
fi
echo "WROTE $OUT"
