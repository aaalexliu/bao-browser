---
name: verify-bao
description: Verify Bao's pass-through Chrome control, command recording, Runs, and Library on isolated local fixtures without daily profiles, model accounts, or native permission grants.
---

# Verify Bao

Read [the feature map](features/README.md) and choose the affected entry points. The former live-driver baseline helper has been removed with that driver. Do not use historical saved workflows as current recording/replay proof.

## Safety boundary

Use a disposable checkout, temporary HOME and Bao home, a synthetic Chrome source profile, and pinned Playwright Chromium. `BAO_HOME` alone does not isolate native-host writes. Never use the installed or daily Chrome, real profiles, real Library, real sites, model accounts, or shared browser discovery for a fixture test.

Unset vendor API keys and inherited `BAO*` settings. Set `BAO_HEAL_CURSOR_ACCOUNT=0`. Set `BAO_TEST_BROWSER` to Playwright's pinned binary before changing HOME, or preserve the browser-cache path explicitly. The proxy requires `BAO_AGENT_BROWSER_PROFILE_ROOT` to name the synthetic source when a test browser is set.

Do not request Screen Recording, Accessibility, Automation, keychain access, Apple Events JavaScript, helper builds, or TCC changes to make a test pass. Page screenshots use CDP. A permission banner is not a reason to grant anything.

## Focused executable checks

Run the affected test files with `npm run test:focused -- <file> ...`, such as `npm run test:focused -- unit/mcp.test.js agent-browser-startup.test.js`. It builds `desktop/dist`, then runs only those files under the lane's sanitized environment and exits. Prefix a name that is in both `desktop/test/unit` and `desktop/test/replay` with its folder. Do not run a whole local suite for a focused change.

- Command forwarding: `agent-browser-proxy.test.js` and `unit/mcp.test.js`.
- Browser startup: `agent-browser-startup.test.js`.
- Session teardown: `agent-browser-proxy-close.test.js`.
- Owner handoff: `agent-browser-owner-wait.test.js`.
- Retired workflow refusal: `unit/mcp.test.js` and `catalog.test.js`.

For real native CLI forwarding on a local fixture, stage the pinned executable with `desktop/packaging/stage-agent-browser.mjs` into a temporary directory. Run `desktop/test/live/agent-browser-proxy.test.js` with `AGENT_BROWSER_PROXY_BINARY` set to that file and `AGENT_BROWSER_PROXY_ARTIFACTS` set outside the checkout. The fixture supplies its own source profile and temp homes. Do not set `AGENT_BROWSER_PROXY_INSTALLED_CHROME` for ordinary fixture work.

## Running-app UI proof

Start only the test-owned app, using `startApp` with an explicit temp home and no extension host, or `bao serve` with a temporary HOME too. Keep native replay video off. Read `/api/state` to confirm the temp Library, expected records, and server identity before driving it.

Use `chrome-devtools-axi` with a unique session, its own temporary UI profile, and the pinned Chromium executable. Never enable automatic connection or reuse a shared browser bridge. Read `snapshot` before each screenshot and open the saved image. Sidebar buttons can redraw; use stable selectors with `chrome-devtools-axi run` when a fresh ref would expire.

Capture before and after on the running app. Check stored command/run effects through an independent read. State whether a workflow came from real recording, import, or a planted historical fixture; a planted workflow proves display/refusal only. Raw pass-through command arguments, native output, and screenshots can contain credentials. Do not claim they are redacted.

After proof, close only the named test-owned MCP, UI bridge, browsers, and app. Verify their PIDs and profile owners are gone and the app URL no longer answers. Remove only this run's temp homes and profiles; keep evidence. Do not kill by process name or sweep directories by prefix.

## Drive Bao with agent-desktop

Bao's own window is a WKWebView, not Chrome, so CDP tools cannot reach it. `agent-desktop` drives it through WebKit's accessibility tree. It needs a Mac whose screen is unlocked: at the lock screen the window draws blank and agent-desktop reads no tree. When the Mac stays locked, run the same commands inside a macOS VM, such as a Tart clone that has agent-desktop, through `tart exec`.

Package a dev Bao into a `.noindex` `BAO_DIST` as [the Mac build guide](../../../docs/mac-build.md) says. Start it under a temp HOME. Bao refuses to start when the temp HOME lacks `Library/Application Support`, so create the folder first:

```sh
mkdir -p "$TMP_HOME/Library/Application Support/bao"
open -n --env HOME="$TMP_HOME" --env BAO_PORT=4797 --env BAO_HEAL_CURSOR_ACCOUNT=0 -a "$BAO_DIST/Bao.app"
until curl -s -o /dev/null http://127.0.0.1:4797/; do sleep 0.5; done
BAO_PID=$(pgrep -f "^$BAO_DIST/Bao.app/Contents/MacOS/bao$")
```

These forms work on that window with agent-desktop 1.2.0:

```sh
W=$(agent-desktop list-windows --app Bao | jq -r --argjson p "$BAO_PID" '.data[] | select(.pid == $p and .title == "Bao") | .id')
agent-desktop move-window --app Bao --window-id "$W" --x 40 --y 60
agent-desktop resize-window --app Bao --window-id "$W" --width 1280 --height 720
R=$(agent-desktop find --app Bao --window-id "$W" --role button --name Settings --exact | jq -r '.data.matches[0].ref_id')
agent-desktop get "$R" --property bounds
agent-desktop click "$R"
B=$(agent-desktop find --app Bao --window-id "$W" --role disclosure --name "Technical details" | jq -r '.data.matches[0].bounds | "\((.x + 40) | floor),\((.y + .height / 2) | floor)"')
agent-desktop mouse-click --headed --xy "$B"
agent-desktop press cmd+k --app Bao --window-id "$W"
K=$(agent-desktop find --app Bao --window-id "$W" --role button --name "Toggle appearance" | jq -r '.data.matches[0].ref_id')
agent-desktop click "$K"
screencapture -x -o -l "${W#w-}" step.png
```

- Pick the window by pid and pass `--window-id` to every command, `move-window` and `resize-window` included. `--app Bao` alone also matches an installed Bao and BaoCaptureBar. When the window would run past the bottom of the screen, macOS clamps it and `resize-window` reports `TIMEOUT`.
- Find by `--role` and `--name`. `--text` matches every ancestor whose subtree holds the text, so its first match is the window, and on a busy page it can come back empty. In the WKWebView a tab is `radiobutton`, an `aria-pressed` button is `switch`, a table cell is `cell`, a `<select>` is `combobox`, and a `<details>` summary is `disclosure`.
- A match with a ref carries no bounds. Read them with `get <ref> --property bounds`.
- A `<details>` summary has no ref, so `click` and `expand` cannot take it. Its match carries bounds; click a point inside them with `mouse-click --headed --xy`.
- `select` on a `<select>` does not fire `change`, so Bao applies nothing. It either reports `"ok":true` or times out and leaves WebKit's Reload menu open; press `escape` to close it. Switch the theme with the Cmd-K palette's Toggle appearance instead.
- `screencapture -l` takes agent-desktop's window id without `w-`. `"ok":true` can mean nothing changed, so open each screenshot.

## Choose remote checks

Every PR runs static gates and `test/essential.json`. Add `full-suite` for shared engine, lifecycle, recording/replay, storage, packaging, or test-infrastructure changes that the essential set does not cover. State the choice and reason in the PR body. Prefer the opt-in remote check over a whole local suite on the shared Mac. See [guardrails](../../../docs/guardrails.md).
