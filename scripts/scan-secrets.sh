#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
  echo "secrets: this clone is shallow; run git fetch --unshallow" >&2
  exit 1
fi
log=$(mktemp)
trap 'rm -f "$log"' 0
status=0
gitleaks git --log-opts="--diff-merges=first-parent HEAD" --redact --verbose --no-banner --no-color --ignore-gitleaks-allow . >"$log" 2>&1 || status=$?
cat "$log"
if grep -Eq ' (ERR|FTL) | INF 0 commits scanned' "$log"; then
  echo "secrets: gitleaks did not read the history" >&2
  exit 1
fi
exit "$status"
