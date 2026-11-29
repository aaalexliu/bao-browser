#!/usr/bin/env bash
# Show how Claude Desktop draws Bao's cards, with no Claude sign-in.
#
# Usage: scripts/claude-card-proof/run.sh [out dir]
#
# Clones the Tart VM bao-vm (or $CLAUDE_CARD_PROOF_BASE_VM), puts this Mac's Claude.app and this checkout's
# desktop/dist in it, and starts Claude Desktop in third-party mode against gateway.mjs, a local stand-in for
# the model that plays plan.json. Bao runs a real task on fixture.html, and the script saves a window shot of
# Claude after each card draws. Build first with `npm run build:desktop`. The VM is deleted on exit.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
out=${1:-$(mktemp -d /tmp/claude-card-proof.XXXXXX)}
base=${CLAUDE_CARD_PROOF_BASE_VM:-bao-vm}
vm=claude-card-proof-$$
names=(1-open 2-snapshot 3-click 4-click-failed 5-error-no-app 6-finish)

die() { echo "claude-card-proof: $*" >&2; exit 1; }
say() { echo "$(date +%H:%M:%S) $*"; }
vx() { tart exec "$vm" "$@"; }
vxi() { tart exec -i "$vm" "$@"; }
# Waits up to $1 seconds for the command after it to succeed.
until_ok() { local deadline=$((SECONDS + $1)); shift; until "$@" > /dev/null 2>&1; do ((SECONDS < deadline)) || return 1; sleep 2; done; }
button() { vx agent-desktop find --app Claude --role button --name "$1" --exact | jq -er '.data.matches[0].ref_id'; }

[[ -d /Applications/Claude.app ]] || die "no /Applications/Claude.app on this Mac"
[[ -f "$repo/desktop/dist/desktop/src/app/cli.js" ]] || die "no desktop/dist; run npm run build:desktop"
tart list --format json | jq -e --arg b "$base" 'any(.[]; .Name == $b)' > /dev/null || die "no Tart VM named $base"
mkdir -p "$out"
# macOS runs at most two VMs at once, and other leads use them too, so another lead can take the
# free slot between the check and the start. Then `tart run` exits, and the script waits again.
slot() { (($(tart list --format json | jq '[.[] | select(.State == "running")] | length') < 2)); }
boot() {
  slot || say "waiting for one of the two running Tart VMs to stop"
  until_ok 10800 slot || die "two Tart VMs stayed running for three hours"
  (nohup tart run --no-graphics "$vm" >> "$out/vm.log" 2>&1 &)
  local deadline=$((SECONDS + 240))
  until vx true > /dev/null 2>&1; do
    sleep 3
    pgrep -qf "tart run --no-graphics $vm" || return 1
    ((SECONDS < deadline)) || die "the VM did not boot in 4 minutes; see $out/vm.log"
  done
}

cleanup() {
  local status=$?
  if ((status != 0)); then
    vx sh -c 'screencapture -x /tmp/last-screen.png && cat /tmp/last-screen.png' > "$out/last-screen.png" 2> /dev/null
    [[ -s "$out/last-screen.png" ]] && echo "the screen at exit: $out/last-screen.png" >&2
  fi
  vx sh -c 'cd ~/proof/state && tar -cf - *.log *.jsonl' 2>/dev/null | tar -C "$out" -xf - 2>/dev/null || true
  tart stop "$vm" > /dev/null 2>&1 || true
  tart delete "$vm" > /dev/null 2>&1 || true
}
trap cleanup EXIT

say "cloning $base into $vm"
tart clone "$base" "$vm"
# A tall screen keeps the newest card whole in the chat. Ten more GB keeps Claude's low-disk notice off it.
tart set "$vm" --memory 4096 --display 1200x1800 --disk-size 60
for attempt in 1 2 3 4 5; do
  boot && break
  ((attempt < 5)) || die "$vm stopped before it booted five times; see $out/vm.log"
  say "$vm stopped before it booted; trying again"
done

say "copying Claude.app and this checkout's Bao into the VM"
vx rm -rf /Applications/Claude.app
tar -C /Applications -cf - Claude.app | vxi tar -C /Applications -xf -
vx xattr -dr com.apple.quarantine "/Applications/Google Chrome.app"
vx sh -c 'rm -rf ~/bao-dev && cp -R /Applications/Bao.app/Contents/Resources ~/bao-dev'
tar -C "$repo/desktop/dist/desktop/src" -cf - . | vxi sh -c 'tar -C ~/bao-dev/bao/src -xf -'
tar -C "$repo/desktop/dist/shared" -cf - . | vxi sh -c 'tar -C ~/bao-dev/shared -xf -'
tar -C "$here" -cf - gateway.mjs plan.json fixture.html | vxi sh -c 'mkdir -p ~/proof/state && tar -C ~/proof -xf -'
vxi sh < "$here/vm-setup.sh"

say "starting Claude Desktop in third-party mode"
until_ok 120 button Continue || die "Claude did not show its gateway welcome screen"
vx agent-desktop click "$(button Continue)" > /dev/null
until_ok 60 vx agent-desktop find --app Claude --role textfield || die "Claude did not open a chat"
sleep 3
claude_window() { vx agent-desktop list-windows --app Claude | jq -er '[.data[]? | select(.title == "Claude")][0].id'; }
until_ok 60 claude_window || die "found no Claude window"
window=$(claude_window)
vx agent-desktop move-window --app Claude --window-id "$window" --x 0 --y 30 > /dev/null
vx agent-desktop resize-window --app Claude --window-id "$window" --width 1150 --height 1760 > /dev/null || true
textfield() { vx agent-desktop find --app Claude --role textfield | jq -er '.data.matches[0].ref_id'; }
prompted() { vx sh -c "grep -q 'reply mcp__bao__agent_browser' ~/proof/state/gateway.log"; }
vx sh -c 'echo "Add blueberries to the cart on the local fruit stand page with Bao." | pbcopy'
# The first message box can take a while to accept input, so try three times.
for attempt in 1 2 3; do
  vx agent-desktop click "$(textfield)" > /dev/null
  vx agent-desktop press cmd+a --headed > /dev/null
  vx agent-desktop press cmd+v --headed > /dev/null
  vx agent-desktop press return --headed > /dev/null
  until_ok 120 prompted && break
  ((attempt < 3)) || die "Claude did not send the prompt to the gateway"
done

for i in "${!names[@]}"; do
  step=$((i + 1))
  say "waiting for card $step (${names[$i]})"
  deadline=$((SECONDS + 240))
  # Claude asks once per tool before it runs it; "Allow for this task" takes two presses of its shortcut.
  until vx sh -c "test -e ~/proof/state/held-$step"; do
    ((SECONDS < deadline)) || die "card $step never came back to the gateway; see $out/gateway.log"
    if button "Allow for this task" > /dev/null 2>&1; then
      vx open -a Claude
      vx agent-desktop press shift+cmd+return --headed > /dev/null
      sleep 1
      vx agent-desktop press shift+cmd+return --headed > /dev/null
    fi
    sleep 2
  done
  sleep 12
  # Claude can leave the newest card's top above the fold. Scroll to the end of the chat over its right
  # margin, since the wheel does not scroll the chat over a card.
  vx agent-desktop mouse-wheel --headed --x 1130 --y 900 --dy=-60 >> "$out/agent-desktop.log" 2>&1 || say "could not scroll the chat; see $out/agent-desktop.log"
  sleep 2
  # Claude can redraw its window under a new id, so look it up for each shot.
  window=$(claude_window)
  vx screencapture -x -o -l "${window#w-}" "/tmp/card-$step.png"
  vx cat "/tmp/card-$step.png" > "$out/${names[$i]}.png"
  vx sh -c "touch ~/proof/state/release-$step"
done

until_ok 60 vx sh -c "grep -q 'reply \"Added blueberries' ~/proof/state/gateway.log" || die "Claude did not finish the chat"
say "saved in $out:"
ls -1 "$out"/*.png
