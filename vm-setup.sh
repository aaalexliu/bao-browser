#!/bin/sh
# Runs inside the Tart VM as admin. Lets Gatekeeper pass Chrome, grants Accessibility (Device Control) to Bao and
# BaoOSHelper in the system TCC.db (SIP is off in bao-vm), and turns network time off so `sudo date` sticks.
set -eu
s() { echo admin | sudo -S -p '' "$@"; }
xattr -dr com.apple.quarantine "/Applications/Google Chrome.app" 2> /dev/null || true
db="/Library/Application Support/com.apple.TCC/TCC.db"
for app in /Applications/Bao.app /Applications/Bao.app/Contents/Resources/BaoOSHelper.app; do
  id=$(defaults read "$app/Contents/Info.plist" CFBundleIdentifier)
  req=$(codesign -d -r- "$app" 2>&1 | sed -n 's/^designated => //p')
  csreq -r- -b /tmp/csreq.bin <<EOF
$req
EOF
  hex=$(xxd -p /tmp/csreq.bin | tr -d '\n')
  s sqlite3 "$db" "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, flags) VALUES ('kTCCServiceAccessibility', '$id', 0, 2, 3, 1, X'$hex', 0);"
done
s killall tccd 2> /dev/null || true
s systemsetup -setusingnetworktime off > /dev/null 2>&1 || s launchctl disable system/com.apple.timed || true
echo "TCC Accessibility rows: $(s sqlite3 "$db" "select group_concat(client, ', ') from access where service = 'kTCCServiceAccessibility' and client like 'dev.bao.%' and auth_value = 2")"
echo "network time: $(s systemsetup -getusingnetworktime 2>&1)"
