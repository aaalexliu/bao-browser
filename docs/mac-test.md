# Test Bao on a Mac

Bao is already installed. For a rebuild, see [Build Bao on a Mac](mac-build.md).

For desktop clients, see [Desktop client checks](desktop-clients-test.md).

## Open

Open Bao from Finder. Double-click `/Applications/Bao.app`. Do not use Terminal.

The Bao window has no address bar. Runs opens first. The sidebar has Runs and Settings.

Check helper presence and the chosen route against [Which grant each job needs](permissions.md#which-grant-each-job-needs).

## Run a task

1. Add Bao to Claude Code or Codex with `bao agent config claude --write` or `codex`.
2. Ask the agent to open a page you can read without signing in and name its main heading.
3. Watch Chrome. Bao opens its own tab for the task.

The task appears in Runs. Open it. The receipt shows the last page picture, the steps, and the agent's report.

## Optional

- Ask for a site that needs you to sign in. The run pauses on **needs you** until you finish.
- A bot check pauses on **needs you**. Bao does not try to solve it.
- Click **Open trace** on the receipt. The trace view lists each step.
