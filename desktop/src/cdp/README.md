# Talking to Chrome over its debugging protocol

This folder finds a debugging port and speaks to it. It uses nothing else in `desktop/src`, so every module that drives a Chrome can use it.

## The connection, `socket.ts`

- The frame limit is 256 MB, Chrome's own DevTools send buffer. Another client's reply, such as a full-page screenshot, can come over Bao's connection.
- `ServerFrameDecoder` copies each byte once, however many chunks a frame arrives in.
- Chrome never answers a call still waiting on a session when that session detaches, as it does when a tab closes. `endSession` gives each such call the error Chrome gives a call sent after the detach. That error names no session.
- `sendUntilProgress` waits while the peer sends any frame, a pong included, and ends after 120 seconds of silence. `CDP_PROGRESS_CEILING_MS` stops a capture, an active-page read or a join at 30 seconds even when the peer still answers pings.
- Chrome can print its debugging line before the port accepts. `connectCdp` retries a refused connection for 2 seconds, and never past the caller's own timeout.

## Keeping Bao's Chrome behind, `background-cdp.ts`

- The CLI brings a tab to the front on every switch and opens new tabs in front. On macOS either one lifts Chrome over the owner's apps and can take his keyboard.
- The daemon starts on the first page in `Target.getTargets` whose renderer answers, and sends it `Page.enable` before it reads its bound tab. Chrome can list a restored tab first. One whose renderer hung between those two commands held the start for 30 s, so Bao lists the agent's tab first.
- Chrome never answers a call on a tab that closes first. Bao answers it with an error when the tab detaches.
- Chrome writes `id` first in a reply and `method` first in an event, so the start of a frame tells them apart.
- Bao's own commands use ids from 1,000,000,000 up, far above any the CLI reaches, so Bao can drop their replies. Those replies are short: a frame of 512 bytes or more is never one.
