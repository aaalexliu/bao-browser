#!/bin/sh
# Shoots a receipt with the agent's changes against a past run in the real Bao.app window, for a build before the change and
# one after it, inside a Tart VM, so it works while this Mac sits at the lock screen.
#
# Usage: vm-slot run KEY --memory 4096 --display 1600x1300 -- scripts/receipt-plan-proof/run.sh <before dist> <after dist> [out dir] [pictures dir]
#
# Each dist is a BAO_DIST folder holding Bao.app from desktop/packaging/macos/package-app.sh. plant.cjs writes the Library
# (build this checkout first). The out folder gets before-receipt.png, after-receipt.png, and after-open.png with the first change opened.
set -eu
[ -n "${TART_VM:-}" ] || { echo "receipt-plan-proof: run me under vm-slot" >&2; exit 64; }
here=$(cd "$(dirname "$0")" && pwd)
before=$1; after=$2; out=${3:-/tmp/receipt-plan-proof}; pictures=${4:-}
vm=$TART_VM
x() { tart exec "$vm" "$@"; }
# tart exec runs without Homebrew on PATH.
ad=/opt/homebrew/bin/agent-desktop
rm -rf "$out"; mkdir -p "$out/home/Library/Application Support/bao"
node "$here/plant.cjs" "$out/home/Library/Application Support/bao" "$pictures"
i=0; until x true 2> /dev/null || [ $i -ge 60 ]; do sleep 2; i=$((i + 1)); done
tar -C "$before" -cf - Bao.app | tart exec -i "$vm" sh -c 'mkdir -p ~/before && tar -C ~/before -xf -'
tar -C "$after" -cf - Bao.app | tart exec -i "$vm" sh -c 'mkdir -p ~/after && tar -C ~/after -xf -'
tar -C "$out" -cf - home | tart exec -i "$vm" sh -c 'rm -rf /tmp/home && tar -C /tmp -xf -'
for which in before after; do
  # Each build gets its own copy of the Library, so one app's writes cannot change what the other shows.
  x sh -c "rm -rf /tmp/h-$which && cp -R /tmp/home /tmp/h-$which"
  x open -n --env HOME="/tmp/h-$which" --env BAO_PORT=4797 -a "/Users/admin/$which/Bao.app"
  i=0; until x curl -s -o /dev/null http://127.0.0.1:4797/ || [ $i -ge 60 ]; do sleep 1; i=$((i + 1)); done
  sleep 4
  pid=$(x pgrep -f "/$which/Bao.app/Contents/MacOS/bao\$" | head -1)
  w=$(x "$ad" list-windows --app Bao | jq -r --argjson p "$pid" '.data[] | select(.pid == $p and .title == "Bao") | .id' | head -1)
  x "$ad" move-window --app Bao --window-id "$w" --x 0 --y 30 > /dev/null || true
  x "$ad" resize-window --app Bao --window-id "$w" --width 1400 --height 1100 > /dev/null || true
  sleep 3
  # The newest run opens first: the run with the plan.
  x screencapture -x -o -l "${w#w-}" /tmp/shot.png
  x cat /tmp/shot.png > "$out/$which-receipt.png"
  if [ "$which" = after ]; then
    xy=$(x "$ad" find --app Bao --window-id "$w" --role disclosure --name "Skip the 85 page reads" | jq -r '.data.matches[0].bounds | "\((.x + 20) | floor),\((.y + .height / 2) | floor)"')
    x "$ad" mouse-click --headed --xy "$xy" > /dev/null
    sleep 3
    x screencapture -x -o -l "${w#w-}" /tmp/shot.png
    x cat /tmp/shot.png > "$out/after-open.png"
  fi
  x kill "$pid" || true
  sleep 2
done
rm -rf "$out/home"
ls -la "$out"
