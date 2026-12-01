#!/usr/bin/env bash
# Show how the Codex app and the Codex CLI draw Bao's tool calls, with no Codex sign-in.
#
# Usage: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/codex-card-proof/run.sh [out dir]
#
# Runs in the Tart VM that vm-slot boots from bao-vm and names in $TART_VM. The script puts the newest Codex app
# (ChatGPT.app, from OpenAI's update feed, or $CODEX_APP) and this checkout's desktop/dist in the VM, and points Codex
# at responses.mjs, a local stand-in for OpenAI's Responses API that plays plan.json through a custom model provider
# that needs no sign-in. Bao runs a real task on ../claude-card-proof/fixture.html, one plan step per chat turn, first
# in the Codex app and then in the Codex CLI that ships inside it, running in Terminal. After each turn it saves a
# window shot: app-<n>-<name>.png, cli-<n>-<name>.png, and cli-inline-<n>-<name>.png from a second CLI pass with
# --no-alt-screen, whose inline view shows the first lines of a result where the default view shows the last. Build first
# with `npm run build:desktop`. vm-slot deletes the VM when the script ends.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
names=(1-start 2-snapshot 3-click 4-click-failed 5-finish 6-get-run)
# What plan.json's task records when it runs as scripted: each step's command and status, then the run's status.
expected="open passed, snapshot passed, click passed, click failed; passed"

die() { echo "codex-card-proof: $*" >&2; exit 1; }
say() { echo "$(date +%H:%M:%S) $*"; }
vx() { tart exec "$vm" "$@"; }
vxi() { tart exec -i "$vm" "$@"; }
# Waits up to $1 seconds for the command after it to succeed.
until_ok() { local deadline=$((SECONDS + $1)); shift; until "$@" > /dev/null 2>&1; do ((SECONDS < deadline)) || return 1; sleep 2; done; }

vm=${TART_VM:-}
[[ -n $vm ]] || die "run me under vm-slot: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- $0 $*"
[[ -f "$repo/desktop/dist/desktop/src/app/cli.js" ]] || die "no desktop/dist; run npm run build:desktop"
out=${1:-$(mktemp -d /tmp/codex-card-proof.XXXXXX)}
mkdir -p "$out"

# The newest Codex app from its update feed, kept between runs in a cache.
app=${CODEX_APP:-}
if [[ -z $app ]]; then
  cache=${CODEX_PROOF_CACHE:-/tmp/codex-card-proof.noindex}
  mkdir -p "$cache"
  url=$(curl -sf --max-time 30 https://persistent.oaistatic.com/codex-app-prod/appcast.xml | grep -o 'url="[^"]*darwin-arm64[^"]*\.zip"' | head -1 | cut -d'"' -f2) ||
    die "could not read the Codex app's update feed"
  version=$(basename "$url" .zip)
  if [[ ! -d "$cache/$version/ChatGPT.app" ]]; then
    say "downloading $version"
    curl -sf --max-time 1200 -o "$cache/$version.zip" "$url" || die "could not download $url"
    rm -rf "$cache/$version" && ditto -x -k "$cache/$version.zip" "$cache/$version" && rm -f "$cache/$version.zip"
  fi
  app="$cache/$version/ChatGPT.app"
fi
[[ -d $app ]] || die "no Codex app at $app"
app_version=$(defaults read "$app/Contents/Info.plist" CFBundleShortVersionString)
say "Codex app $app_version"

cleanup() {
  local status=$?
  if ((status != 0)); then
    vx sh -c 'screencapture -x /tmp/last-screen.png && cat /tmp/last-screen.png' > "$out/last-screen.png" 2> /dev/null
    [[ -s "$out/last-screen.png" ]] && echo "the screen at exit: $out/last-screen.png" >&2
  fi
  vx sh -c 'cd ~/proof && tar -cf - state-*/*.log state-*/*.jsonl mcp-*.jsonl' 2>/dev/null | tar -C "$out" -xf - 2>/dev/null || true
}
trap cleanup EXIT
trap 'echo "codex-card-proof: line $LINENO failed: $BASH_COMMAND" >&2' ERR

say "copying the Codex app and this checkout's Bao into the VM"
if [[ $(vx defaults read /Applications/ChatGPT.app/Contents/Info.plist CFBundleShortVersionString 2> /dev/null) != "$app_version" ]]; then
  tar -C "$(dirname "$app")" -cf - ChatGPT.app | vxi tar -C /Applications -xf -
fi
vx xattr -dr com.apple.quarantine "/Applications/Google Chrome.app"
vx sh -c 'rm -rf ~/bao-dev && cp -R /Applications/Bao.app/Contents/Resources ~/bao-dev'
tar -C "$repo/desktop/dist/desktop/src" -cf - . | vxi sh -c 'tar -C ~/bao-dev/bao/src -xf -'
tar -C "$repo/desktop/dist/shared" -cf - . | vxi sh -c 'tar -C ~/bao-dev/shared -xf -'
tar -C "$here" -cf - responses.mjs plan.json | vxi sh -c 'mkdir -p ~/proof && tar -C ~/proof -xf -'
tar -C "$here/../claude-card-proof" -cf - fixture.html | vxi sh -c 'tar -C ~/proof -xf -'
vxi sh < "$here/vm-setup.sh"

# One stand-in per surface, each with its own state folder, so each surface plays the plan from the start.
stand_in() {
  vx sh -c "pkill -f responses.mjs; sleep 1; rm -rf ~/proof/state-$1 && mkdir -p ~/proof/state-$1 && cd ~/proof && (nohup /opt/homebrew/bin/node responses.mjs 8787 plan.json state-$1 > state-$1/responses.out 2>&1 &)"
  until_ok 30 vx curl -sf http://127.0.0.1:8787/v1/models || die "the stand-in did not start"
  state="state-$1"
}
logged() { vx sh -c "grep -qF '$1' ~/proof/$state/responses.log"; }
# The newest run in Bao's Library as "<command> <status>, ...; <run status>". A busy VM can fail the first open when
# Bao's Chrome starts too slowly; then every later call fails too, so check the run before trusting the shots.
recorded() {
  vx sh -c 'cd ~/proof/bao-home/runs && /opt/homebrew/bin/node -e "const r = require(\"./\" + process.argv[1]);
    console.log(r.steps.map((s) => s.native.command + \" \" + s.status).join(\", \") + \"; \" + r.status)" "$(ls -t *.json | head -1)"'
}
ran_as_scripted() {
  local got
  got=$(recorded 2> /dev/null) || got="no run"
  [[ $got == "$expected" ]] && return 0
  say "$1: Bao recorded \"$got\", not \"$expected\""
  return 1
}
# Types into the text target $1 with real keystrokes. The VM shares its clipboard with this Mac, so the script never
# pastes: a paste would replace this Mac's clipboard, and two proof VMs at once would paste each other's messages.
# The Codex CLI takes keystrokes closer than a few ms apart for a paste, so type slowly enough to read as typing.
type_into() { vx agent-desktop type --headed --interval-ms 60 --timeout-ms 20000 "$1" "$2" > /dev/null; }

# The Codex app. Its first start asks a few setup questions; skip them.
app_button() { vx agent-desktop find --app ChatGPT --role "${2:-button}" --name "$1" --exact | jq -er '[.data.matches[] | select(.ref_id != null)][0].ref_id'; }
composer() { vx agent-desktop find --app ChatGPT --role textfield | jq -er '.data.matches[0].ref_id'; }
app_window() { vx agent-desktop list-windows --app ChatGPT | jq -er '[.data[]? | select(.title != "")] | max_by(.bounds.width * .bounds.height) | .id'; }
# Shoots window $2 into $1.png. The app can redraw its window under a new id between the lookup and the shot, so try again.
shoot() {
  local window
  for attempt in 1 2 3; do
    window=$($2) && vx screencapture -x -o -l "${window#w-}" /tmp/shot.png && vx cat /tmp/shot.png > "$out/$1.png" && return 0
    sleep 2
  done
  die "could not shoot $1"
}
# The chat follows new output only while it sits at the bottom, so scroll there first. The wheel works over the
# chat's right margin, not over a card.
app_shot() {
  for _ in 1 2 3 4 5 6; do vx agent-desktop mouse-wheel --headed --x 1180 --y 900 --dy=-10 > /dev/null || true; done
  sleep 1
  shoot "$1" app_window
}
# Types the message into the composer once it is empty, and checks it landed before sending: the composer keeps a
# message typed while a turn still runs. The message has gone once the composer no longer holds it.
app_send() {
  local ref
  # Under load an agent-desktop call can time out, so a failed step only costs an attempt.
  for attempt in 1 2 3 4 5; do
    ref=$(composer) || { sleep 2; continue; }
    vx agent-desktop click "$ref" > /dev/null || true
    vx agent-desktop press cmd+a --headed > /dev/null || true
    vx agent-desktop press delete --headed > /dev/null || true
    type_into "$(composer)" "$1" || true
    sleep 1
    if composer_has "$1"; then
      # Under load the app can miss a Return and keep the message in the composer, so press it until the message leaves.
      for press in 1 2 3 4; do
        vx agent-desktop press return --headed > /dev/null || true
        until_ok 20 sent "$1" && return 0
      done
    fi
  done
  die "the Codex app did not send \"$1\""
}
composer_has() { vx agent-desktop find --app ChatGPT --role textfield | jq -e --arg m "$1" '.data.matches[0].value | startswith($m)' > /dev/null; }
# A composer read that fails, as under load, does not count as sent.
sent() { vx agent-desktop find --app ChatGPT --role textfield | jq -e --arg m "$1" '.data.matches[0].value | type == "string" and (startswith($m) | not)' > /dev/null; }
# How many times Bao listed its tools to a connection that asked for MCP Apps: once for each chat once Bao is ready.
bao_ready_count() { vx sh -c 'grep "\"result\":{\"tools\":" ~/proof/mcp-out.jsonl 2> /dev/null | grep -c "\"name\":\"inspect_run\""' || true; }

say "starting the Codex app with the stand-in model, no sign-in"
stand_in app
vx open -a /Applications/ChatGPT.app
deadline=$((SECONDS + 420))
# The setup questions have a text field of their own, so the composer counts only once their choices are gone.
onboarded() { composer > /dev/null 2>&1 && ! app_button Engineering radiobutton > /dev/null 2>&1 && ! app_button Skip > /dev/null 2>&1; }
until onboarded; do
  ((SECONDS < deadline)) || die "the Codex app did not get past its first-start questions"
  # Pick a kind of work with a real click on its label: an accessibility press does not always select the choice.
  if xy=$(vx agent-desktop find --app ChatGPT --role statictext --name Engineering --exact 2> /dev/null |
    jq -er '[.data.matches[]? | select(.bounds != null)][0].bounds | "\(.x + .width / 2 | floor),\(.y + .height / 2 | floor)"' 2> /dev/null); then
    vx agent-desktop mouse-click --headed --xy "$xy" > /dev/null || true
  fi
  for name in Continue Skip "Go to ChatGPT"; do
    if ref=$(app_button "$name" 2> /dev/null); then vx agent-desktop click "$ref" > /dev/null || true; sleep 2; fi
  done
  sleep 2
done
window=$(app_window)
vx agent-desktop move-window --app ChatGPT --window-id "$window" --x 0 --y 30 > /dev/null || true
vx agent-desktop resize-window --app ChatGPT --window-id "$window" --width 1200 --height 1760 > /dev/null || true
vx agent-desktop dismiss-all-notifications > /dev/null 2>&1 || true

# Codex starts Bao for each new chat and leaves out a server still starting from the turn, so a first message opens
# the chat and the cards start once Bao is ready.
ready=$(bao_ready_count)
vx agent-desktop press cmd+n --headed > /dev/null || true
sleep 2
app_send "Bao card proof, warm up"
until_ok 120 logged 'text "Bao card proof"' || die "the Codex app did not reach the stand-in; see $out/state-app/responses.log"
# A chat that reuses a running Bao lists no tools again, so after a minute go on.
bao_ready() { test "$(bao_ready_count)" -gt "$ready"; }
until_ok 60 bao_ready || say "Bao listed no tools for the new chat; going on"
sleep 3

for i in "${!names[@]}"; do
  step=$((i + 1))
  say "app card $step (${names[$i]})"
  app_send "Bao card proof, card $step"
  until_ok 240 vx test -e "/Users/admin/proof/$state/held-$step" || die "app card $step never came back to the stand-in; see $out/$state/responses.log"
  # The run card reads the run and its newest picture after each step; give it a few seconds.
  sleep 8
  app_shot "app-${names[$i]}"
  vx touch "/Users/admin/proof/$state/release-$step"
  until_ok 60 logged "text \"Card $step is drawn.\"" || die "the Codex app did not finish turn $step"
  sleep 4
done
ran_as_scripted app || die "the task did not run as scripted in the Codex app; see $out/mcp-out.jsonl"
vx osascript -e 'quit app "ChatGPT"' || true

# The Codex CLI that ships inside the app, in Terminal: once in its default view and once with --no-alt-screen.
cli=/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex
terminal_window() { vx agent-desktop list-windows --app Terminal | jq -er '[.data[]? | select(.title | test("codex"))][0].id'; }
terminal_text() { vx agent-desktop find --app Terminal --role textarea | jq -er '.data.matches[0].ref_id'; }
misses() { vx sh -c "grep -c 'text \"Bao card proof\"' ~/proof/$state/responses.log" || true; }
# Sends message $1 and waits for the stand-in to log $2. Under load a keystroke can time out and the CLI can send part of
# the message, which the stand-in answers with plain text; then clear the line with Ctrl-U and send it again. A Return
# the CLI reads as part of a paste adds a new line, so press it twice.
cli_send() {
  local missed
  for attempt in 1 2 3; do
    missed=$(misses)
    vx agent-desktop press ctrl+u --headed > /dev/null || true
    type_into "$(terminal_text)" "$1" || true
    for press in 1 2; do
      sleep 2
      vx agent-desktop press return --headed > /dev/null || true
      if until_ok 30 logged_or_missed "$2" "$missed"; then logged "$2" && return 0; break; fi
    done
  done
  die "the Codex CLI did not send \"$1\""
}
logged_or_missed() { logged "$1" || test "$(misses)" -gt "$2"; }
# Terminal sizes its window in whole character cells and keeps it above the Dock, so asking for 1200x1760 at (0, 30)
# gives 1199x1699 points: 166x110 cells and 2398x3398 px shots. resize-window then exits 1 because it checks for the
# size it asked for, and a move or resize can also miss a window that just opened, so read the window's bounds back.
terminal_bounds() { vx agent-desktop list-windows --app Terminal | jq -er --arg id "$1" '.data[] | select(.id == $id) | .bounds | "\(.width | floor)x\(.height | floor) at (\(.x | floor), \(.y | floor))"'; }
place_terminal() {
  vx agent-desktop move-window --app Terminal --window-id "$1" --x 0 --y 30 > /dev/null || true
  vx agent-desktop resize-window --app Terminal --window-id "$1" --width 1200 --height 1760 > /dev/null || true
  test "$(terminal_bounds "$1")" = "1199x1699 at (0, 30)"
}
no_cli_window() { ! terminal_window > /dev/null 2>&1; }
# One CLI pass: shots named $1-<n>-<name>.png, the CLI started with the flags after $1.
cli_pass() {
  local prefix=$1 window
  shift
  say "starting the Codex CLI in Terminal ($prefix)"
  stand_in "$prefix"
  vx sh -c "printf '#!/bin/sh\ncd ~/proof/work && PROOF_API_KEY=scripted-proof exec $cli $*\n' > ~/proof/codex.command && chmod +x ~/proof/codex.command"
  vx open -a Terminal /Users/admin/proof/codex.command
  until_ok 60 terminal_window || die "Terminal did not open"
  window=$(terminal_window)
  until_ok 60 place_terminal "$window" ||
    die "Terminal's window did not take 1199x1699 at (0, 30); it is $(terminal_bounds "$window" 2> /dev/null || echo gone)"
  sleep 10
  cli_send "Bao card proof, warm up" 'text "Bao card proof"'
  sleep 10
  for i in "${!names[@]}"; do
    step=$((i + 1))
    say "$prefix card $step (${names[$i]})"
    cli_send "Bao card proof, card $step" "call $step "
    until_ok 240 vx test -e "/Users/admin/proof/$state/held-$step" || die "$prefix card $step never came back to the stand-in; see $out/$state/responses.log"
    sleep 3
    shoot "$prefix-${names[$i]}" terminal_window
    vx touch "/Users/admin/proof/$state/release-$step"
    until_ok 60 logged "text \"Card $step is drawn.\"" || die "the Codex CLI did not finish turn $step"
    sleep 3
  done
  shoot "$prefix-7-end" terminal_window
  local scripted=0
  ran_as_scripted "$prefix" || scripted=1
  # Two Ctrl-Cs quit the CLI; then close its window so the next pass finds its own.
  vx agent-desktop press ctrl+c --headed > /dev/null || true
  sleep 1
  vx agent-desktop press ctrl+c --headed > /dev/null || true
  sleep 3
  vx agent-desktop press cmd+w --headed > /dev/null || true
  sleep 2
  vx agent-desktop press return --headed > /dev/null || true
  until_ok 30 no_cli_window || true
  return "$scripted"
}
# A pass whose task did not run as scripted gets one more try, in a new CLI and a new run.
cli_pass cli || cli_pass cli || die "the task did not run as scripted in the Codex CLI; see $out/mcp-out.jsonl"
cli_pass cli-inline --no-alt-screen || cli_pass cli-inline --no-alt-screen || die "the task did not run as scripted in the Codex CLI's inline view"

say "saved in $out:"
ls -1 "$out"/*.png
