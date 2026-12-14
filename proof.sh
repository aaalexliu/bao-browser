#!/usr/bin/env bash
# ALE-1084 (ALE-1082) VM proof: does Bao's debugging-switch claim survive macOS's /tmp cleaner, so a later run turns
# off the switch Bao turned on? Run with no arguments on alex-m1. It builds main (e9e2444f, in /tmp/ale1082-main) and
# the branch checkout, then re-runs itself under vm-slot and proves both builds in one Tart VM clone against that VM's
# own Google Chrome. Run it from the root of a bao-browser checkout at the branch head. Writes out-main.txt and out-branch.txt beside itself. Exits non-zero when the branch fails.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
branch_tree=${BRANCH_TREE:-$(git rev-parse --show-toplevel)} || exit 1
export BRANCH_TREE=$branch_tree
main_tree=/tmp/ale1082-main
main_rev=e9e2444f
vm_slot=/Users/alexliu/dev/pstack-pi-runner/runner/vm-slot

if [ -z "${TART_VM:-}" ]; then
  [ -d "$main_tree" ] || git -C "$branch_tree" worktree add --detach "$main_tree" "$main_rev" || exit 1
  for tree in "$main_tree" "$branch_tree"; do
    echo "building $tree at $(git -C "$tree" rev-parse --short HEAD)"
    [ -d "$tree/node_modules" ] || (cd "$tree" && npm ci > /dev/null) || exit 1
    (cd "$tree" && npm run build:desktop > /dev/null) || exit 1
  done
  exec "$vm_slot" run ALE-1082 --memory 4096 -- "$0"
fi

vm=$TART_VM
vx() { tart exec "$vm" "$@"; }
vxi() { tart exec -i "$vm" "$@"; }
step() { vx sh /Users/admin/proof/vm-steps.sh "$@"; }
drive() { vx sh -c 'cd ~/proof && "$HOME/bao-$1/node/bin/node" driver.cjs "$HOME/bao-$1" "$2"' sh "$@"; }
say() { echo "== $(date -u +%H:%M:%S) $*"; }

say "VM $vm: setup"
vx mkdir -p /Users/admin/proof
tar -C "$here" -cf - driver.cjs vm-steps.sh vm-setup.sh | vxi tar -C /Users/admin/proof -xf -
vx sh /Users/admin/proof/vm-setup.sh
for build in main branch; do
  tree=$main_tree; [ $build = branch ] && tree=$branch_tree
  vx sh -c "rm -rf ~/bao-$build && cp -R /Applications/Bao.app/Contents/Resources ~/bao-$build"
  tar -C "$tree/desktop/dist/desktop/src" -cf - . | vxi tar -C "/Users/admin/bao-$build/bao/src" -xf -
  tar -C "$tree/desktop/dist/shared" -cf - . | vxi tar -C "/Users/admin/bao-$build/shared" -xf -
  echo "overlay ~/bao-$build: Bao.app $(vx defaults read /Applications/Bao.app/Contents/Info.plist CFBundleShortVersionString) Resources + $build dist ($(git -C "$tree" rev-parse --short HEAD))"
done
step warm

prove() {
  local build=$1
  local out=$here/out-$build.txt
  {
    say "BUILD $build ($(git -C "$([ "$build" = main ] && echo $main_tree || echo $branch_tree)" rev-parse --short HEAD))"
    step reset "$(date -u +%m%d%H%M%Y.%S)"
    step start-chrome
    say "1. Run 1: open a session on running Chrome (real chrome-hold), then SIGKILL the holder"
    r1=$(drive "$build" open-kill 2>&1); echo "$r1"
    claim=$(echo "$r1" | grep '^CLAIM ' | tail -1 | sed 's/^CLAIM \(.*\) = .*/\1/')
    say "2. Four idle days: clock +5 days, then /usr/libexec/tmp_cleaner"
    step idle "$claim"
    say "3. Run 2: open a session again, detach it (the run ends), wait 10 s"
    drive "$build" open-detach
    step quit-chrome
    if [ "$build" = branch ]; then
      say "4. The owner's own switch: no claim anywhere, checkbox on in Local State before Chrome starts"
      step reset "$(date -u +%m%d%H%M%Y.%S)"
      step start-chrome
      step quit-chrome > /dev/null
      step seed-owner-switch
      step start-chrome
      step wait-listen
      drive "$build" open-detach | sed 's/^/OWNER /'
      step quit-chrome | sed 's/^/OWNER /'
    fi
  } 2>&1 | tee "$out.tmp"
  mv "$out.tmp" "$out"
}

verdict() {
  local build=$1 fails=()
  local out=$here/out-$build.txt
  local r1 kept r2listen r2holder ls ownerlisten ownerclaim
  r1=$(awk '/^== .* 2\. /{exit} /^CLAIM /' "$out" | tail -1)
  kept=$(grep '^CLEANER claim after:' "$out" | grep -c 'present')
  r2listen=$(awk '/^== .* 3\. /{on=1} /^== .* 4\. /{on=0} on && /^LISTEN /' "$out" | tail -1)
  r2holder=$(awk '/^== .* 3\. /{on=1} /^== .* 4\. /{on=0} on && /^HOLDER alive|^HOLDER gone/' "$out" | tail -1)
  ls=$(awk '/^== .* 3\. /{on=1} /^== .* 4\. /{on=0} on && /^LOCALSTATE /' "$out" | tail -1)
  [[ $r1 == *'{"owned":true}'* ]] || fails+=("run 1 left no owned claim")
  if [ "$build" = main ]; then
    ((kept == 0)) || fails+=("tmp_cleaner kept the claim")
    [[ $r2listen == *127.0.0.1:* ]] || fails+=("Chrome stopped listening")
    [[ $r2holder == "HOLDER alive"* ]] || fails+=("holder gone")
    [[ $ls == *'"user-enabled":true'* ]] || fails+=("Local State not user-enabled:true")
    if ((${#fails[@]})); then echo "VERDICT main FAIL: the bug did not reproduce: $(IFS=';'; echo "${fails[*]}")"
    else echo "VERDICT main PASS (bug reproduced): claim {\"owned\":true} in /tmp, tmp_cleaner deleted it, run 2 left Chrome listening with the holder alive, Local State user-enabled:true after quit"; fi
    return 0
  fi
  ((kept == 1)) || fails+=("tmp_cleaner removed the claim")
  [[ $r2listen == *"listens on none"* ]] || fails+=("Chrome still listening after run 2: $r2listen")
  [[ $r2holder == "HOLDER gone"* ]] || fails+=("holder still alive after run 2")
  [[ $ls == *'"user-enabled":false'* ]] || fails+=("Local State after quit: $ls")
  ownerlisten=$(grep '^OWNER LISTEN ' "$out" | tail -1)
  ownerclaim=$(grep '^OWNER CLAIM ' "$out" | tail -1)
  [[ $ownerlisten == *127.0.0.1:* ]] || fails+=("owner's switch: Chrome stopped listening")
  [[ $ownerclaim == *'{"owned":false}' ]] || fails+=("owner's switch: claim $ownerclaim")
  if ((${#fails[@]})); then echo "VERDICT branch FAIL: $(IFS=';'; echo "${fails[*]}")"; return 1; fi
  echo "VERDICT branch PASS: claim {\"owned\":true} in Application Support survived tmp_cleaner, run 2 turned the switch off (no listener, holder gone, Local State user-enabled:false), and the owner's own switch stayed on with claim {\"owned\":false}"
}

prove main
prove branch
alerts=$(vx cat /Users/admin/proof/alert.log 2> /dev/null)
for build in main branch; do echo "ALERTS answered later by the watcher: ${alerts:-none}" | tee -a "$here/out-$build.txt"; done
status=0
for build in main branch; do
  v=$(verdict $build) || status=1
  echo "$v" | tee -a "$here/out-$build.txt"
done
exit $status
