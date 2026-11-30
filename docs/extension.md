# Chrome extension

The Bao extension lets an agent's `agent_browser` session drive its own tabs in the Chrome already on this machine, through the gated [Running Chrome](#running-chrome) route. The page sees that profile's cookies and fingerprint.

The extension is not in the Chrome Web Store. Load the unpacked build.

## Install on a Mac

1. `npm ci`
2. `npm run build:desktop`
3. `npm run build:extension`

   This writes `extension/dist`. The private key is not in the repo. The unpacked id is `jcjcpblcjaakcmbgljdjkfgmmdfdbnfj`, from the public key in `extension/manifest.json`.

4. `./install-extension.sh`

   The script copies `extension/dist` to `~/.bao-browser/extension`. `BAO_EXTENSION_DIR` overrides that path. Load the staged directory. It stays put when you rebuild.

5. `npm run bao`

   `bao serve` installs the native host `com.bao.desktop` for the current user:

   - `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.bao.desktop.json`
   - `~/Library/Application Support/Chromium/NativeMessagingHosts/com.bao.desktop.json`

   Linux uses `~/.config/google-chrome/NativeMessagingHosts/` and the Chromium equivalent. The host is a small stdio bridge. It checks a token in a `0600` file under the Bao home and then forwards frames to the app. The extension never reads that token. Chrome's `allowed_origins` is this extension id, so a web page cannot open the pipe.

6. In Chrome, open `chrome://extensions`, turn on Developer mode, and Load unpacked `~/.bao-browser/extension`.
7. Click the Bao icon. The popup says `Linked to Bao.` when the link is open.

## Reload and the native host

After `./install-extension.sh`, click Reload on the Bao card at `chrome://extensions`.

`npm run bao` is `bao serve`. Each start rewrites the native-host manifest and `bao-native-host.sh`. The bridge socket is `/tmp/bao-<first 16 hex digits of SHA-256 of the resolved serve home>/bridge.sock`. That path does not follow `TMPDIR`. The wrapper and the token stay in `extension-host` in the serve home: `$BAO_HOME/extension-host` when `BAO_HOME` is set, otherwise `~/Library/Application Support/bao/extension-host` on macOS and `~/.local/share/bao/extension-host` elsewhere. Bao can keep an older library instead, as [Agent quickstart](agent-quickstart.md#desktop-service) says. `bao serve` prints the home it chose. Runs live in the same home, beside `extension-host`. The token file stays when it is already there. The open port drops because the socket is replaced.

Chrome reads `com.bao.desktop.json` when the browser starts. On macOS that file is `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.bao.desktop.json`. On Linux it is `~/.config/google-chrome/NativeMessagingHosts/com.bao.desktop.json`. `allowed_origins` is `chrome-extension://jcjcpblcjaakcmbgljdjkfgmmdfdbnfj/`. The same manifest is written for Chromium.

The wrapper path inside that file is `extension-host/bao-native-host.sh` in the serve home. While that path is unchanged, the next `connectNative` runs the new wrapper. A different home changes the path. Quit Chrome and open it again so Chrome picks up the new path.

The extension connects on install, on Chrome startup, and on the `bao-link` alarm about once a minute. Reload the extension to connect again immediately. Click the Bao icon. The popup says `Linked to Bao.` when the native port is open, and `Bao isn't running.` when it is closed.

Branded Chrome ignores `--load-extension` (the command-line switch was removed). Load unpacked is how a person installs this build. The throwaway proof uses Chrome for Testing, which still accepts `--load-extension`.

## What it can touch

Nothing happens until a Running Chrome lease opens a tab. The extension asks for no host permission, at install or later; `chrome.debugger` reaches the tabs it opens without one. It reads and drives only the tabs a lease opened and the pages those tabs opened.

- `navigator` is not patched. The extension does not invent a user agent, client hints, or a TLS fingerprint.
- Captchas and challenge widgets are not solved and not clicked. The agent waits for the owner.
- Clicks and typing are real input events (`isTrusted: true`) from the debugger session. Chrome may show its debugging infobar while the debugger is attached.
- Nothing leaves the machine except the local Bao server.

## Running Chrome

This route is not ready and is off by default. **Running Chrome** (`browser: "current"`) uses [remote debugging](agent-browser-engine.md#use-the-owners-running-chrome) and needs no extension. To try this route instead, set `"runningChromeExtension": true` in the Library's `settings.json`; no screen offers it. With that setting on, the **Running Chrome** route (`browser: "current"` in `agent_browser`) drives the owner's Chrome through this extension, in the Chrome profile where it is linked. It needs no macOS permission and no remote-debugging port. The extension needs the `tabGroups` permission for it. After an update adds that permission, rebuild the extension and click Reload on the Bao card at `chrome://extensions`; Chrome lists it as "View and manage your tab groups". Keep the Bao app open: the route reaches the extension through the app. The route needs no site grant; `chrome.debugger` reaches a tab without host permissions.

The app serves a CDP relay on its own port, at `/devtools/browser/<lease>`. A lease is one run. agent-browser, Playwright, and Bao's own calls connect to it as they would to Chrome's debugging port. The extension turns the relay's calls into `chrome.tabs`, `chrome.tabGroups`, and `chrome.debugger` calls, and sends `chrome.debugger` events back. A lease reaches only the tabs it opened and the pages those tabs opened. `desktop/src/extension/cdp-relay.ts` is the relay and `extension/src/agent-tabs.ts` is the extension side.

- New tabs open with `active: false` in the window the owner last focused, in one gray group titled Bao per window, first in the strip after pinned tabs. The group stays collapsed unless the owner is on one of its tabs or a handoff holds it open.
- Each new Bao tab navigates once before any client command, gets `autoDiscardable: false`, and gets focus emulation once a page commits, so it answers page commands, Memory Saver keeps it, and the page paints while folded.
- A handoff opens the group so the owner can see the tab that needs him, and holds it open. It never switches his tab or focuses his window; he clicks the tab when he is ready. When the handoff ends and he is on his own tab, the group folds again.
- The run's end closes its tabs. The group's last tab leaves the group before it closes, so Chrome does not keep a saved group.
- A tab the owner pins or drags out of the group is his: the debugger lets go and the run loses it. Cancel on Chrome's debugging bar ends the run and hands its tabs to the owner. If the app's link drops, the extension hands every Bao tab to the owner.
