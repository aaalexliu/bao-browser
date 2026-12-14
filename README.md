# ALE-1084 VM proof: the switch claim and macOS's /tmp cleaner

Rerun on alex-m1 from the root of a bao-browser checkout at the branch head: `~/dev/bao-evidence/2026-12-14-thrivepass-claims/debugging-left-on/vm-proof/proof.sh` (no args). It builds main `e9e2444f` (in `/tmp/ale1082-main`) and that checkout at its head (`eeea146e` in the saved run), then re-runs itself under `vm-slot` in one `bao-vm` clone.
In the VM, each build's `desktop/dist` sits over a copy of Bao.app 0.3.6's Resources (`~/bao-main`, `~/bao-branch`). `driver.cjs` calls that build's `openCurrentChrome` on the VM's own Chrome 158, which spawns the real `chrome-hold`.
`vm-setup.sh` grants Accessibility to `dev.bao.desktop` and `dev.bao.oshelper` in TCC.db and turns network time off.
macOS asks once whether Chrome may find local-network devices. That alert takes focus, so the helper cannot press Chrome's Allow sheet. A watcher in `vm-steps.sh` answers it, and each output's `ALERTS` line logs when.
Steps per build: 1. run 1, then SIGKILL the holder. 2. clock +5 days, `sudo /usr/libexec/tmp_cleaner`. 3. run 2, detach, wait 10 s, quit Chrome (SIGTERM), read `Local State`. 4. Branch only: the owner's own switch, seeded in `Local State`.
`out-main.txt` and `out-branch.txt` hold one full run each, and each ends with its `VERDICT` line. The script exits non-zero when the branch fails.
