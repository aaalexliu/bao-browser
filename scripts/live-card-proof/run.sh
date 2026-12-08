#!/usr/bin/env bash
# Show start_task's one live card in Claude Desktop with no Claude sign-in: after a turn of seven browser calls, and
# during the sign-in wait the next turn starts. agent_browser draws no card, so the shots also show how Claude draws
# those calls.
#
# Usage: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/live-card-proof/run.sh [--update] [out dir]
#
# --update proves a Bao update in the middle of a chat instead, and plays plan-update.json: turn 1 draws a card and
# finishes the task, then the script swaps in a newer build the way an app update does (the folder Bao runs from is
# replaced and the old one deleted; the newer build's get_run description says "(newer Bao build)"). Turn 2 makes a
# tool call, the script reopens turn 1's card (its step list), and a new chat draws a new card. It fails unless each of
# those cards reads Bao after the update and the tool list Claude sends the model in the new chat matches the newer
# build. Run it before a release that touches desktop/src/mcp/ or the updater.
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
update=0
plan=plan.json
if [[ ${1:-} == --update ]]; then update=1; plan=plan-update.json; shift; fi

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
tar -C "$base" -cf - gateway.mjs mcp-tap.mjs fixture.html | vxi sh -c 'mkdir -p ~/proof/state && tar -C ~/proof -xf -'
tar -C "$here" -cf - signin.html | vxi sh -c 'tar -C ~/proof -xf -'
vxi sh -c 'cat > ~/proof/plan.json' < "$here/$plan"
if ((update)); then
  # The newer build: the same code, with a get_run description the model can tell apart.
  vx sh -c 'cp -R ~/bao-dev ~/bao-next'
  vx /opt/homebrew/bin/node -e '
    const fs = require("node:fs");
    const file = `${process.env.HOME}/bao-next/bao/src/mcp/server.js`;
    const old = fs.readFileSync(file, "utf8");
    const next = old.replace("\"Read one run by run id, including", "\"Read one run by run id (newer Bao build), including");
    if (next === old) { console.error("server.js has no get_run description to change"); process.exit(1); }
    fs.writeFileSync(file, next);' || die "could not make the newer build"
fi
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
# Claude can redraw its window under a new id, so look it up for each shot, and try again when the id went stale.
shoot() {
  local window
  for _ in 1 2 3; do
    window=$(claude_window) && vx screencapture -x -o -l "${window#w-}" "/tmp/$1.png" && vx cat "/tmp/$1.png" > "$out/$1.png" && return 0
    sleep 2
  done
  die "could not shoot Claude's window for $1"
}
# Waits for the gateway to hold turn $1, pressing Claude's tool prompts on the way. Claude asks before it runs a
# tool; "Allow for this task" takes two presses of its shortcut.
await_turn() {
  local turn=$1 deadline=$((SECONDS + 300))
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
}
# Scrolls the chat to its top, where turn 1's card sits. The chat's title repeats turn 1's words, so scroll instead
# of looking the message up. A Bao page can bring Chrome to the front, over the chat; bring Claude back first. Claude
# drops wheel events sent back to back, so pace them.
to_top() {
  vx open -a Claude
  sleep 2
  for _ in $(seq 1 40); do vx agent-desktop mouse-wheel --headed --x 1130 --y 900 --dy=3 > /dev/null; sleep 0.5; done
  sleep 2
}
release() {
  vx sh -c "touch ~/proof/state/release-$1"
  until_ok 60 gateway_has "text \"Card $1 is drawn.\"" || die "Claude did not finish turn $1"
}

# Lines Bao has read from Claude so far, over both of Claude's connections.
read_lines() { vx sh -c 'wc -l < ~/proof/state/mcp-in.jsonl' | tr -d ' '; }
# Whether a card read Bao after line $1 of what Bao read: only a card reads the viewer or calls the app-only tools.
card_read_since() {
  vx sh -c "tail -n +$(($1 + 1)) ~/proof/state/mcp-in.jsonl | grep -qE '\"method\":\"resources/read\"|\"name\":\"(inspect_run|open_step_thumbnails|open_browser_picture|open_browser_card)\"'"
}
# Shoots $2 once a card read Bao after line $1, and fails when none did.
card_loaded() {
  until_ok 60 card_read_since "$1" || { shoot "$2"; die "$2: the card never read Bao after the update; see $out/$2.png and $out/mcp-in.jsonl"; }
  sleep 6
  shoot "$2"
}

# Opens turn 1's step list ("See all N steps", the first in the chat), which reads the run, its pictures and
# thumbnails through Claude's card connection.
refresh_card() {
  local ref
  ref=$(vx agent-desktop find --app Claude --role button --name "See all" | jq -er '.data.matches[0].ref_id') || die "found no See all steps button on turn 1's card"
  vx agent-desktop click "$ref" > /dev/null
}

update_proof() {
  say "update turn 1: a card on the first build"
  send "Bao update proof, card 1" "call 1 "
  await_turn 1
  sleep 8
  to_top
  shoot u1-card-before-update
  release 1

  say "swapping in the newer Bao build"
  local mark
  mark=$(read_lines)
  vx sh -c 'mv ~/bao-dev ~/bao-old && mv ~/bao-next ~/bao-dev && rm -rf ~/bao-old'
  # Give the servers time to restart on the newer build, and Bao time to close Claude's chat connection, which
  # ignores list_changed (10 s after it).
  sleep 20

  say "update turn 2: a tool call on the newer build"
  mark=$(read_lines)
  send "Bao update proof, after the update" "call 2 "
  await_turn 2
  card_loaded "$mark" u2-tool-call-after-update
  release 2

  say "refreshing turn 1's card"
  mark=$(read_lines)
  to_top
  refresh_card
  card_loaded "$mark" u3-old-card-refreshed
  vx agent-desktop click "$(button "Back to conversation")" > /dev/null || echo "could not close the step list" >&2

  say "update turn 3: a new chat draws a new card"
  vx agent-desktop press cmd+n --headed > /dev/null
  sleep 3
  mark=$(read_lines)
  send "Bao update proof, new chat" "call 3 "
  await_turn 3
  card_loaded "$mark" u4-new-chat-card
  release 3
  # The tool list Claude sent the model on its latest request, in the new chat, against the newest tool list Bao gave
  # Claude. A chat Claude started before the update keeps the tools it started with, whatever Bao sends, so only a
  # new chat can show them.
  vx /opt/homebrew/bin/node -e '
    const fs = require("node:fs");
    const state = `${process.env.HOME}/proof/state`;
    const lines = (file) => fs.readFileSync(`${state}/${file}`, "utf8").split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
    const seen = lines("tools.jsonl").at(-1).tools;
    const built = lines("mcp-out.jsonl").filter((msg) => msg.result?.tools).at(-1).result.tools
      .filter((tool) => (tool._meta?.ui?.visibility ?? ["model"]).includes("model"));
    const problems = [];
    if (!built.find((tool) => tool.name === "get_run")?.description.includes("(newer Bao build)")) problems.push("Bao never gave Claude the newer build tools");
    for (const tool of built) {
      const sent = seen.find((item) => item.name === `mcp__bao__${tool.name}`);
      if (!sent) problems.push(`the model did not get ${tool.name}`);
      else if (sent.description !== tool.description) problems.push(`the model got another ${tool.name} description: ${sent.description.slice(0, 80)}`);
    }
    if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
    console.log(`the model got the newer build tools (${built.length}): ${built.map((tool) => tool.name).join(", ")}`);' \
    || die "the tool list after the update is not the newer build's; see $out/tools.jsonl and $out/mcp-out.jsonl"
}

if ((update)); then
  update_proof
else
  names=(1-one-card 2-owner-wait)
  for turn in 1 2; do
    prompt="Bao card proof, card $turn"
    say "turn $turn (${names[$((turn - 1))]}): sending \"$prompt\""
    send "$prompt" "call $turn "
    await_turn "$turn"
    if ((turn == 1)); then
      until_ok 90 picture_asked command-7 || say "the card never asked for command-7's picture; the shot shows what it has"
      sleep 6
    else
      # The card reads the run every 3 s; give it two reads after the sign-in stop.
      sleep 10
    fi
    # The one card sits in turn 1, at the top of the chat.
    to_top
    shoot "${names[$((turn - 1))]}"
    if ((turn == 1)); then
      # Claude folds the calls that draw no card into one "Working on it" row; open it to show them.
      if row=$(vx agent-desktop find --app Claude --name "Working on it" | jq -er '.data.matches[0].ref_id'); then
        vx agent-desktop click "$row" > /dev/null || echo "could not open the folded calls" >&2
        sleep 3
        shoot 1b-calls-opened
      else echo "found no folded calls row" >&2; fi
    fi
    release "$turn"
  done
fi

say "saved in $out:"
ls -1 "$out"/*.png
