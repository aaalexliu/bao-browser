# The app's side of the extension

[Chrome extension](../../../docs/extension.md) covers the route, the native host and the Library setting that turns it on. This page holds what the code cannot show.

## The link

- Chrome starts `native-host.ts` and reads its stdout as the protocol, so logs go to stderr. The first frame it sends Bao's socket is the token, which the extension never sees.
- A native message is a little-endian `uint32` length and then UTF-8 JSON. Chrome refuses more than 1 MB from the host, and sends the host up to 64 MiB. A page picture from the extension can pass 1 MB.
- `FrameDecoder` copies each byte once, however many chunks a frame arrives in, and refuses a length over the limit before it holds memory for the frame. Both callers drop the link when it throws, so it does not keep the rest of that chunk.
- Chrome looks for the host manifest under the user config folder, not under `--user-data-dir`. A proof that sets `HOME` passes that home to `installNativeHost`, and may pass the profile folder as an extra.
- In Bao.app the host script is `Contents/Resources/bao/src/extension/native-host.js`.
- Some platforms ignore `chmod` on a socket, so `link.ts` goes on when it fails.
- `agentTabs` is false for an extension built before it could drive grouped tabs.

## The relay

- A lease is one run. Its clients see only the tabs they created and the popups those tabs opened. When its last connection closes, or the app does, the tabs still open become the owner's.
- `relay` runs its callback before any frame that arrives later, so a reply keeps its place among the tab's events.
- A page command can wait as long as it does on Chrome's own port. The time limit only frees a call the extension never answers.
- Downloads keep the owner's settings, and Bao never grants a site permission in his profile.
- `Target.activateTarget` does nothing, because the owner keeps his active tab. `Bao.showTab` opens the group for a handoff, or brings a tab to the front when he asks.
- A background tab needs focus emulation to paint and take input, so a client cannot turn it off.
- Node's HTTP server keeps sockets half open. A client that leaves sends only an `end`, so the relay closes the socket then.
- `chrome.debugger` rejects with the protocol error as JSON text. `cdpMessage` takes out the message a CDP client expects.
