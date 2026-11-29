# ALE-366 headed proof

Evidence for https://github.com/aaalexliu/bao-browser/pull/452, run 2026-11-29 12:25 AM EST in a Tart clone of `bao-vm` (alex-m1 was locked).
The Bao profile opened the VM's installed Google Chrome, headed (`BAO_HEADED=1`).

- `main-*`: the VM's Bao.app resources with the branch's `desktop/dist/desktop/src` laid over `bao/src`, and main's `shared/takeover-overlay.js`.
- `fix-*`: the same with the branch's `shared/takeover-overlay.js` (head 23e48c72).
- `*-out.txt`: what `proof.cjs` printed. `*-owner-pill.png`: the tab while the owner holds it. `*-after-done.png`: the tab after Done.
