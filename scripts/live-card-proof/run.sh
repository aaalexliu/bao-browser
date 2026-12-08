#!/usr/bin/env bash
# Show start_task's one live card in Claude Desktop with no Claude sign-in: after a turn of seven browser calls, and
# during the sign-in wait the next turn starts. agent_browser draws no card, so the shots also show how Claude draws
# those calls.
#
# Usage: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/live-card-proof/run.sh [out dir]
#
# Runs in the Tart VM that vm-slot boots from bao-vm and names in $TART_VM. A tall screen keeps the newest card
# whole in the chat, and ten more GB of disk keeps Claude's low-disk notice off it. The script puts this Mac's
# Claude.app and this checkout's desktop/dist in the VM, and starts Claude Desktop in third-party mode against
# gateway.mjs, a local stand-in for the model that plays plan.json. Bao runs a real task on fixture.html: turn 1 is
# start_task and six agent_browser calls, turn 2 opens signin.html, which stops for the owner. After each turn the
# script saves a window shot with the start_task card whole. Build first with `npm run build:desktop`. vm-slot
# deletes the VM when the script ends. Then `node scripts/live-card-proof/check-cut.mjs <out dir>` checks that the
# model got Bao's instructions and tool text whole.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
base="$here/../claude-card-proof"
repo=$(cd "$here/../.." && pwd)

die() { echo "live-card-proof: $*" >&2; exit 1; }
say() { echo "$(date +%H:%M:%S) $*"; }
vx() { tart exec "$vm" "$@"; }
vxi() { tart exec -i "$vm" "$@"; }
# Waits up to $1 seconds for the command after it to succeed.
until_ok() { local deadline=$((SECONDS + $1)); shift; until "$@" > /dev/null 2>&1; do ((SECONDS < deadline)) || return 1; sleep 2; done; }
button() { vx agent-desktop find --app Claude --role button --name "$1" --exact | jq -er '.data.matches[0].ref_id'; }

vm=${TART_VM:-}
[[ -n $vm ]] || die "run me under vm-slot: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- $0 $*"
[[ -d /Applications/Claude.app ]] || die "no /Applications/Claude.app on this Mac"
[[ -f "$repo/desktop/dist/desktop/src/app/cli.js" ]] || die "no desktop/dist; run npm run build:desktop"
out=${1:-$(mktemp -d /tmp/live-card-proof.XXXXXX)}
mkdir -p "$out"

cleanup() {
  local status=$?
  if ((status != 0)); then
    vx sh -c 'screencapture -x /tmp/last-screen.png && cat /tmp/last-screen.png' > "$out/last-screen.png" 2> /dev/null
    [[ -s "$out/last-screen.png" ]] && echo "the screen at exit: $out/last-screen.png" >&2
  fi
  vx sh -c 'cd ~/proof/state && tar -cf - *.log *.jsonl' 2>/dev/null | tar -C "$out" -xf - 2>/dev/null || true
}
trap cleanup EXIT

say "copying Claude.app and this checkout's Bao into the VM"
vx rm -rf /Applications/Claude.app
tar -C /Applications -cf - Claude.app | vxi tar -C /Applications -xf -
vx xattr -dr com.apple.quarantine "/Applications/Google Chrome.app"
vx sh -c 'rm -rf ~/bao-dev && cp -R /Applications/Bao.app/Contents/Resources ~/bao-dev'
tar -C "$repo/desktop/dist/desktop/src" -cf - . | vxi sh -c 'tar -C ~/bao-dev/bao/src -xf -'
tar -C "$repo/desktop/dist/shared" -cf - . | vxi sh -c 'tar -C ~/bao-dev/shared -xf -'
tar -C "$base" -cf - gateway.mjs fixture.html | vxi sh -c 'mkdir -p ~/proof/state && tar -C ~/proof -xf -'
tar -C "$here" -cf - plan.json signin.html | vxi sh -c 'tar -C ~/proof -xf -'
vxi sh < "$base/vm-setup.sh"

say "starting Claude Desktop in third-party mode"
until_ok 120 button Continue || die "Claude did not show its gateway welcome screen"
vx agent-desktop click "$(button Continue)" > /dev/null
until_ok 60 vx agent-desktop find --app Claude --role textfield || die "Claude did not open a chat"
# Claude Desktop opens its own connection to Bao (the one without "roots"). Now and then its first start
# opens that connection without the MCP Apps capability, and the chat then shows "Unable to reach bao"
# instead of a card; a restart fixes it.
apps_ready() { vx sh -c "grep '\"method\":\"initialize\"' ~/proof/state/mcp-in.jsonl | grep -v roots | tail -1 | grep -q io.modelcontextprotocol/ui"; }
for attempt in 1 2 3; do
  until_ok 60 apps_ready && break
  ((attempt < 3)) || die "Claude Desktop kept connecting to Bao without the MCP Apps capability; see $out/mcp-in.jsonl"
  say "Claude connected to Bao without MCP Apps; restarting Claude"
  vx osascript -e 'quit app "Claude"'
  sleep 5
  vx open -a Claude
  until_ok 60 vx agent-desktop find --app Claude --role textfield || die "Claude did not open a chat after a restart"
done
sleep 3
claude_window() { vx agent-desktop list-windows --app Claude | jq -er '[.data[]? | select(.title == "Claude")][0].id'; }
until_ok 60 claude_window || die "found no Claude window"
window=$(claude_window)
vx agent-desktop move-window --app Claude --window-id "$window" --x 0 --y 30 > /dev/null
vx agent-desktop resize-window --app Claude --window-id "$window" --width 1150 --height 1760 > /dev/null || true
textfield() { vx agent-desktop find --app Claude --role textfield | jq -er '.data.matches[0].ref_id'; }
gateway_has() { vx sh -c "grep -qF '$1' ~/proof/state/gateway.log"; }
# Whether the person's latest message to the gateway reads $1 exactly.
gateway_got() { vx sh -c "grep ' person ' ~/proof/state/gateway.log | tail -1 | grep -qF '\"$1\"'"; }
# One card per turn: Claude pins each new message to the top of the chat, so the card drawn after it sits
# whole under it. The message box can take a while to accept input, so try three times. The VM shares its
# clipboard with this Mac, so type the message: a paste would replace this Mac's clipboard, and two proof VMs at
# once would paste each other's messages. --interval-ms sends real keystrokes, which Electron apps take where plain
# `type` does not.
send() {
  for attempt in 1 2 3; do
    vx agent-desktop click "$(textfield)" > /dev/null
    vx agent-desktop press cmd+a --headed > /dev/null
    vx agent-desktop press delete --headed > /dev/null
    vx agent-desktop type --headed --interval-ms 15 "$(textfield)" "$1" > /dev/null || continue
    vx agent-desktop press return --headed > /dev/null
    if until_ok 120 gateway_has "$2"; then
      gateway_got "$1" && return 0
      die "Claude sent another message than \"$1\"; see $out/gateway.log"
    fi
  done
  die "Claude did not send \"$1\" to the gateway"
}
# The page after turn 1's last call, command-7 (start_task's open is command-1), is the picture the card should show.
picture_asked() { vx sh -c "grep open_browser_picture ~/proof/state/mcp-in.jsonl | grep -qF '\"step_id\":\"$1\"'"; }
names=(1-one-card 2-owner-wait)
# Claude can redraw its window under a new id, so look it up for each shot, and try again when the id went stale.
shoot() {
  local window
  for _ in 1 2 3; do
    window=$(claude_window) && vx screencapture -x -o -l "${window#w-}" "/tmp/$1.png" && vx cat "/tmp/$1.png" > "$out/$1.png" && return 0
    sleep 2
  done
  die "could not shoot Claude's window for $1"
}
for turn in 1 2; do
  prompt="Bao card proof, card $turn"
  say "turn $turn (${names[$((turn - 1))]}): sending \"$prompt\""
  send "$prompt" "call $turn "
  deadline=$((SECONDS + 300))
  # Claude asks before it runs a tool; "Allow for this task" takes two presses of its shortcut.
  until vx sh -c "test -e ~/proof/state/held-$turn"; do
    if ((SECONDS >= deadline)); then
      vx agent-desktop find --app Claude --role button > "$out/buttons.json" 2>&1 || true
      die "turn $turn never came back to the gateway; see $out/gateway.log and $out/buttons.json"
    fi
    if allow=$(button "Allow once" 2> /dev/null); then
      echo "pressing Allow once ($allow)" >&2
      vx agent-desktop click "$allow" > /dev/null || echo "Allow once click failed" >&2
    elif button "Allow for this task" > /dev/null 2>&1; then
      echo "pressing Allow for this task" >&2
      vx agent-desktop press shift+cmd+return --headed > /dev/null
      sleep 1
      vx agent-desktop press shift+cmd+return --headed > /dev/null
    fi
    sleep 2
  done
  if ((turn == 1)); then
    until_ok 90 picture_asked command-7 || say "the card never asked for command-7's picture; the shot shows what it has"
    sleep 6
  else
    # The card reads the run every 3 s; give it two reads after the sign-in stop.
    sleep 10
  fi
  # The one card sits in turn 1, at the top of the chat. The chat's title repeats turn 1's words, so scroll to
  # the top instead of looking the message up.
  # The sign-in page brings Bao's Chrome window to the front, over the chat; bring Claude back first. Claude drops
  # wheel events sent back to back, so pace them.
  vx open -a Claude
  sleep 2
  for _ in $(seq 1 40); do vx agent-desktop mouse-wheel --headed --x 1130 --y 900 --dy=3 > /dev/null; sleep 0.5; done
  sleep 2
  shoot "${names[$((turn - 1))]}"
  if ((turn == 1)); then
    # Claude folds the calls that draw no card into one "Working on it" row; open it to show them.
    if row=$(vx agent-desktop find --app Claude --name "Working on it" | jq -er '.data.matches[0].ref_id'); then
      vx agent-desktop click "$row" > /dev/null || echo "could not open the folded calls" >&2
      sleep 3
      shoot 1b-calls-opened
    else echo "found no folded calls row" >&2; fi
  fi
  vx sh -c "touch ~/proof/state/release-$turn"
  until_ok 60 gateway_has "text \"Card $turn is drawn.\"" || die "Claude did not finish turn $turn"
done

say "saved in $out:"
ls -1 "$out"/*.png
