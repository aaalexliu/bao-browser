# How Bao drives the owner's running Chrome

[Use the owner's running Chrome](../../../docs/agent-browser-engine.md#use-the-owners-running-chrome) covers the route, and [The Chrome remote-debugging toggle](../../../docs/permissions.md#the-chrome-remote-debugging-toggle) covers the switch, its claim and the Allow sheet. This page holds what the code cannot show.

## The hold process, `chrome-hold.ts`

- The hold takes `owner.lock` when it starts and keeps it until its switch-off has finished. The kernel drops the lock when the process exits, so a crash leaves nothing to reclaim. No client ever takes it.
- A holder that did not get the lock leaves once another holder shows. The lock may belong to a holder that has removed its records and is exiting, which shows nothing. So the new one keeps trying, and takes the lock when that holder lets go.
- A session is a connection the holder has counted and confirmed with one byte. A session uses the shared connection only after that byte. A drain closes a new socket without it, so no session joins a hold that is turning the switch off.
- A starter that leaves before the first session stops the hold, because no session is coming. After that, only sessions end the hold: the starter's exit can be read after the last session closed.
- Every Bao home on this Mac shares `/tmp/bao-chrome-hold-<uid>`. A folder under a private `TMPDIR` would split the owner's Chrome into two holds and two Allow sheets.
- macOS's daily `/usr/libexec/tmp_cleaner` deletes `/tmp` files whose access, change and modify times are all more than 3 days old. A hold can stay up for days, and the Mac can sleep through them and run the missed cleaner at wake. So the holder dates its files in 2100. `/tmp` empties at boot, so files a hold left do not pile up.
- The switch claim is under the account's home, not `$HOME`, so every Bao process of this user reads one claim.
- In Bao.app the hold's Node stays a child of `bao --run-node`, so macOS counts its read of Chrome's folder as Bao's. A checkout has no app executable and starts Node directly.
- `holdMain` gets its Chrome opener as an argument, because `current-chrome.ts` imports this module.
- `BAO_CHROME_HOLD_FIXTURE` counts only with `BAO_TEST_BROWSER` or `BAO_LANE` set, so a normal session cannot use it to skip the Allow sheet.

### A holder from an older Bao

- It takes no lock, so the new holder ends it before it connects. Chrome never has two Bao connections.
- Its command line has none of `--initiator-fd`, `--settle` and `--listen-only`. A current holder has one of them, and one that lost the lock holds no Chrome connection, so Bao leaves it alone.
- When Bao cannot read the process list, it finds no older holder and still opens.
- It kept no claim, but it logged a checkbox press only when it turned the switch on. A press in its own audit log after this Chrome started means Bao turned the switch on. With no such press, the switch is the owner's.
- A later Bao kept the claim in the `/tmp` folder. The holder moves it while it has the lock, because only a holder writes there.

## The switch, `debug-switch.ts` and `remote-debugging.ts`

- Only the hold writes `switch.json`. `owned` means Bao turned the switch on and has not turned it off since.
- Bao writes the claim before it presses the checkbox. A missing endpoint is not a claim: Bao reads the checkbox first.
- The off through the hold's connection counts only when `lsof` answers. An `lsof` failure rejects, so it never clears the claim.
- An empty or unreadable checkbox value is a page still loading, not "off". Bao reads again until the deadline and never presses on it. A caller that gave up early would open the inspect page again later.
- The inspect page draws the checkbox disabled until it has Chrome's real state.
- A read over the hold's connection can get no answer while the new tab swaps from `about:blank` to the inspect page's process, so Bao reads again. The click that turns the switch off closes that connection, so its reply may never come.
- A failure to close the inspect tab does not change the switch result. A later start can close the tab.
- `turnSwitchOff` throws in a test process before it checks the platform, so no test changes Chrome's switch on any machine.

### `bao remote-debugging on|off`

- Chrome drops `chrome://` URLs given on its command line. So the helper opens the inspect page with an Apple Event, sent to a pid and not to a bundle id.
- It closes only the tab it opened, by tab id. Chrome may come forward then, and Bao gives focus back.
- It needs Chrome open already. It uses no command-line flag and writes no Chrome preference file. `DevToolsActivePort` is the only profile file it reads.
- `lock.ts` lets one of these commands run at a time, so two never press the checkbox at once.

## Finding Chrome and its port, `remote-debugging.ts` and `endpoint.ts`

- The owner's Chrome is a browser process on the wanted user-data-dir. A process with `--type=` is a renderer or a helper. A headless Chrome, or one on another `--user-data-dir`, belongs to a test or an agent.
- `path.resolve` does not follow macOS's `/tmp` and `/var` links into `/private`, and Bao cannot take the real path of a folder macOS refuses. `pathKeys` gives both spellings to compare.
- `BAO_CHROME_USER_DATA` does not move `bareChromeRoot`. A test that points Bao at a throwaway Chrome then never counts the owner's Chrome as that one.
- When `DevToolsActivePort` is missing, half written or refused, the Running Chrome route looks for a port that Chrome already listens on. `bao remote-debugging` does not. With no such port, a missing or half-written file means remote debugging is not on yet. A refused read does not mean that, so Bao stops with the refusal and does not open `chrome://inspect`.
- `/json/version` on a port opened from the command line returns 200 and a `/devtools/browser` path with an id. In `chrome://inspect` approval mode it returns an empty 404, and Chrome accepts `/devtools/browser` with no id. The probe is plain HTTP, because a WebSocket would raise the Allow sheet.
- `lsof` exits 1 when nothing matches. Any other failure is not an answer, so `listenPid` and `listenPorts` reject.

## Connecting, `current-chrome.ts`

- `open` without `-W` exits 0 and prints nothing when LaunchServices stalls. So Bao first starts the signed helper with `open -W`. The helper draws no window, and a stall never reaches the owner's Chrome.
- A hermetic test reads only the throwaway listener it named. A scan for a real one would raise the owner's Allow sheet.
- The owner can switch Chrome profiles between Bao's read of the default profile and the new tab. `openTaskTab` then closes the stray tab and lets Chrome open one in the right profile.

## The shared connection, `shared-connection.ts` and `socket.ts`

- In approval mode Chrome opens the Allow sheet at each WebSocket upgrade to `/devtools/browser`: `DevToolsHttpHandler::OnWebSocketRequest` in Chromium's `content/browser/devtools/devtools_http_handler.cc`.
- Each client gets its own browser session, so the targets it finds, the sessions it attaches and their events stay its own. Its commands travel under ids of Bao's connection, and each reply gets the client's id back.
- A client that leaves sends a FIN. Node reports that as `end`, and `close` comes only when this side finishes too. A join that waited for `close` alone would hold the attach open.
- Plain HTTP gets a 404, as Chrome's own endpoint answers in approval mode.
- The frame limit is 256 MB, Chrome's own DevTools send buffer. Another client's reply, such as a full-page screenshot, can come over Bao's connection.
- `ServerFrameDecoder` copies each byte once, however many chunks a frame arrives in.
- Chrome never answers a call still waiting on a session when that session detaches, as it does when a tab closes. `endSession` gives each such call the error Chrome gives a call sent after the detach. That error names no session.
- `sendUntilProgress` waits while the peer sends any frame, a pong included, and ends after 120 seconds of silence. `CDP_PROGRESS_CEILING_MS` stops a capture, an active-page read or a join at 30 seconds even when the peer still answers pings.
- Chrome can print its debugging line before the port accepts. `connectCdp` retries a refused connection for 2 seconds, and never past the caller's own timeout.

## The overlay, `takeover.ts` and `takeover-hold.ts`

- On Running Chrome the hold owns the overlay. A session sends its commands on the socket the hold already counted, and opens no other debugging connection.
- `Input.setIgnoreInputEvents` would also drop agent-browser's own input. So the shield is the only block, and it is down only for the one command the agent is running.
- `quiet` stops the poll and the heartbeat. Only tests set it, so that the page's watchdog can fire.

## Old live sessions, `live-record.ts`

- The app's page imports this file too, so it uses no Node.
