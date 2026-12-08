---
name: verify-bao
description: Verify Bao's pass-through Chrome control, command recording, and Runs on isolated local fixtures without daily profiles, model accounts, or native permission grants.
---

# Verify Bao

Read [the feature map](features/README.md) and choose the affected entry points. The former live-driver baseline helper has been removed with that driver. Saved-workflow replay was removed; see `docs/replay-removed.md`.

## Safety boundary

Use a disposable checkout, temporary HOME and Bao home, a synthetic Chrome source profile, and pinned Playwright Chromium. `BAO_HOME` alone does not isolate native-host writes. Never use the installed or daily Chrome, real profiles, real Library, real sites, model accounts, or shared browser discovery for a fixture test.

Unset vendor API keys and inherited `BAO*` settings. Set `BAO_TEST_BROWSER` to Playwright's pinned binary before changing HOME, or preserve the browser-cache path explicitly. The proxy requires `BAO_AGENT_BROWSER_PROFILE_ROOT` to name the synthetic source when a test browser is set.

Do not request Screen Recording, Accessibility, Automation, keychain access, Apple Events JavaScript, helper builds, or TCC changes to make a test pass. Page screenshots use CDP. A permission banner is not a reason to grant anything.

## Focused executable checks

Run the affected test files with `npm run test:focused -- <file> ...`, such as `npm run test:focused -- unit/mcp.test.js agent-browser-startup.test.js`. It builds `desktop/dist`, then runs only those files under the lane's sanitized environment and exits. Do not run a whole local suite for a focused change.

- Command forwarding: `agent-browser-proxy.test.js` and `unit/mcp.test.js`.
- Browser startup: `agent-browser-startup.test.js`.
- Session teardown: `agent-browser-proxy-close.test.js`.
- Owner handoff: `agent-browser-owner-wait.test.js`.
- Tool list: `mcp-tools.test.js`.

For real native CLI forwarding on a local fixture, stage the pinned executable with `desktop/packaging/stage-agent-browser.mjs` into a temporary directory. Run `desktop/test/live/agent-browser-proxy.test.js` with `AGENT_BROWSER_PROXY_BINARY` set to that file and `AGENT_BROWSER_PROXY_ARTIFACTS` set outside the checkout. The fixture supplies its own source profile and temp homes. Do not set `AGENT_BROWSER_PROXY_INSTALLED_CHROME` for ordinary fixture work.

## Running-app UI proof

Start only the test-owned app, using `startApp` with an explicit temp home and no extension host, or `bao serve` with a temporary HOME too. Read `/api/state` to confirm the temp Library, expected records, and server identity before driving it.

Use `chrome-devtools-axi` with a unique session, its own temporary UI profile, and the pinned Chromium executable. Never enable automatic connection or reuse a shared browser bridge. Read `snapshot` before each screenshot and open the saved image. Sidebar buttons can redraw; use stable selectors with `chrome-devtools-axi run` when a fresh ref would expire.

Capture before and after on the running app. Check stored command/run effects through an independent read. State whether a run came from real recording or a planted historical fixture; a planted run proves display only. Raw pass-through command arguments, native output, and screenshots can contain credentials. Do not claim they are redacted.

After proof, close only the named test-owned MCP, UI bridge, browsers, and app. Verify their PIDs and profile owners are gone and the app URL no longer answers. Remove only this run's temp homes and profiles; keep evidence. Do not kill by process name or sweep directories by prefix.

## Drive Bao with agent-desktop

Bao's own window is a WKWebView, not Chrome, so CDP tools cannot reach it. `agent-desktop` drives it through WebKit's accessibility tree. It needs a Mac whose screen is unlocked: at the lock screen the window draws blank and agent-desktop reads no tree. When the Mac stays locked, run the same commands through `tart exec "$TART_VM"` inside a Tart VM that `vm-slot` gives you, as in step 1 of [the signed-in route](#prove-a-card-in-claude-desktop-signed-in-inside-a-tart-vm). `vm-slot` is the runner's turn-taker for the two VMs macOS runs at once; a lead reaches it as `<prompts>/../vm-slot`, and on alex-m1 it is `~/dev/pstack-pi-runner/runner/vm-slot`. Never start, stop or delete a VM yourself.

Package a dev Bao into a `.noindex` `BAO_DIST` as [the Mac build guide](../../../docs/mac-build.md) says. Start it under a temp HOME. Bao refuses to start when the temp HOME lacks `Library/Application Support`, so create the folder first:

```sh
mkdir -p "$TMP_HOME/Library/Application Support/bao"
open -n --env HOME="$TMP_HOME" --env BAO_PORT=4797 -a "$BAO_DIST/Bao.app"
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

## Prove a card in Claude Desktop without signing in

A change to what Claude Desktop shows for a Bao tool result needs a Claude Desktop screenshot; the viewer tests stand in for the host and miss host rules, such as Claude drawing no app for a result with `isError: true`. On alex-m1, build this checkout and run the script under `vm-slot`:

```sh
npm run build:desktop
<prompts>/../vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/claude-card-proof/keep-clipboard.sh scripts/live-card-proof/run.sh /tmp/live-card-proof
```

`vm-slot` boots a clone of the Tart VM `bao-vm` with those settings and names it in `$TART_VM`: the tall screen keeps the card whole in the chat, and the bigger disk keeps Claude's low-disk notice off it. The script refuses to run without `$TART_VM`. It copies in this Mac's `/Applications/Claude.app` and this checkout's `desktop/dist`, and opens Claude Desktop in third-party mode. That mode needs no Claude account: chat goes to `scripts/claude-card-proof/gateway.mjs`, a local stand-in for the model that plays `scripts/live-card-proof/plan.json` instead of thinking. Bao runs that task for real on `scripts/claude-card-proof/fixture.html`. The script types "Bao card proof, card 1"; the gateway answers with `start_task` and six `agent_browser` calls in one turn. "Bao card proof, card 2" opens `signin.html`, which stops for the owner. After each turn the gateway holds the reply while the script takes a window shot with `start_task`'s one card whole. The script types each message, never pastes: the VM shares its clipboard with this Mac. `keep-clipboard.sh` fails the run when this Mac's clipboard changed, and puts the old text back. A run takes about 12 minutes once `vm-slot` has a VM for it. `vm-slot` deletes the VM when the script ends.

The out folder gets `1-one-card.png` (the card after turn 1), `1b-calls-opened.png` (Claude's folded `agent_browser` calls, opened), `2-owner-wait.png` (the card waiting for the sign-in), `gateway.log`, and Bao's MCP traffic as `mcp-in.jsonl` and `mcp-out.jsonl`. Open each picture. A failed run also saves `last-screen.png`. To prove different calls, edit `plan.json` and `fixture.html`. `scripts/run-card-proof/steps.sh` runs the same way with 22 calls in one turn and shoots `get_run`'s card and its full-screen step list (`1-run-card.png`, `2-steps-newest-first.png`, `3-steps-oldest-first.png`). On a busy Mac Bao's Chrome can start too slowly: `steps.sh` then fails with "browser steps failed", while `live-card-proof` still exits 0 with a card that reads "Failed: Chrome debugging port did not open". `live-card-proof` can also stop at turn 2 with no message when Claude's message box is slow to come back. [ALE-515](https://linear.app/aaalexliu/issue/ALE-515) fixes both. Run it again.

### Prove a Bao update in the middle of a chat

Run this before any release that changes `desktop/src/mcp/` or the updater, and paste its result in the PR:

```sh
npm run build:desktop
<prompts>/../vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/claude-card-proof/keep-clipboard.sh scripts/live-card-proof/run.sh --update /tmp/live-card-update
```

It plays `scripts/live-card-proof/plan-update.json`. Turn 1 draws a card and finishes the task. The script then swaps in a newer build the way an app update does: the folder Bao runs from is replaced and the old one deleted, and the newer build's `get_run` description says "(newer Bao build)". Turn 2 makes a `get_run` call, the script opens turn 1's step list ("See all N steps"), and a new chat draws a new card. The run fails unless each of those cards reads Bao after the swap and the model in the new chat gets the newer build's tools. The out folder gets `u1-card-before-update.png`, `u2-tool-call-after-update.png`, `u3-old-card-refreshed.png` and `u4-new-chat-card.png`, the gateway's `tools.jsonl` (the tools Claude sent the model on each request), and each connection's traffic and stderr as `conn-<pid>-in.jsonl`, `conn-<pid>-out.jsonl` and `conn-<pid>-err.log`. On a build that stops `bao mcp` for an update, as 0.3.14 did, it fails at `u2-tool-call-after-update` and Claude says "bao stopped running". It takes about 14 minutes. `docs/agent-quickstart.md` has the Claude Desktop facts it rests on.

Claude Desktop's own app draws the cards, so the proof keeps the rules the app applies, known or not. Third-party mode differs from a signed-in Claude Desktop in these ways, so the proof cannot show them:

- Third-party chat runs through Claude Code, not claude.ai. It fills each JSON-schema `default` into every tool call; signed-in Claude Desktop did not ([ALE-244](https://linear.app/aaalexliu/issue/ALE-244) run). A default on an open-only field breaks every later command here first.
- The web app ships inside Claude.app, while signed-in Claude Desktop loads claude.ai, which can be newer.
- Claude connects a `managedMcpServers` entry without the MCP Apps capability, so the script adds Bao as a local server, the way a signed-in owner does.
- No model runs. The proof shows how Claude draws a result, not how a model picks calls or reads results.
- Whether third-party chat hands the app the same fields as signed-in chat (`content` and `isError`, without `_meta` and `structuredContent`) is not checked separately. Its model reads `structuredContent` in place of `content` when a result has one ([ALE-532](https://linear.app/aaalexliu/issue/ALE-532)), so a result meant for the model keeps its words in `content` alone.

## Prove what Codex shows without signing in

A change to what the Codex app or the Codex CLI shows for a Bao tool result needs their screenshots. On alex-m1, build this checkout and run the script under `vm-slot`:

```sh
npm run build:desktop
<prompts>/../vm-slot run KEY --memory 4096 --display 1200x1800 --disk-size 60 -- scripts/codex-card-proof/run.sh /tmp/codex-card-proof
```

The script downloads the newest Codex app (`ChatGPT.app`, bundle id `com.openai.codex`) from its update feed into `/tmp/codex-card-proof.noindex` once (`CODEX_PROOF_CACHE` moves that folder; `CODEX_APP` names an app to use instead), copies it and this checkout's `desktop/dist` into the VM, and points Codex at `scripts/codex-card-proof/responses.mjs`, a local stand-in for OpenAI's Responses API that plays `plan.json`. The custom model provider sets `requires_openai_auth = false`, so neither the app nor the CLI asks for a sign-in. Bao runs the task for real on the Claude proof's `fixture.html`, one plan step per chat turn, first in the Codex app and then twice in the Codex CLI that ships inside it (`Contents/Resources/codex-cli`), running in Terminal: once in its default view and once with `--no-alt-screen`, its inline view. As in the Claude proof, the stand-in holds each turn after its result while the script takes a window shot. The script types each message with real keystrokes and never pastes, because a Tart VM shares its clipboard with alex-m1. After each pass the script reads Bao's newest run and exits nonzero unless it recorded the task as scripted: open, snapshot and click passed, the checkout click failed, and the run passed. A CLI pass that did not, such as when Bao's Chrome started too slowly on a busy Mac, gets one more try. `scripts/codex-card-proof/failed-open.sh`, run under `vm-slot` the same way, checks that check: it plays the plan with `start_task` on a closed port and passes only when the proof fails and says why. Before the first CLI message the script waits until Terminal's window reads 1199x1699 at (0, 30), the most Terminal gives for 1200x1760, so every CLI shot is 2398x3398 px, and it exits nonzero when the window never gets there. `scripts/codex-card-proof/misplaced-terminal.sh once|always` checks that: it moves Terminal's window to the wrong place on the first move or on every move, and passes when the shots still come out full size or the proof says the window did not take its size. A run takes 20 to 35 minutes once `vm-slot` has a VM for it, more when alex-m1 is busy.

The out folder gets `app-1-start.png` to `app-6-get-run.png`, `cli-1-start.png` to `cli-7-end.png`, `cli-inline-1-start.png` to `cli-inline-7-end.png`, each pass's `state-app/`, `state-cli/` and `state-cli-inline/` (the stand-in's `responses.log` and every request Codex sent it in `requests.jsonl`, which is what the model would read), and Bao's MCP traffic as `mcp-in.jsonl` and `mcp-out.jsonl`. Open each picture. A failed run also saves `last-screen.png`. To prove different calls, edit `plan.json`, and the `names` list and `expected` in `run.sh`.

What the proof keeps and what it cannot show:

- The Codex app asks Bao for MCP Apps (`io.modelcontextprotocol/ui`) on each chat's connection, so Bao draws its run card there. The CLI asks for none, so it gets text: under each `Called bao.<tool>` it shows the last 3 lines of the result, or the first 3 in its inline view.
- The app runs Codex's code mode: the model reaches Bao only from an `exec` script, as `tools.mcp__bao__<tool>`, and Bao's tools are left out of `exec`'s description. The stand-in writes that script with a pragma that waits up to 3 minutes; a real model whose call runs past `exec`'s 30 seconds gets `Script running with cell ID` and calls `wait`. The CLI here calls Bao's tools as plain functions.
- Codex starts Bao for each new chat and leaves a server still starting out of that turn, so the script opens the chat with a warm-up message before the first card.
- No model runs and no OpenAI account is signed in, so account features, plugins and the model list are missing. The proof shows how Codex draws a result, not how a model picks calls.

## Prove a card in Claude Desktop signed in, inside a Tart VM

Use this only when the owner asks for the final check on his own account. Claude Desktop needs the owner's sign-in, and only the owner can give it, so plan one round trip with them.

1. Hold a VM for the whole session with one `vm-slot` command in the background. It waits for one of the two VMs macOS runs at once, boots a clone of `bao-vm`, and keeps it while the `sleep` runs. `--memory 4096` is enough for Claude, Chrome and Bao. Each clone takes about 6 GB of disk.

   ```sh
   rm -f /tmp/KEY-vm
   <prompts>/../vm-slot run KEY --memory 4096 -- sh -c 'echo "$TART_VM $$" > /tmp/KEY-vm; exec sleep 7200' > /tmp/KEY-vm.log 2>&1 &
   ```

   Once the VM answers `tart exec`, `/tmp/KEY-vm` holds its name and the `sleep`'s pid; `<vm>` below is that name. While it waits for a slot, `/tmp/KEY-vm.log` says who holds them. The `sleep` ends the session after two hours, so a lead that dies holds the VM no longer than that.

2. Copy Claude in from the host. The claude.ai download returns 403 inside the VM. `tar -C /Applications -cf - Claude.app | tart exec -i <vm> tar -C /Applications -xf -` takes seconds. Run `xattr -dr com.apple.quarantine "/Applications/Google Chrome.app"` in the VM, or Gatekeeper stops Bao's first Chrome launch.
3. Put the branch's Bao in the VM. Copy the VM's own `/Applications/Bao.app/Contents/Resources` to `~/bao-dev`, then lay the branch's `npm run build:desktop` output over it: `desktop/dist/desktop/src` onto `~/bao-dev/bao/src` and `desktop/dist/shared` onto `~/bao-dev/shared`, with `tar | tart exec -i`. Write `~/Library/Application Support/Claude/claude_desktop_config.json` in the VM with a `bao` entry that runs `/opt/homebrew/bin/node ~/bao-dev/bao/src/app/cli.js mcp`, with `BAO_HOME` and `BAO_AGENT_BROWSER_PROFILE_ROOT` set to throwaway folders, `BAO_AGENT_BROWSER` set to `~/bao-dev/agent-browser/agent-browser` and `BAO_HEADED=1`. Without `BAO_HEADED=1`, every card says "Page screenshot unavailable: cdp timeout Page.captureScreenshot".
4. Sign in. Copying the host's sign-in fails: Claude's "Claude Safe Storage" keychain key raises a prompt that nobody can answer at a locked screen. In the VM, choose Continue with email and send the link to the owner's address. Ask the owner to paste the link, without opening it, within about 10 minutes; links expire after about 15. Run `open '<link>'` in the VM. Safari asks to open Claude, and only a click through the tree reaches that Allow button: `agent-desktop find --app Safari --role button --name Allow --exact`, then `agent-desktop click <ref>`. If Claude shows "Couldn't verify your browser", quit Claude, click Safari's **Open app** button through the tree, and click Allow again.
5. Run the task. Claude's chat is mostly missing from the tree, so use `agent-desktop mouse-click --headed --xy` from screenshots. The left of the two buttons at the top of the sidebar switches from Code to Chat. To type, take the message box ref from `agent-desktop find --app Claude --role textfield`, then run `agent-desktop type --headed --interval-ms 15 <ref> '<prompt>'` and `press return --headed`. Do not paste: the VM shares its clipboard with the host, so a paste replaces the host's clipboard. Tell the model to pass `browser: "bao"` on `open` only; Bao refuses `browser` on a later command. Each `agent_browser` result should show a card under "bao · agent_browser".
6. Shoot it. In the VM, `screencapture -x /tmp/v.png && sips -Z 1440 /tmp/v.png --out /tmp/vs.png`, then copy it out with `tart exec <vm> cat /tmp/vs.png > out.png`. The wheel does not scroll the chat over a card, so scroll with `mouse-wheel --headed --x 450 --y 400 --dy 6` over the left margin, or click the round down-arrow button. After a Claude restart, the cards fold into "Used Bao"; click it to open them. Hover a macOS notification and click its close button when it covers a card's status.
7. Clean up. Choose Log out in the account menu at the bottom of Claude's sidebar, then end the hold with `kill "$(cut -d ' ' -f 2 /tmp/KEY-vm)"`. `vm-slot` then stops and deletes the clone.

## Choose remote checks

Every PR runs static gates and `test/essential.json`. Add `full-suite` for shared engine, lifecycle, recording, storage, packaging, or test-infrastructure changes that the essential set does not cover. State the choice and reason in the PR body. Prefer the opt-in remote check over a whole local suite on the shared Mac. See [guardrails](../../../docs/guardrails.md).
