# How Bao drives agent-browser

[agent-browser pass-through](../../../docs/agent-browser-engine.md) covers the commands, the browser routes, the owner's turn, session end and the saved evidence. This page holds what neither it nor the code shows. "The CLI" is the pinned native agent-browser.

## Commands and runs, `agent-browser-proxy.ts`

- Fields an MCP client sends stay `unknown` until `execute` checks them.
- `visual` means the client shows Bao's tool card, so the step's picture also records the viewport.
- `acceptedCliFlags`, `tabNewWords`, `parseTabArgs` and `parseTabRef` copy how agent-browser 0.41.2 reads a tab command. Check them when the pin moves. Bao does not forward a tab reference it cannot find.
- The CLI's tab titles can be labels made from the URL. Read the title from Chrome.
- `finishTask` keeps the latest command's `moved`, because its browser lines still name that move.
- Bao starts HAR once per daemon. `harArmed` is the state folder of the daemon that records, or `failed:` and that folder, so a failed start is not tried again.
- The HAR export has its own timeout, so ending the session does not cancel it.
- A hung command fails with `AbortError`. The picture that follows then fails with `page closed`, which must not replace the first error.
- An aborted read of an element's box is the command's own result. Any other failed read of the element leaves the command alone.

## The session seat, `agent-browser-proxy.ts`

- An ended seat keeps why it ended. When the owner's Chrome ended first, a later disconnect, or a start that fails after one, must leave that reason in place. A later `close` then still says that the task tab may be open.
- An aborted owner wait still names its page. It must not renew the idle timer, or the session never expires.
- If Bao cannot read the keep-open setting, it closes the browser, so a session always ends.
- `untoldEndedWait` holds the line about an owner wait Bao ended until one result gives it.
- `afterWall` is set when a Bao profile or copy ended while it waited for the owner. The next Running Chrome open is then its fallback.

## Tabs and connections, `agent-browser-proxy.ts`

- The CLI reads the tab it is bound to from `<session>.target` in its socket folder, when its daemon attaches. Bao's session is `bao`, so `wire` writes `bao.target`.
- `agentTarget` is the tab the agent last had current. Chrome's selected tab can differ, because Bao answers `Target.activateTarget` itself.
- `openedInCommand` holds the targets that were in Chrome's list when a command returned and not when it started. Only those can join the task.
- A failed read of Chrome's target list does not prove that the task tab closed.
- Focus emulation lasts only while the session that set it stays attached.
- On a Bao profile or copy, Bao opens its own socket for each job and closes it after. On the owner's Chrome all jobs share one socket, so a job only detaches.

## The owner's turn, `agent-browser-proxy.ts`

- Chrome refuses to zoom a window it still counts as minimized or full screen, so `windowOnTop` restores the window first.
- If Bao cannot read the front app's pid, it still raises the window.
- The pill is best effort. A missing overlay must not skip the window raise.
- Chrome runs a script for the next document only after `Page.enable`. The banner needs that, and Bao ignores the events it brings.
- When a page rejects the banner or closes, the notice in the Library is still there.
- The owner's Chrome shows the finished pill on the task tab before Bao closes that tab. Bao skips the pill for a window that closes, which cannot show it, and for a dead browser, which would hold the end until a CDP timeout.

## A batch, `agent-browser-batch.ts`

- Bao runs a batch's commands one by one and records each as its own step. It checks all of them before it runs the first.
- `batch`, `wait_for_owner` and `close` cannot be in one: the last two hand over or end the session.
- Without `--bail`, only reads still run after a failure, so the agent sees the page the failure left.
- `eval` counts as a read. Agents read the page with it, and Bao cannot tell an `eval` that reads from one that clicks.
- `wait` does not count as a read. It gives the step before it time to land, and the steps after a failure do not run.

## Step sentences, `agent-browser-describe.ts`

- In a `SummaryPart`, `cite` is text copied from the page and `value` is text the agent sent. A card cuts a long `value`. The text sentence keeps it whole.
- A sentence's `text` is for the model and for text-only clients. A card leaves out words meant for the model. Saved steps keep those words in `parts`, so the card drops them each time it reads a step.
- The agent reads an owner reply as JSON in `stdout`. Bao branches on `control`, which saved results keep.
- A handed-back result has exit code 0 but its command did not run. Check `handedBack` before you treat a result as done.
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

## Files, `agent-browser-transfer.ts`

- `NOT_FILE_INPUT` matches agent-browser 0.41.2's error for an upload to anything but an `<input type=file>`.
- The click did not open the background tab, so that tab has no opener and `pdfPage` does not find it. `saveBackground` watches it instead.
- A file crosses CDP as base64 in pieces of 8 MiB.
- Bao reads a file's size and SHA-256 after the step. A file it cannot read stays in the record with the reason.

## Keeping Bao's Chrome behind, `background-cdp.ts` and `copy-front.ts`

- The CLI brings a tab to the front on every switch and opens new tabs in front. On macOS either one lifts Chrome over the owner's apps and can take his keyboard.
- The daemon starts on the first page in `Target.getTargets` whose renderer answers, and sends it `Page.enable` before it reads its bound tab. Chrome can list a restored tab first. One whose renderer hung between those two commands held the start for 30 s, so Bao lists the agent's tab first.
- Chrome never answers a call on a tab that closes first. Bao answers it with an error when the tab detaches.
- Chrome writes `id` first in a reply and `method` first in an event, so the start of a frame tells them apart.
- Bao's own commands use ids from 1,000,000,000 up, far above any the CLI reaches, so Bao can drop their replies. Those replies are short: a frame of 512 bytes or more is never one.
- `bao-front` sits beside `bao-mcp` in the app. A checkout can name one with `BAO_FRONT_TOOL`.
- A copy's browser pid is never a helper process, nor a Chrome with another `--user-data-dir`.

## Scroll distance, `scroll-measure.ts`

- With no arguments the CLI scrolls the page down 300 px. `scrollArgs` uses the same defaults.
- A distance is in CSS pixels. Positive is right and down.
- Smooth scrolling can start a frame or two late. A scroll that has not moved after 400 ms did not happen.
- Bao holds the element itself, not its place in the page, so a list that grows or reorders as it scrolls still compares.

## Snapshots, `snapshot-view.ts`

- A result of 8,000 characters or more ends with a line that names a narrower call.
- In a diff, an added line sits under lines that are still there or also new. A removed line sits under lines that were there before.
