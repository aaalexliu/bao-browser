#!/usr/bin/env bash
# Show the step list in Claude Desktop with no Claude sign-in: start_task and 21 browser calls in one chat turn,
# get_run's run card, then See all 22 steps in full screen, newest first and then oldest first.
#
# Usage: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/run-card-proof/steps.sh [out dir]
#
# The VM, Claude Desktop and gateway set-up are ../live-card-proof/run.sh's; read it first. This script plays steps-plan.json,
# whose first turn makes 22 calls in a row. Build first with `npm run build:desktop`.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
base="$here/../claude-card-proof"
repo=$(cd "$here/../.." && pwd)

die() { echo "claude-card-proof: $*" >&2; exit 1; }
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
out=${1:-$(mktemp -d /tmp/claude-card-proof.XXXXXX)}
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
tar -C "$base" -cf - gateway.mjs mcp-tap.mjs fixture.html | vxi sh -c 'mkdir -p ~/proof/state && tar -C ~/proof -xf -'
vxi sh -c 'cat > ~/proof/plan.json' < "$here/steps-plan.json"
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
  local field
  for attempt in 1 2 3; do
    # With many cards in the chat the message box can take a while to show in the AX tree.
    field=$(textfield) || { sleep 5; continue; }
    vx agent-desktop click "$field" > /dev/null || { sleep 5; continue; }
    vx agent-desktop press cmd+a --headed > /dev/null
    vx agent-desktop press delete --headed > /dev/null
    vx agent-desktop type --headed --interval-ms 15 "$field" "$1" > /dev/null || continue
    vx agent-desktop press return --headed > /dev/null
    if until_ok 120 gateway_has "$2"; then
      gateway_got "$1" && return 0
      die "Claude sent another message than \"$1\"; see $out/gateway.log"
    fi
  done
  die "Claude did not send \"$1\" to the gateway"
}
card_asked() {
  if [[ $1 == run ]]; then vx sh -c "grep -q '\"name\":\"inspect_run\"' ~/proof/state/mcp-in.jsonl"
  elif [[ $1 == finish ]]; then vx sh -c "grep open_browser_card ~/proof/state/mcp-in.jsonl | grep -qv step_id"
  else vx sh -c "grep open_browser_card ~/proof/state/mcp-in.jsonl | grep -qF '\"step_id\":\"$1\"'"; fi
}
# How far below the top of Claude's window the chat message that reads $1 sits, in points. The sidebar lists
# the chat under the same words inside a button, so skip that one.
message_offset() {
  local message window
  message=$(vx agent-desktop find --app Claude --role statictext --name "$1" --exact |
    jq -er '[.data.matches[] | select(all(.path[]; startswith("button:") | not))] | last | .bounds.y') || return 1
  window=$(vx agent-desktop list-windows --app Claude | jq -er '[.data[] | select(.title == "Claude")][0].bounds.y') || return 1
  echo $(( ${message%.*} - ${window%.*} ))
}

# Scrolls the chat until the message that reads $1 sits near the top of the window, or until the chat stops
# moving with that message still on screen. Either way the card under the message is whole. The wheel works
# over the chat's right margin, not over a card.
frame() {
  local offset last=""
  for _ in $(seq 1 60); do
    offset=$(message_offset "$1") || return 1
    echo "frame \"$1\": offset $offset" >&2
    ((offset >= 0 && offset < 300)) && return 0
    if ((offset < 0)); then
      vx agent-desktop mouse-wheel --headed --x 1130 --y 900 --dy=3 > /dev/null
    else
      [[ $offset == "$last" ]] && return 0
      last=$offset
      vx agent-desktop mouse-wheel --headed --x 1130 --y 900 --dy=-3 > /dev/null
    fi
    sleep 1
  done
  return 1
}


# Waits for turn $1's held reply while pressing Claude's Allow for each tool call.
turn() {
  local deadline=$((SECONDS + 600))
  until vx sh -c "test -e ~/proof/state/held-$1"; do
    ((SECONDS < deadline)) || die "turn $1 never came back to the gateway; see $out/gateway.log"
    if allow=$(button "Allow once" 2> /dev/null); then vx agent-desktop click "$allow" > /dev/null || true
    elif button "Allow for this task" > /dev/null 2>&1; then
      vx agent-desktop press shift+cmd+return --headed > /dev/null
      sleep 1
      vx agent-desktop press shift+cmd+return --headed > /dev/null
    fi
    sleep 2
  done
}
release() {
  vx sh -c "touch ~/proof/state/release-$1"
  until_ok 60 gateway_has "text \"Card $1 is drawn.\"" || die "Claude did not finish turn $1"
}
# Claude can redraw its window under a new id, and a busy VM can miss a capture, so try three times.
shoot() {
  for _ in 1 2 3; do
    window=$(claude_window) && vx screencapture -x -o -l "${window#w-}" "/tmp/$1.png" && break
    sleep 3
  done
  vx cat "/tmp/$1.png" > "$out/$1.png"
  say "saved $1.png"
}

say "turn 1: start_task and 21 browser calls"
send "Bao card proof, steps" "call 1 "
turn 1
failed=$(vx sh -c "grep -c '\"status\":\"failed\"' ~/proof/state/mcp-out.jsonl" || true)
((failed == 0)) || die "$failed browser steps failed; see $out/mcp-out.jsonl (a busy Mac can start Bao's Chrome too slowly: run again)"
release 1

prompt="Bao card proof, run card"
say "turn 2: the run card"
send "$prompt" "call 2 "
turn 2
sleep 8
frame "$prompt" || die "could not scroll the run card whole into Claude's window"
shoot 1-run-card

# The AX tree does not reach into the card's frame. A click on the card's body, under its tool header, puts the
# keyboard in the frame, and the card's only button, See all 22 steps, is the first Tab stop.
offset=$(message_offset "$prompt")
vx agent-desktop mouse-click --headed --xy "600,$((30 + offset + 200))" > /dev/null
sleep 1
vx agent-desktop press tab --headed > /dev/null
vx agent-desktop press return --headed > /dev/null
until_ok 60 vx sh -c "grep -q step_order ~/proof/state/mcp-in.jsonl" || die "See all steps never read the steps; see $out/last-screen.png"
until_ok 60 vx sh -c "grep -q open_step_thumbnails ~/proof/state/mcp-in.jsonl" || die "the step list never read its thumbnails"
sleep 8
shoot 2-steps-newest-first

# Claude opens full screen as a pane on the window's right, so Oldest first sits at a fixed place on screen.
vx agent-desktop mouse-click --headed --xy "1090,437" > /dev/null
until_ok 60 vx sh -c "grep -q '\"step_order\":\"oldest\"' ~/proof/state/mcp-in.jsonl" || die "Oldest first never read the steps"
sleep 8
shoot 3-steps-oldest-first
release 2

say "saved in $out:"
ls -1 "$out"/*.png
