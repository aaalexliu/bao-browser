# Launching Chrome, the profile and the Library home

What the files at the top of `desktop/src` cannot show in code. Each folder below has its own README.

## Which browser starts, `launch.ts`

- Bao runs every task in the person's Google Chrome. It never uses port 9222 or the daily profile.
- Bao starts the real binary, never one found on `PATH`: a wrapper there can add `--no-sandbox`, port 9222 or automation switches.
- `BAO_TEST_BROWSER` makes every launch start that browser with a mock keychain, with camera and microphone denied inside Chrome. Both test lanes set it; product launches never do. A path to an installed Google Chrome is refused, even through a link.
- Only tests, and launches that ask for a mock keychain, may carry keychain switches. A caller's own arguments never do.
- Linux CI cannot start the sandbox. `BAO_CHROME_NO_SANDBOX=1` turns it off on Linux only.
- A Mac launch has a window unless asked otherwise. Linux stays headless until `BAO_HEADED=1`. Outside the live lane, a launch with `BAO_HEADED=0` or a pinned test browser stays headless even when the caller asked for a window. With a pinned test browser, `BAO_HEADED=1` still gives one.

## Starting it

- Playwright's `launchPersistentContext` adds `--no-sandbox`, a debugging pipe and many `--disable-*` switches, and the page then sees `navigator.webdriver` as true. A normal process with only a debugging port keeps it false, so Bao starts Chrome itself and attaches.
- Port zero also makes a headed Chrome set `navigator.webdriver`, so Bao picks a port first. Chromium tries 127.0.0.1, then ::1: when another process holds the IPv4 port, Chrome still prints a listening line, on ::1, and stays up. Bao trusts the endpoint in this launch's stderr, not whoever answers on the port.
- A direct launch that exits, or misses 127.0.0.1, starts again on a new port. A launch through `open` does not, because a retry there can leave a second window.
- `open` gives Chrome the login session, its Dock tile and `-g`, which keeps it in the background; `-W` follows the new instance. When LaunchServices fails, `open -W` prints `Unable to block on application` and still exits 0.
- A window Chrome opens for itself at launch comes to the front even under `-g`. Restored windows do not. For one blank window, Bao starts Chrome with none and opens it in the background.
- macOS runs a renderer with no visible tab at background priority. On a busy Mac that starved the agent's tab: single calls took from 1 s to 20 s ([ALE-664](https://linear.app/aaalexliu/issue/ALE-664)). The agent's Chromes turn that off.
- macOS accessibility sees a page only when the renderer publishes it.

## Keeping cookies

- Chrome keeps cookies with no expiry only when it restores the last session. It ignores an edited `session.restore_on_startup`, because Secure Preferences signs it, so Bao passes `--restore-last-session`.
- Chrome ignores that switch for a profile with no Preferences file, so Bao writes an empty one. A copied profile brings its own.
- With the saved tabs deleted first, the switch brings back cookies and session storage, and no pages.
- A Bao profile holds no Google sign-in, no Times cookie and no cookie of a site in `boundSites`. A copied Google session signs the owner out, and the Times counts another device. Chrome does not start when Bao cannot remove them.

## Attaching

- Chrome loads restored background tabs after the visible one. Playwright 1.64 and later sends `Inspector.enable` while it connects, Chrome answers `Inspector.targetCrashed` for a tab with no renderer yet, and Playwright drops that page for good. Bao waits until each restored tab answers a command.
- `connectOverCDP` waits for every restored tab, so those tabs keep normal priority.
- `noDefaults` skips Playwright's focus, viewport and media emulation.

## Closing

- Chrome can drop the connection before it answers `Browser.close`, and Playwright then never settles that call.
- The browser can be gone while its helpers still save, so each wait lasts until every process of the profile has exited.
- Chrome can start a helper after shutdown last listed its processes. An orphan helper, whose parent is launchd, counts as this browser's. A helper with a live browser as its parent does not.
- On a busy Mac, Chrome's shutdown took over 4 s. Reclaiming a profile runs before a launch, outside the tool server's shutdown budget, so it waits longer.
- SIGTERM waits in the queue of a stopped process. A stopped launch gets SIGKILL.
- When the process list cannot be read, shutdown uses the pids it already knows. `pgrep` finds the matching pids and `ps` reads only those, so a long process list never fills a pipe buffer.

## The daily profile, `profile.ts`

Launch refuses any folder inside a daily Chrome profile. The home from the password file counts too, because `$HOME` can be a temp folder.

## Reading Chrome's folder, `chrome-access.ts` and `chrome-switch.ts`

- macOS 27 and later lets a process read Google Chrome's folder only when the app responsible for it has Files & Folders > Google Chrome on. Without it, `stat` works, every open or listing fails with EPERM, and macOS shows no prompt.
- `desktop/packaging/macos/bao-run-node.h` picks that app and names it in `BAO_RESPONSIBLE_EXE`.
- Bao opens Files & Folders once, and only in a certificate-signed build. The denial stays the answer when that fails.
- Processes that share a hold must agree on the folder's path. It is the real path, or the resolved one when macOS refuses the read.
- `chrome-switch.ts` imports nothing from Node, because the app window bundles it.
- With `BAO_TEST_BROWSER` set, nothing opens System Settings.

## The Library home, `home.ts`

- A `split` notice names a second library that holds data. A `fallback` notice names the empty folder Bao skipped.
- `library-home.cjs` sits next to `home.js` in the app. In a checkout, `desktop/dist/desktop/src` reads it from `desktop/src`.
- `lastUpdated` is null when the files went away while Bao looked.
