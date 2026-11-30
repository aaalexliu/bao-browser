#!/usr/bin/env bash
# Runs a Claude card proof and fails when it changed this Mac's clipboard. Tart shares the VM's clipboard with this
# Mac, so a proof that pastes its chat messages replaces whatever the owner copied, and two proof VMs at once paste
# each other's messages.
#
# Usage: vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/claude-card-proof/keep-clipboard.sh scripts/live-card-proof/run.sh [out dir]
#
# A copy you make during the run also fails it. When the clipboard changed, the script puts the text it held back.
set -uo pipefail

saved=$(mktemp)
trap 'rm -f "$saved"' EXIT
pbpaste > "$saved"
before=$(shasum < "$saved")
echo "keep-clipboard: before $before"
"$@"
status=$?
after=$(pbpaste | shasum)
echo "keep-clipboard: after $after"
if [[ $after != "$before" ]]; then
  pbcopy < "$saved"
  echo "keep-clipboard: the proof changed this Mac's clipboard; put its text back" >&2
  exit 1
fi
exit "$status"
