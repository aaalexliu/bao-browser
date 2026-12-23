# Traps the unit tests know about

How to run them is in [Desktop tests](../README.md). This page says why some of them look the way they do.

## Chrome

- A test Chrome quits when its last page closes, so a test that stands in for the owner keeps a page of his open.
- `Target.closeTarget` answers before Chrome destroys the tab, and `Page.navigate` can answer before the new page replaces the old one.
- When a tab closes, Chrome sends `Target.detachedFromTarget` and never answers a call still waiting on that tab. The native daemon then waited out its 30 s limit, with every later call behind it.
- A command on a detached session gets an error that names no session.
- The native daemon starts on the first page whose renderer answers. Chrome can list a restored tab first, and one that hung right after that answer held the start for 30 s.
- A probe makes Chrome load a restored tab it had put off. A request the server saw does not mean the renderer is stuck.
- `Target.activateTarget` hides the tab the window already showed. Focus emulation can make a hidden tab report itself visible, and on Linux it also runs its timers, so neither proves which tab is selected.
- Linux Chromium often never answers `Page.captureScreenshot` for a hidden tab, so there a step records the missing picture.
- The owner's Chrome took up to 6.5 s to picture a hidden tab on a busy Mac ([ALE-673](https://linear.app/aaalexliu/issue/ALE-673)).
- Turning debugging off closes the connection that made the click. Chrome frees a hidden target with its connection, and Chrome 158 crashes then, so the settings page opens in a background tab that closes itself. Chrome 158 also draws the checkbox disabled first.
- In approval mode Chrome's shared endpoint has no `/json` routes and no page sockets.
- Chrome hands a second launch's command line to the running browser only when that browser has a window. That test needs a headed Mac Chrome.
- Headless Chrome does not join a second profile's window to the same process. A second browser context stands in for another profile.
- Chrome refuses a hidden `chrome://version` tab while it has no tab or worker to debug.
- The owner's Chrome also lists its own surfaces, such as the Gemini panel and side panels. A real tab on the panel's address is still a tab.
- agent-browser lists page and webview targets and skips `chrome://`, `chrome-extension://` and `devtools://`. Without `--pin-tab`, each new target becomes the current one.
- In Chromium 159's `LocalStorage` SQLite file, a first-party key is the origin and a slash, and compression type 1 is zstd.
- Headless shell has no media support, so the camera and microphone tests use full Chromium.
- Linux Chromium puts its singleton socket under `TMPDIR` and aborts on a deep path. Mac Chrome ignores `TMPDIR`.

## Closing and shared Chrome

- A close that Chrome accepted does not mean the profile is saved: shutdown took over 4 s on a busy Mac. Reclaim gives an accepted close 15 s before it signals anything.
- Two launches once picked the same debugging port before either Chrome had bound it. One attached to the other's Chrome, and closing either closed both.
- A profile used to reopen its last tab, and that navigation raced the next launch's first one. The second launch must start blank.
- Chrome asks the owner to allow each new browser-level debugging connection. A counting endpoint stands in for that prompt: each browser-level upgrade is one ask.
- The last holder removes its records but keeps the owner lock until its process exits.
- macOS's daily `/usr/libexec/tmp_cleaner` deletes files in `/tmp` whose atime, mtime and ctime are all over 3 days old, then folders as old.
- A press stamped before Chrome's launch can fall in an earlier second than Chrome's start.

## macOS

- macOS asks the app responsible for a process, not the process. Under a parent whose responsible process has exited, as in a tmux pane, each process answers for itself. Claude Desktop starts `bao-mcp` through a helper that makes it answer for itself.
- `/tmp` and `/var` are links to `/private/tmp` and `/private/var`, and `path.resolve` does not follow them. A child's working folder is the real path.
- macOS can report EPERM while an exited group leader waits to be reaped.
- macOS runs a quarantined app, or one opened from a disk image, from a read-only AppTranslocation folder that cannot be listed.
- Node's timers do not count the time a Mac sleeps, so a long timer can fire hours late after a wake, or not at all.
- Bao's permission window keeps its lock file under `TMPDIR`, so a test that moves `TMPDIR` stays clear of a real Bao window.
- A Settings window on macOS 27.2 in a 1440 by 900 screen is 740 by 624 at x 350, and its sidebar ends at x 582 ([ALE-552](https://linear.app/aaalexliu/issue/ALE-552)).
- A grant check puts Bao in the Settings list, so it comes before the pane opens. macOS's own prompt would open beside the pane, and the pane would cover it.
- In an `.icns` file, `ic10` is the 1024 px picture and `ic07` the 128 px one Finder lists use.
- On GitHub's slow Mac, `ps` can read a renderer that is starting at a low priority once, up to 0.2 s. One that Chrome puts in the background drops to 4 and stays there, so only a low priority that lasts fails `agent-chrome-priority.test.ts`.
- In `open`, `-n` starts a new instance, `-g` keeps it in the background and `-b` names the app by bundle id.
- The installer refuses an Intel Mac, and CI's Mac is one, so the installer tests load `force-apple-silicon.cjs`. The app they install is shell scripts, which run on either.

## Chat hosts

- Claude Code, which Claude Desktop runs, cuts the server instructions and each tool description at 4,096 characters. It sends `inputSchema` whole. Claude Code and Codex give the model `structuredContent` when a result has it, and the text otherwise.
- Claude Desktop fills each JSON-schema default into every call. A default on a field that only `open` takes made every later command fail.
- Claude Desktop sends a card only `content` and `isError`, so the card reads itself through `open_browser_card`. It draws no card for an error result, so a failed step is a card that says it failed.
- After an update stops the server, Claude Desktop answers a card's call with "Not connected".
- Hosts read the tools again on `list_changed` only from a server that says it sends it, and Claude Desktop's chat does not even then. Bao closes that connection, so the host opens it again.

## Waits for the owner

- The overlay's shadow root is closed. Only `DOM` commands with `pierce` reach its buttons.
- A sign-in page Bao knows stays `waiting`. A page that is no wall returns `recording` at the deadline, which also folds the tab group.
- A 1 ms wait can end before the first poll reaches the banner, so a test gives that poll room to run.
- A Mac that slept past the limit never ran the timer, so the next open checks the limit itself.

## Fixtures

- Listed output, such as the snapshots in `agent-browser-describe.test.ts`, keeps the shape of a real one. `process-list.test.ts` uses the failing Mac's size: 285 Chrome renderers and 1,074,450 bytes, over Node's 1 MiB pipe buffer.
- `agent-browser-element-wait.test.ts` and `agent-browser-native-commands.test.ts` copy a claim form from [ALE-1070](https://linear.app/aaalexliu/issue/ALE-1070) and [ALE-1073](https://linear.app/aaalexliu/issue/ALE-1073): controls that appear 1.5 s after load, an amount field that builds its value from keydown events, and radios hidden inside their labels.
- `agent-browser-scroll.test.ts` lays a preview panel exactly under the list. It moves twice as far, so only the element the scroll names may count.
- In `agent-browser-startup.test.ts` the daemon takes 6 s to start. The first native call, HAR start, has no limit until the daemon is up. A shorter limit there, like the old 5 s tab read, fails the test; the case with 20 real tabs can still pass when the daemon is quick.
- Values that look like secrets are made up, and an assertion must not print them.
- A second `t.mock.method` on the same function restores underneath the first and stays after the test. Replace the mock in place.
