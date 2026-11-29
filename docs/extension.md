# Chrome extension driver

A workflow can run in the Chrome already on this machine. The page sees that profile's cookies and fingerprint. Playwright stays the default driver.

The extension is not in the Chrome Web Store. Load the unpacked build.

## Install on a Mac

1. `npm ci` (also installs `web/`, which the desktop build imports)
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
7. Open the site, click the Bao icon, choose Allow this site, then Record. Stop saves the workflow.
8. On the run form, Driver chooses Extension or Playwright. See [Select the driver](#select-the-driver) for defaults and historical workflows.

## Reload and the native host

After `./install-extension.sh`, click Reload on the Bao card at `chrome://extensions`. A page that already ran the content script needs its own reload.

`npm run bao` is `bao serve`. Each start rewrites the native-host manifest and `bao-native-host.sh`. The bridge socket is `/tmp/bao-<first 16 hex digits of SHA-256 of the resolved serve home>/bridge.sock`. That path does not follow `TMPDIR`. The wrapper and the token stay in `extension-host` in the serve home: `$BAO_HOME/extension-host` when `BAO_HOME` is set, otherwise `~/Library/Application Support/bao/extension-host` on macOS and `~/.local/share/bao/extension-host` elsewhere. Bao can keep an older library instead, as [Agent quickstart](agent-quickstart.md#desktop-service) says. `bao serve` prints the home it chose. Workflows live in the same home, beside `extension-host`. `bao mcp` reads those workflows when `BAO_HOME` is the serve home. The token file stays when it is already there. The open port drops because the socket is replaced.

Chrome reads `com.bao.desktop.json` when the browser starts. On macOS that file is `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.bao.desktop.json`. On Linux it is `~/.config/google-chrome/NativeMessagingHosts/com.bao.desktop.json`. `allowed_origins` is `chrome-extension://jcjcpblcjaakcmbgljdjkfgmmdfdbnfj/`. The same manifest is written for Chromium.

The wrapper path inside that file is `extension-host/bao-native-host.sh` in the serve home. While that path is unchanged, the next `connectNative` runs the new wrapper. A different home changes the path. Quit Chrome and open it again so Chrome picks up the new path.

The extension connects on install, on Chrome startup, and on the `bao-link` alarm about once a minute. Reload the extension to connect again immediately. Click the Bao icon. The popup says `linked to Bao` when the native port is open, and `Bao isn't running` when it is closed. A replay that needed the extension and found no port returns `extension is not connected`.

Branded Chrome ignores `--load-extension` (the command-line switch was removed). Load unpacked is how a person installs this build. The throwaway proof uses Chrome for Testing, which still accepts `--load-extension`.

## What it can touch

Nothing happens until Record or a run starts.

Record asks for that tab's origin and injects the same recorder the Playwright driver uses. Replay opens a page with two choices. Allow all sites is the default: it asks Chrome for `http://*/*` and `https://*/*`, and later runs do not ask again. Only this site asks for the workflow's origin. Either way, replay opens a new window and drives that tab. It does not type into the tab the person is already using. Requested secret fills can follow the workflow across origins. Chrome's host grants and Bao's target checks still apply.

Step pictures come from Chrome's `Page.captureScreenshot` through the debugger, which avoids `captureVisibleTab`'s two-pictures-per-second limit. Picture retention follows the [saved-evidence rules](permissions.md#secret-text-in-saved-files). Run-picture formats and storage are in [Bao desktop v1](v1.md#install-and-run).

The toolbar badge says REC or RUN while a session is active. A strip inside the page appears only for "needs you" (a confirm, a login, or a bot wall).

Steps, locators, the confirm gate, and the page classifier are the ones the Playwright driver already uses. Place Order, Buy, Pay, Submit order, and Reserve stay confirm steps. A bot wall pauses. Password values stay in the local Library for replay. A click, a key, and a file input attach `chrome.debugger` for that action. The click is `Input.dispatchMouseEvent`, typing is `Input.insertText` or `Input.dispatchKeyEvent`, and a file input is `DOM.setFileInputFiles`. The debugger detaches when the action finishes. A native `<select>` is set from the page and held on that option, so a control that resets when its data arrives stays where the workflow put it. The browser's select popup does not open. A click waits for an in-flight XHR on that tab to finish before it lands.

## What it does not touch

- No `<all_urls>` at install, and no install-time host permission. `optional_host_permissions` stays `http://*/*` and `https://*/*`. Allow all sites requests those from a click. Only this site requests one origin. Settings → Technical details → Chrome sites shows all sites, per site, or none, and Revoke calls `chrome.permissions.remove`.
- Allow all sites lets Bao read and act on any site in this Chrome profile, only while a run or a recording is active. Content scripts are registered for the page the run is on. An all-sites grant does not inject them on every site. Network listeners attach after the grant and still drop events for tabs the run does not own.
- Tabs the person did not pick are not read. Network and cookie listeners drop events for any other tab.
- `navigator` is not patched. The extension does not invent a user agent, client hints, or a TLS fingerprint.
- Captchas and challenge widgets are not solved and not clicked. The run pauses as needs you.
- Clicks and typing are real input events (`isTrusted: true`) from the debugger session above. The extension does not spoof `isTrusted` from the page. The toolbar badge stays visible. Chrome may show its debugging infobar while the debugger is attached.
- Nothing leaves the machine except the local Bao server.

## Running Chrome

This route is not ready and is off by default. **Running Chrome** (`browser: "current"`) uses [remote debugging](agent-browser-engine.md#use-the-owners-running-chrome) and needs no extension. To try this route instead, set `"runningChromeExtension": true` in the Library's `settings.json`; no screen offers it. With that setting on, the **Running Chrome** route (`browser: "current"` in `agent_browser` and `run_workflow`, and the app's Run picker) drives the owner's Chrome through this extension, in the Chrome profile where it is linked. It needs no macOS permission and no remote-debugging port. The extension needs the `tabGroups` permission for it. After an update adds that permission, rebuild the extension and click Reload on the Bao card at `chrome://extensions`; Chrome lists it as "View and manage your tab groups". Keep the Bao app open: the route reaches the extension through the app. The route needs no site grant; `chrome.debugger` reaches a tab without host permissions.

The app serves a CDP relay on its own port, at `/devtools/browser/<lease>`. A lease is one run. agent-browser, Playwright, and Bao's own calls connect to it as they would to Chrome's debugging port. The extension turns the relay's calls into `chrome.tabs`, `chrome.tabGroups`, and `chrome.debugger` calls, and sends `chrome.debugger` events back. A lease reaches only the tabs it opened and the pages those tabs opened. `desktop/src/extension/cdp-relay.ts` is the relay and `extension/src/agent-tabs.ts` is the extension side.

- New tabs open with `active: false` in the window the owner last focused, in one gray group titled Bao per window, first in the strip after pinned tabs. The group stays collapsed unless the owner is on one of its tabs or a handoff holds it open.
- Each new Bao tab navigates once before any client command, gets `autoDiscardable: false`, and gets focus emulation once a page commits, so it answers page commands, Memory Saver keeps it, and the page paints while folded.
- A handoff opens the group so the owner can see the tab that needs him, and holds it open. It never switches his tab or focuses his window; he clicks the tab when he is ready. When the handoff ends and he is on his own tab, the group folds again.
- The run's end closes its tabs. The group's last tab leaves the group before it closes, so Chrome does not keep a saved group.
- A tab the owner pins or drags out of the group is his: the debugger lets go and the run loses it. Cancel on Chrome's debugging bar ends the run and hands its tabs to the owner. If the app's link drops, the extension hands every Bao tab to the owner.

## Select the driver

`driver` on a workflow is `playwright` or `extension`. Any other string, including `cdp-live`, fails validation in `validateWorkflow` (`desktop/src/v1/schema.ts`). See [Workflow schema](workflow-schema.md). With the current engine selected, omitting `driver` uses Playwright. The [agent-browser trial](agent-browser-engine.md#pick-an-engine-and-profile) has separate workflow limits; it is a Settings choice, not a workflow `driver` value.

For owned capture and replay without a browser choice, `playwright` launches installed Google Chrome; only the test lane's `BAO_TEST_BROWSER` replaces it. That choice is `resolveNormalChrome` in `desktop/src/launch.ts`. Without Google Chrome, a replay stops before it opens anything and says to install Chrome. Workflow replay also supports the [browser choices](agent-browser-engine.md#workflow-reuse), including attaching to running Chrome instead of launching a browser. `extension` uses this native-messaging extension. See [cdp-live.md](cdp-live.md) for the supported pass-through and historical records.
