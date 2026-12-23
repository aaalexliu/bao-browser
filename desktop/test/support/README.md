# Test helpers

- `trapPort` holds a loopback port for a fake Chrome endpoint, so no real Chrome can own it. A connection to it means a mock fell through to a real socket, and fails the test process.
- `owner-chrome.ts` is the owner's running Chrome on the extension route: Chrome for Testing on a throwaway profile, with the unpacked extension linked to a throwaway app. Its checks attach only to the extension's worker, and to a page for one read, so the owner's tab has real visibility and focus events.
  - Headless Chrome with a debugging port can hold the extension's worker paused until a debugger lets it go.
  - On a busy Mac, the folded task tab's first picture can pass Bao's 3 s budget ([ALE-666](https://linear.app/aaalexliu/issue/ALE-666)). These checks are about Bao, so this Chrome keeps every renderer at normal priority.
- `firstPage` waits for the first tab, because Chrome's debugging endpoint can answer before that tab opens.
- `fakeTaskTab` opens Bao's task tab the way the real route does when the chosen profile is Chrome's default.
- `listTargets` in `fake-agent-browser.ts` lists targets over the `--cdp` WebSocket, as the native agent does.
- `replyOf` rejects with the command's own error when the command failed.
