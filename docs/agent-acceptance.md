# Agent acceptance

Use this engineering pass after a desktop change. Keep the short human pass in [mac-test.md](mac-test.md). Build the installed app from [mac-build.md](mac-build.md). A fixture pass does not prove real-site login survival or authorize a real-site action.

## Isolate every test

Use a temporary Bao home, a temporary Chrome source profile, and a temporary native-host config. Leave vendor model keys unset. Use Playwright's pinned Chromium, never the owner's daily Chrome or Library. `BAO_HOME` alone does not move native-host manifests; set a temporary HOME too.

Do not rebuild the helper, reset TCC, request Screen Recording, enable Apple Events JavaScript, or approve a permission prompt to make a test pass. Check the selected route against the [permission requirements](permissions.md#which-grant-each-job-needs).

## Open the installed app

Open `/Applications/Bao.app` from Finder. Check the native window against [Mac launch](mac-build.md#launch), including the drag strip and title-bar double-click setting. Opening Bao starts no Chrome or Chromium process; macOS WebKit renders the UI inside Bao's native window. Open it again and check that it focuses the same window without starting another app server. Close the window, then click Bao in the Dock: the same window reopens. Quit Bao: its local server stops. Use `bao status` to confirm the Library home. Do not start a checkout `bao serve` beside the installed app: its native-host write can replace the installed manifest.

Check bundle identity and the running server's checkout:

```sh
codesign --verify --strict /Applications/Bao.app
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' /Applications/Bao.app/Contents/Info.plist
lsof -a -c node -d cwd -Fn
/bin/ls /Applications/Bao.app/Contents/Resources/bao/src/print-home.cjs /Applications/Bao.app/Contents/Resources/bao/src/engines/agent-browser-proxy.js
```

The app identifier is `dev.bao.desktop`. The server's cwd should point inside Bao.app, not a development checkout. The MCP launcher is `/Applications/Bao.app/Contents/MacOS/bao-mcp`.

## Check the two places and Runs

Check the running app in light and dark at the default window size, 720 px, 320 px, and 200% zoom. Runs opens first. The sidebar contains exactly Runs and Settings. At narrow widths, Show sidebar opens Places; Escape closes it and returns focus.

Runs and Live sit under Runs. Settings shows a section index for Mac permissions and Logins. Open Logins with Import a login… or the command list. Every screen remains reachable by keyboard and the command list. Opening a run keeps its place selected and moves focus to the content pane.

Use isolated historical fixtures for display checks, not as proof of recording:

- **Empty Runs:** Needs you shows 0 and History says No runs yet.
- **Needs you:** Paused runs and failures appear above history. A failed pass-through capture does not; it stays in history. The count matches the items. The [Runs contract](v1.md#install-and-run) owns the pass-through exception.
- **Open receipt:** Open a browser session and a run of a saved workflow from before replay was removed. Check the row name against the [Runs contract](v1.md#install-and-run), plus status, time, the browser lines that contract names, and the receipt body that contract names, including a run longer than 20 steps. Stored reasons, read-backs, owner requests, and available step pictures must remain readable. A failed receipt read offers Retry and allows another run to open.
- **Run history:** Check selection, grouping, row details, and long names against the [Runs contract](v1.md#install-and-run). Unknown dates appear last. Each row’s accessible name is the name in the [Runs contract](v1.md#install-and-run), never its raw run id.
- **Connection recovery:** Fail the first state request. Check the connection-error card and Retry. Restore the server and retry without reloading; Runs and history appear instead of a silent empty screen.
- **Access and layout:** Tab through rows and receipt controls, check visible focus, then open a row with Enter. Check reduced motion, non-color status text, full accessible names, no horizontal overflow, and reachable scrollers at every width and zoom. Read the page, take before and after screenshots, and open each image.

## Check the helper only when its feature needs it

A Bao profile or a marked copy does not use the helper. Running Chrome, the default, does. For that route, the optional `bao mcp-ax` driver, and the separate remote-debugging CLI, see [Which grant each job needs](permissions.md#which-grant-each-job-needs). Check only the relevant permission bits without changing grants. Screen Recording affects native window capture, not page screenshots.

```sh
codesign --verify --strict /Applications/Bao.app/Contents/Resources/BaoOSHelper.app
codesign -d -r- /Applications/Bao.app/Contents/Resources/BaoOSHelper.app
codesign -dv /Applications/Bao.app/Contents/Resources/BaoOSHelper.app
```

Compare the helper's identity with [Rebuild with an existing grant](mac-build.md#rebuild-with-an-existing-grant), or [Release Bao](release.md#signing) for Developer ID. macOS checks Bao for Device Control and Data Access, not this helper's identity. [Device Control and Data Access](permissions.md#device-control-and-data-access) owns that check. Packaging checks `desktop/packaging/helper-identity.js` before compiling or signing. The helper is gitignored. This Bao needs a rebuilt BaoOSHelper that does not disclaim when Bao starts it. Do not copy the helper from an older installed app before packaging: that build disclaims, and Bao rejects its permissions report.

For the existing extension host's separate grant check, use [extension.md](extension.md). Do not change its permissions as a pass-through workaround.

## Drive Chrome through MCP

Follow [Agent quickstart](agent-quickstart.md#mcp) using the [standard MCP tools](bao.md#mcp).

Against a local fixture and synthetic source profile, call `agent_browser` with `open`, inspect the native tab list, select the task tab, and use `snapshot`, `fill`, `click`, `press`, or `scroll`. Pass the latest result's `run_id` on every later command, including a continuation `open`, not only on `wait_for_owner`. Check each response before continuing. On a sign-in or human-check `halted` response, call `wait_for_owner` with that `run_id`, as [Wait for owner input in the same session](agent-browser-engine.md#wait-for-owner-input-in-the-same-session) says. Repeat `waiting`; on `ready`, take a fresh snapshot. A `closed` result ends that session. End normal work using the [task completion contract](agent-browser-engine.md#direct-mcp-commands).

Bao returns native output for ordinary commands and owner-wait status for handoffs, except a tab the owner holds, which [Wait for owner input in the same session](agent-browser-engine.md#wait-for-owner-input-in-the-same-session) defines. It records the [pass-through evidence](agent-browser-engine.md#evidence) in Runs, and omits page pictures during owner waits. That evidence section owns which page-state reads still run. It does not block final clicks. Raw evidence can contain credentials. Do not claim Bao redacts it. [Pass-through behavior](agent-browser-engine.md) owns the command, copy, recording, and cleanup contract.

Do not expect a retired-driver row. A pass-through task saves no workflow.

## Inspect evidence and cleanup

Open the running app's Runs, not a component preview. Read the page before taking a screenshot, then open the image. Capture before and after for a UI change.

Check the run's saved command arguments, native results, start/end times, and page screenshots under `shots/runs/<runId>/`. Missing pictures must have a reason, not an older picture relabeled as current. For copied and Bao-owned profiles, check explicit close, closing the owned Chrome window during a live session, disconnect, MCP stop, and keep-open against the [profile lifecycle and cleanup contract](agent-browser-engine.md#session-end). Confirm the source profile and unrelated tabs remain unchanged.

For `browser: "current"`, start a separate GUI Chrome with a throwaway profile, no debugging launch flag, and mock-keychain flags. Seed only a synthetic local sign-in before connecting. Use the signed helper with Bao's existing Device Control and Data Access grant ([Device Control and Data Access](permissions.md#device-control-and-data-access)); record `permissions-ax` without prompting. On the first MCP `open`, select `current`. Confirm the helper enables debugging and presses Allow, the first navigation opens a new tab, native form actions work, and the synthetic sign-in remains. Check Runs for command output and screenshots. Test both explicit `close` and MCP disconnect: the browser, its profile, and existing tabs must remain. Stop only the test-owned Chrome afterward. Never point this fixture pass at daily Chrome.

Historical runs, pictures, and videos stay local and readable. Do not alter or delete historical records to make a new test pass.

## Run focused checks

Run `npm run check:static`, then only the tests for the changed path. The pass-through has unit coverage in `agent-browser-proxy.test.ts`, `agent-browser-proxy-close.test.ts`, `agent-browser-startup.test.ts`, and `agent-browser-session-end.test.ts`. The native local fixture is `desktop/test/live/agent-browser-proxy.test.ts`; it requires an explicitly staged `AGENT_BROWSER_PROXY_BINARY`. Keep model keys unset and source profiles synthetic.

The PR always runs [essential checks](guardrails.md). Choose `full-suite` when that set does not cover a shared engine, recording, storage, packaging, or test-infrastructure change. State the choice and reason in the PR body. Never run the full suite on a daily profile.
