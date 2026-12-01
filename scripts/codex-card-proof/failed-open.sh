#!/usr/bin/env bash
# Checks that the Codex proof fails when Bao's task did not run as scripted, instead of saving shots of a broken task.
#
# Usage: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/codex-card-proof/failed-open.sh [out dir]
#
# Runs run.sh on a copy of plan.json whose start_task opens a closed port, so every step after the open fails as it
# does when Bao's Chrome starts too slowly. Passes when run.sh exits nonzero and says the task did not run as scripted.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
out=${1:-$(mktemp -d /tmp/codex-failed-open.XXXXXX)}
mkdir -p "$out"
copy=$(mktemp -d /tmp/codex-failed-open-repo.XXXXXX)
trap 'rm -rf "$copy"' EXIT
mkdir -p "$copy/scripts" "$copy/desktop"
cp -R "$here" "$here/../claude-card-proof" "$copy/scripts/"
cp -R "$repo/desktop/dist" "$copy/desktop/dist"
sed -i '' 's#http://127.0.0.1:8788/#http://127.0.0.1:9/#' "$copy/scripts/codex-card-proof/plan.json"
grep -q 'http://127.0.0.1:9/' "$copy/scripts/codex-card-proof/plan.json" || { echo "failed-open: could not point the plan at a closed port" >&2; exit 2; }

"$copy/scripts/codex-card-proof/run.sh" "$out" 2>&1 | tee "$out/run.log"
status=${PIPESTATUS[0]}
if ((status != 0)) && grep -q "did not run as scripted" "$out/run.log"; then
  echo "failed-open: PASS, the proof exited $status and named the broken task"
  exit 0
fi
echo "failed-open: FAIL, the proof exited $status without saying the task did not run as scripted" >&2
exit 1
