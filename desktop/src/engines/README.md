# How Bao drives agent-browser

[agent-browser pass-through](../../../docs/agent-browser-engine.md) covers the commands, the browser routes, the owner's turn, session end and the saved evidence. This page holds what neither it nor the code shows. "The CLI" is the pinned native agent-browser.

The files here run one command after another. `page/` holds what Bao does to the page and its window itself.

## Commands and runs, `agent-browser-proxy.ts`

- Fields an MCP client sends stay `unknown` until `execute` checks them.
- `visual` means the client shows Bao's tool card, so the step's picture also records the viewport.
- `finishTask` keeps the latest command's `moved`, because its browser lines still name that move.
- A hung command fails with `AbortError`. The picture that follows then fails with `page closed`, which must not replace the first error.

## A step's reply and its record, `agent-browser-proxy.ts`

- A command replies once its result, the wall check, the step's sentence, the run file and the page picture are saved. The reply names a missing picture, so the picture stays before it.
- The console read, the page files before and after the step, and the step file that names them are written after the reply. `pendingRecord` on the session is that work. It never rejects: a failed read is an error on the step.
- `execute` waits for `pendingRecord` before it starts the next command, so the page does not move under the read. A batch's next item is such a call.
- `end` waits for it before it disconnects. Cleanup waits for it before it aborts the session, and again before it adopts the HAR, which rewrites the same step files.
- A stop signal disconnects first and does not wait. On a Bao profile or copy that closes the read's own socket, and the step keeps the cut read as an error. On the owner's Chrome the socket is shared, so a read already sent runs to its own deadline, as it did before.
- A step Bao begins for a route move finishes its record before the move goes on, because the move stops that daemon.
- The MCP readers use only the run file and the pictures, which are whole at the reply. A caller that reads a step's own files waits for `recorded` on the outcome of `execute`. The app reads them from another process, so a marker sits beside the step file until the record is whole ([what Bao records](../recording/README.md)).

## The session seat, `agent-browser-proxy.ts`

- An ended seat keeps why it ended. When the owner's Chrome ended first, a later disconnect, or a start that fails after one, must leave that reason in place. A later `close` then still says that the task tab may be open.
- An aborted owner wait still names its page. It must not renew the idle timer, or the session never expires.
- If Bao cannot read the keep-open setting, it closes the browser, so a session always ends.
- `untoldEndedWait` holds the line about an owner wait Bao ended until one result gives it.
- `afterWall` is set when a Bao profile or copy ended while it waited for the owner. The next Running Chrome open is then its fallback.

## Tabs and connections, `agent-browser-proxy.ts`

- `agentTarget` is the tab the agent last had current. Chrome's selected tab can differ, because Bao answers `Target.activateTarget` itself.
- A failed read of Chrome's target list does not prove that the task tab closed.
- On a Bao profile or copy, Bao opens its own socket for each job and closes it after. On the owner's Chrome all jobs share one socket, so a job only detaches.

## Bao's tabs in the owner's Chrome, `agent-browser-task-tabs.ts`

- `openedInCommand` holds the targets that were in Chrome's list when a command returned and not when it started. Only those can join the task.
- Focus emulation lasts only while the session that set it stays attached.

## The CLI's daemon, `agent-browser-daemon.ts`

- The CLI reads the tab it is bound to from `<session>.target` in its socket folder, when its daemon attaches. Bao's session is `bao`, so `prepareDaemon` writes `bao.target`.
- Bao starts HAR once per daemon. A failed start is not tried again.
- `console` and `errors` are what one `batch --json` returned at the step's end. agent-browser 0.41.0 ignores `errors --clear`.
- The HAR export has its own timeout, so ending the session does not cancel it.
- The first command of a session has no time limit of its own, because it starts the daemon. A session that moves to Running Chrome counts its new daemon as started, so starting HAR there stops after 15 s.

## Reading a tab command, `agent-browser-tabs.ts`

- `acceptedCliFlags`, `tabNewWords`, `parseTabArgs` and `parseTabRef` copy how agent-browser 0.41.2 reads a tab command. Check them when the pin moves. Bao does not forward a tab reference it cannot find.
- The CLI's tab titles can be labels made from the URL. Read the title from Chrome.

## The owner's turn, `agent-browser-proxy.ts`

- The pill is best effort. A missing overlay must not skip the window raise.
- The owner's Chrome shows the finished pill on the task tab before Bao closes that tab. Bao skips the pill for a window that closes, which cannot show it, and for a dead browser, which would hold the end until a CDP timeout.

## Raising a window, `page/front-window.ts`

- Chrome refuses to zoom a window it still counts as minimized or full screen, so `windowOnTop` restores the window first.
- If Bao cannot read the front app's pid, it still raises the window.

## The owner's banner, `page/owner-banner.ts`

- Chrome runs a script for the next document only after `Page.enable`. The banner needs that, and Bao ignores the events it brings.
- When a page rejects the banner or closes, the notice in the Library is still there.

## A batch, `agent-browser-batch.ts`

- Bao runs a batch's commands one by one and records each as its own step. It checks all of them before it runs the first.
- `batch`, `wait_for_owner` and `close` cannot be in one: the last two hand over or end the session.
- Without `--bail`, only reads still run after a failure, so the agent sees the page the failure left.
- `eval` counts as a read. Agents read the page with it, and Bao cannot tell an `eval` that reads from one that clicks.
- `wait` does not count as a read. It gives the step before it time to land, and the steps after a failure do not run.

## A command's result, `command-result.ts`

- The agent reads an owner reply as JSON in `stdout`. Bao branches on `control`, which saved results keep.
- A handed-back result has exit code 0 but its command did not run. Check `handedBack` before you treat a result as done.

## Step sentences, `agent-browser-describe.ts`

- In a `SummaryPart`, `cite` is text copied from the page and `value` is text the agent sent. A card cuts a long `value`. The text sentence keeps it whole.
- A sentence's `text` is for the model and for text-only clients. A card leaves out words meant for the model. Saved steps keep those words in `parts`, so the card drops them each time it reads a step.
- Bao adds its own line after a scroll and leaves the CLI's output as printed. The sentence and that line give the distance Bao measured, never the amount asked.

## The run record, `agent-browser-record.ts`

- The headings and dialogs seen on a page stay in memory, so captions never depend on saved snapshot text.
- A failed write logs only an error code or class. A message, such as a JSON parse error's, can quote the page.
- When the task tab closed, the step keeps no picture error, which would hide the cause.
- While the agent's own `open` is pending, a route move begins no step: that `open` records the page the move opens.
- The MCP server counts a step's output tokens after the step is recorded, so `noteStepOutput` finds the run from the step.

## Opening a page, `agent-browser-open.ts`

- `navigationUrl` copies the CLI's `normalize_navigation_url`, and `CLI_READ_LIMIT_MS` is the CLI's own limit for a request with no timeout.
- `request` returns undefined only when the socket refused the connection. Nothing was sent, so the caller can run the CLI.
- An aborted request rejects with the same error as an aborted child process, so callers treat both alike.

## Files, `page/transfer.ts`

- `NOT_FILE_INPUT` matches agent-browser 0.41.2's error for an upload to anything but an `<input type=file>`.
- The click did not open the background tab, so that tab has no opener and `pdfPage` does not find it. `saveBackground` watches it instead.
- A file crosses CDP as base64 in pieces of 8 MiB.
- Bao reads a file's size and SHA-256 after the step. A file it cannot read stays in the record with the reason.

## Keeping Bao's Chrome behind, `page/copy-front.ts`

- `bao-front` sits beside `bao-mcp` in the app. A checkout can name one with `BAO_FRONT_TOOL`.
- A copy's browser pid is never a helper process, nor a Chrome with another `--user-data-dir`.

## Reading the page for a step, `page/reads.ts`

- A plain picture is a PNG of the page as Chrome draws it. A visual one is a JPEG of the viewport, with its size in CSS pixels, for a card.
- A card shows the viewport about 480 CSS pixels wide, so 2 device pixels per CSS pixel is enough for sharp text on a 2x screen. A picture over the card reader's limit drops to CSS-pixel size, then to a lower quality.
- A window behind other apps can match no `:focus`. `readElement` then uses the page's focused element.
- An element with a generic role and no name comes back as undefined, because there is nothing to name.
- An aborted read of an element's box is the command's own result. Any other failed read of the element leaves the command alone.

## Scroll distance, `page/scroll-measure.ts`

- With no arguments the CLI scrolls the page down 300 px. `scrollArgs` uses the same defaults.
- A distance is in CSS pixels. Positive is right and down.
- Smooth scrolling can start a frame or two late. A scroll that has not moved after 400 ms did not happen.
- Bao holds the element itself, not its place in the page, so a list that grows or reorders as it scrolls still compares.

## Snapshots, `snapshot-view.ts`

- A result of 8,000 characters or more ends with a line that names a narrower call.
- In a diff, an added line sits under lines that are still there or also new. A removed line sits under lines that were there before.
