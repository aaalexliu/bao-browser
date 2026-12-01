#!/bin/bash
# ALE-535 real-release proof. drive-rel.sh before|after, under screen-lock (the app holds the lock while it runs).
# Bao.app: the Mac release workflow's Developer ID, notarized build of proof/ale-535-<side> (code at that side, version stamped 0.3.8).
# Feed: a local HTTP server; first a 0.3.8 release.json (not newer), then the real v0.3.9 release.json and zip (newer).
set -u
SIDE=$1; R=/tmp/ale535/rel; A=$R/$SIDE/Bao.app; S=$R/run-$SIDE; LOG=$S/app.log; FEED=$R/feed
say() { echo "$(date -u +%FT%T.000Z) driver: $*" >> $LOG; }
state() { curl -s http://127.0.0.1:4799/api/state | node -pe 'JSON.stringify(JSON.parse(require("fs").readFileSync(0,"utf8")).update)'; }
shot() {
  W=$(agent-desktop list-windows --app Bao 2>/dev/null | node -pe 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")).data||[]; (d.find(w=>w.pid=='"$BPID"'&&w.title==="Bao")||{}).id||""')
  screencapture -x -o -l "${W#w-}" "$S/$1.png" 2>>$LOG || say "screencapture failed for $1"
}
front() {
  kill -0 $BPID || { say "Bao.app is not running; not opening it"; exit 1; }
  open -a Finder; sleep 2
  say "$1: Finder is front"
  open "$A"; sleep 3
  say "$1: open Bao.app; front pid $(lsappinfo info -only pid "$(lsappinfo front)" | tr -dc 0-9)"
}
rm -rf $S; mkdir -p $S/home/.local/share/mise/installs "$S/home/Library/Application Support/bao"
ln -s /Users/alexliu/.local/share/mise/installs/node $S/home/.local/share/mise/installs/node
cp $FEED/v0.3.8.json $FEED/current.json
node $R/feed.cjs $FEED 4798 >> $LOG 2>&1 & FPID=$!
say "$SIDE: build ${BUILD:-?} $(codesign -dv $A 2>&1 | grep -E '^(Authority=Developer|TeamIdentifier)' | tr '\n' ' ') $(spctl -a -vv $A 2>&1 | grep source=) version $(defaults read $A/Contents/Info.plist CFBundleShortVersionString)"
# disclaim makes Bao.app its own responsible process, as a Finder launch does; macOS App Management lets only Bao write its bundle.
HOME=$S/home BAO_PORT=4799 BAO_UPDATE_RELEASE=http://127.0.0.1:4798/release.json $R/disclaim "$A/Contents/MacOS/bao" >> $LOG 2>&1
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:4799/api/state && break; sleep 0.5; done
curl -s -o /dev/null http://127.0.0.1:4799/api/state || { say "Bao.app did not come up"; kill $FPID; exit 1; }
BPID=$(pgrep -f "^$A/Contents/MacOS/bao$"); [ -n "$BPID" ] || { say "no Bao.app pid"; kill $FPID; exit 1; }
T0=$(date +%s); say "Bao.app pid $BPID up; feed has 0.3.8"
sleep 20; cp $FEED/v0.3.9.json $FEED/current.json; say "feed now has the real 0.3.9 release"
front "launch+25s"; say "update: $(state)"; shot 1-launch+25s
while [ $(( $(date +%s) - T0 )) -lt 320 ]; do sleep 1; done
front "launch+5m20s"
for i in $(seq 1 120); do [ "$(state)" != null ] && break; sleep 1; done
say "update: $(state)"; shot 2-launch+5m20s
if [ "$SIDE" = after ]; then
  sleep 10; front "launch+5m20s, again"; sleep 5; say "update: $(state)"
  while [ $(( $(date +%s) - T0 )) -lt 650 ]; do sleep 1; done
  front "launch+10m50s"; sleep 10; say "update: $(state)"; shot 3-launch+10m50s
fi
kill -TERM $BPID; sleep 3; kill $FPID; say stopped
