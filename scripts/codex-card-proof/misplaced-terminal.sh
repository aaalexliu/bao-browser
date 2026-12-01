#!/usr/bin/env bash
# Checks that the Codex proof's CLI shots come out full size when Terminal's window misses its move to (0, 30).
#
# Usage: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/codex-card-proof/misplaced-terminal.sh once|always [out dir]
#
# Runs a copy of run.sh whose Terminal move goes to (120, 236), Terminal's own spot for a new window, as the move did
# when it had not landed: the resize then stops at the screen's edge, and the shots come out 2160x3128 px, not
# 2398x3398. With `once` only the first move misses, and the check passes when run.sh exits 0 with every cli-*.png and
# cli-inline-*.png at 2398x3398 px. With `always` every move misses, and it passes when run.sh exits nonzero and says
# Terminal's window did not take its size.
set -uo pipefail

mode=${1:-}
[[ $mode == once || $mode == always ]] || { echo "usage: $0 once|always [out dir]" >&2; exit 64; }
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
out=${2:-$(mktemp -d /tmp/codex-misplaced-terminal.XXXXXX)}
mkdir -p "$out"
copy=$(mktemp -d /tmp/codex-misplaced-terminal-repo.XXXXXX)
trap 'rm -rf "$copy"' EXIT
mkdir -p "$copy/scripts" "$copy/desktop"
cp -R "$here" "$here/../claude-card-proof" "$copy/scripts/"
cp -R "$repo/desktop/dist" "$copy/desktop/dist"
# The copy asks misplace for the Terminal move's position.
sed -i '' 's#\(move-window --app Terminal .*\)--x 0 --y 30#\1$(misplace)#' "$copy/scripts/codex-card-proof/run.sh"
grep -q 'move-window --app Terminal .*$(misplace)' "$copy/scripts/codex-card-proof/run.sh" || { echo "misplaced-terminal: could not change Terminal's move" >&2; exit 2; }
export MISPLACE_MODE=$mode MISPLACE_MARK="$copy/missed"
misplace() {
  if [[ $MISPLACE_MODE == always || ! -e $MISPLACE_MARK ]]; then
    touch "$MISPLACE_MARK"
    echo "--x 120 --y 236"
  else
    echo "--x 0 --y 30"
  fi
}
export -f misplace

"$copy/scripts/codex-card-proof/run.sh" "$out" 2>&1 | tee "$out/run.log"
status=${PIPESTATUS[0]}
if [[ $mode == once ]]; then
  sizes=$(for f in "$out"/cli-*.png; do sips -g pixelWidth -g pixelHeight "$f" | awk '/pixelWidth/ {w = $2} /pixelHeight/ {print w "x" $2}'; done | sort | uniq -c | xargs)
  if ((status == 0)) && [[ $sizes == "14 2398x3398" ]]; then
    echo "misplaced-terminal: PASS, every CLI shot is 2398x3398 px"
    exit 0
  fi
  echo "misplaced-terminal: FAIL, the proof exited $status with CLI shots: ${sizes:-none}" >&2
  exit 1
fi
if ((status != 0)) && grep -q "Terminal's window did not take" "$out/run.log"; then
  echo "misplaced-terminal: PASS, the proof exited $status and said Terminal's window did not take its size"
  exit 0
fi
echo "misplaced-terminal: FAIL, the proof exited $status without saying Terminal's window did not take its size" >&2
exit 1
