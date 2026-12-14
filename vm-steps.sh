#!/bin/sh
# Runs inside the Tart VM as admin. One step of the proof per call: vm-steps.sh <step> [args].
set -u
s() { echo admin | sudo -S -p '' "$@"; }
chrome_dir="$HOME/Library/Application Support/Google/Chrome"
node=/Applications/Bao.app/Contents/Resources/node/bin/node
ad=/opt/homebrew/bin/agent-desktop

chrome_pid() { pgrep -x "Google Chrome" | head -1; }

start_chrome() {
  open -g -a "Google Chrome" --args --no-first-run --no-default-browser-check
  i=0; until [ -f "$chrome_dir/Local State" ] && [ -n "$(chrome_pid)" ]; do
    [ $i -ge 60 ] && { echo "ERROR Chrome did not start"; exit 1; }; sleep 1; i=$((i + 1)); done
  sleep 3
}

quit_chrome() {
  pid=$(chrome_pid)
  [ -n "$pid" ] || return 0
  kill -TERM "$pid"
  i=0; while kill -0 "$pid" 2> /dev/null; do [ $i -ge 150 ] && { kill -KILL "$pid"; break; }; sleep 0.2; i=$((i + 1)); done
  echo "CHROME quit pid $pid cleanly (SIGTERM); alive now: $(kill -0 "$pid" 2> /dev/null && echo yes || echo no)"
}

local_state() {
  "$node" -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log("LOCALSTATE devtools.remote_debugging = " + JSON.stringify(s.devtools?.remote_debugging ?? null))' "$chrome_dir/Local State"
}

unc_allow() {
  # macOS asks once whether Chrome may find devices on the local network, when Chrome first opens a debugging port.
  # That system alert takes focus from Chrome, so BaoOSHelper cannot press Chrome's own Allow sheet. Answer it once
  # on a throwaway Chrome profile that listens from the start.
  i=0; while [ $i -lt 30 ]; do
    ref=$("$ad" find --app UserNotificationCenter --role button --name Allow --exact 2> /dev/null | "$node" -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{try{process.stdout.write(JSON.parse(t).data.matches[0].ref_id)}catch{}})')
    if [ -n "$ref" ]; then "$ad" click "$ref" > /dev/null && echo "SETUP answered macOS's Local Network alert for Chrome: Allow"; return 0; fi
    sleep 1; i=$((i + 1))
  done
  echo "SETUP no Local Network alert came up"
}

case $1 in
  warm)
    rm -rf /tmp/warm-chrome
    open -g -n -a "Google Chrome" --args --user-data-dir=/tmp/warm-chrome --remote-debugging-port=0 --no-first-run --no-default-browser-check
    unc_allow
    pkill -TERM -f 'Google Chrome --user-data-dir=/tmp/warm-chrome'; sleep 3
    pkill -KILL -f 'user-data-dir=/tmp/warm-chrome' 2> /dev/null; rm -rf /tmp/warm-chrome
    # If the alert comes later instead, answer it then; it logs to ~/proof/alert.log, which the host prints at the end.
    (nohup sh "$0" alert-watch < /dev/null > "$HOME/proof/alert.log" 2>&1 &) ;;
  alert-watch)
    # Loops until the VM is deleted; the proof moves the clock, so it does not count time.
    while :; do unc_allow | grep -v 'no Local Network' | sed "s/^/$(date -u +%T) /"; done ;;
  reset)
    # $2: the host's UTC time as MMDDhhmmYYYY.SS. No Chrome, no holder, no claim, no Chrome profile, the true clock.
    pkill -KILL -f "chrome-hold --root" 2> /dev/null
    quit_chrome > /dev/null
    s date -u "$2" > /dev/null
    rm -rf "$chrome_dir" "/tmp/bao-chrome-hold-$(id -u)" "$HOME/Library/Application Support/bao-chrome-switch" "$HOME/proof/ax.jsonl"
    echo "STEP reset: no Chrome, no holder, no claim, fresh Chrome profile; clock $(date -u)" ;;
  start-chrome)
    start_chrome; echo "CHROME started pid $(chrome_pid) (open -g -a 'Google Chrome')" ;;
  seed-owner-switch)
    # The owner turned the checkbox on himself: Chrome is quit, so write it into Local State before Chrome starts.
    "$node" -e 'const fs = require("fs"); const f = process.argv[1]; const s = JSON.parse(fs.readFileSync(f, "utf8"));
      s.devtools = { ...(s.devtools || {}), remote_debugging: { ...(s.devtools?.remote_debugging || {}), "user-enabled": true } };
      fs.writeFileSync(f, JSON.stringify(s));' "$chrome_dir/Local State"
    local_state ;;
  idle)
    # Four idle days: move the clock 5 days on, then run macOS's daily /tmp cleaner by hand.
    claim=$2
    echo "CLEANER claim before: $( [ -f "$claim" ] && echo "present, $(stat -f 'atime %Sa, mtime %Sm, ctime %Sc' "$claim")" || echo MISSING)"
    s date "$(date -v+5d +%m%d%H%M%Y.%S)" > /dev/null
    echo "CLEANER clock moved to $(date -u)"
    s /usr/libexec/tmp_cleaner 2>&1 | sed 's/^/CLEANER tmp_cleaner: /' | grep -E 'Removing|bao-chrome' || true
    echo "CLEANER claim after: $claim $( [ -f "$claim" ] && echo "present = $(cat "$claim")" || echo MISSING)" ;;
  quit-chrome)
    quit_chrome; sleep 2
    left=$(pgrep -f 'chrome-hold --root' | paste -sd , -)
    echo "HOLDER after Chrome quit: ${left:-none running}"
    local_state ;;
  wait-listen)
    pid=$(chrome_pid); i=0
    until lsof -nP -a -p "$pid" -iTCP -sTCP:LISTEN > /dev/null 2>&1; do [ $i -ge 30 ] && break; sleep 1; i=$((i + 1)); done
    echo "LISTEN before the session: chrome pid $pid listens on $(lsof -nP -a -p "$pid" -iTCP -sTCP:LISTEN 2> /dev/null | awk 'NR > 1 {print $9}' | paste -sd , - | sed 's/^$/none/')" ;;
  *) echo "unknown step $1"; exit 2 ;;
esac
