# Test helpers

- `wait.ts` is how a test waits. `BAO_TEST_TIME_SCALE` stretches every limit, and each failure names what the test waited for. It has no bare sleep on purpose: name the thing the test waits for. The limits run on the real clock, also in a test that mocks its timers.
  - `until` looks again until a read gives a value, and returns it.
  - `holds` checks that something stays true for a short while, for a test that nothing happens.
  - `inTime` puts a limit on a promise that may never settle.
- A fixture time is a fixed date, with the test's clock set beside it: a `now` argument, `t.mock.timers`, or Playwright's `page.clock`.
  - Chrome checks a cookie against the real clock, so a cookie it loads expires in 2100.
  - `page.clock.pauseAt` stops the app's 1 s state poll, so a click on Retry is the only thing that can reload the page.
- `cleanup(t).defer(...)` runs a test's cleanups last-registered first. Use it when one helper makes a temp home and a later one starts a browser there. Node runs `t.after` hooks first-registered first, so with those the home goes while Chrome still writes to it: on Linux the delete can fail with `ENOTEMPTY` on `.local/share/pki/nssdb`, and `browser.close()` then never runs ([ALE-1915](https://linear.app/aaalexliu/issue/ALE-1915)). Once `browser.close()` returns, Chrome has exited and writes nothing more, so the delete needs no retry.
- `trapPort` holds a loopback port for a fake Chrome endpoint, so no real Chrome can own it. A connection to it means a mock fell through to a real socket, and fails the test process.
- `owner-chrome.ts` is the owner's running Chrome on the extension route: Chrome for Testing on a throwaway profile, with the unpacked extension linked to a throwaway app. Its checks attach only to the extension's worker, and to a page for one read, so the owner's tab has real visibility and focus events.
  - Headless Chrome with a debugging port can hold the extension's worker paused until a debugger lets it go.
  - On a busy Mac, the folded task tab's first picture can pass Bao's 3 s budget ([ALE-666](https://linear.app/aaalexliu/issue/ALE-666)). These checks are about Bao, so this Chrome keeps every renderer at normal priority.
- `firstPage` waits for the first tab, because Chrome's debugging endpoint can answer before that tab opens.
- `fakeTaskTab` opens Bao's task tab the way the real route does when the chosen profile is Chrome's default.
- `listTargets` in `fake-agent-browser.ts` lists targets over the `--cdp` WebSocket, as the native agent does.
- `replyOf` rejects with the command's own error when the command failed.
- `running-chrome-move.ts` is what the four `agent-browser-running-chrome-move*.test.ts` files share. `harness` starts a headless Chrome as the owner's, a loopback site whose pages show a sign-in wall to a browser without the owner's cookie, and a fake native agent, then mocks the attach to Running Chrome so a test can refuse, hold or allow it.
