# The app on this Mac

This page holds what the code cannot show about updates, permissions, `bao doctor` and stored step records.

## Updates, `update.ts`

[Update from the app](../../../../docs/release.md#update-from-the-app) covers when Bao checks, what it checks, and the swap.

- macOS runs a downloaded copy from a read-only AppTranslocation folder that cannot even be listed. Bao looks for leftover stages only in a folder it can write, because a throw there stops the server before it listens.
- The owner can click Update while a check is in flight. `installing()` is read again after the awaits, so that check does not replace the stage the swap uses.
- A manual check clears the rejected version even when a check is already running. That check retries too if it has not read `release.json` yet.
- `fetch` says only "fetch failed" for a network error. `get` names the host and the cause.
- If the swap cannot move the new app in or the old one back, it exits nonzero and keeps the stage. The stage then holds the only copy of the old app.
- A version that is not `x.y.z` never counts as newer.
- The download step removes other Bao zips from the shared cache, as the installer does.

## Permissions, `mac-permissions.ts`

[What Bao asks permission for](../../../../docs/permissions.md) covers the grants.

- The window runs in a copy of Bao that answers to macOS for itself, so macOS asks about Bao and not about the app that started it.
- When a window is already open, the new process prints one line and exits. `PERMISSION_ALREADY_OPEN` must match `kAlreadyOpen` in `desktop/packaging/macos/bao-permissions.m` word for word.
- With a grant named, as the welcome tour does, only that grant's System Settings pane and its drag guide open.
- The tour also names where its Allow button is in Bao's window (`--from`). The guide's process finds that window on screen itself, and flies Bao's icon from the button into the drag guide. The Files & Folders guide has no icon to land on, so nothing flies there, and nothing flies with Reduce Motion on.
- `bao doctor` reads the grants without a macOS prompt.

## Page archives, `mhtml-page.ts`

[Evidence](../../../../docs/agent-browser-engine.md#evidence) covers the page Bao serves from an MHTML archive and its policy. The window is a WKWebView, which does not open MHTML.

- Other parts name a part by its `Content-Location`, or by `cid:` and its `Content-ID`.
- A URL is replaced only inside quotes or brackets. A bare match could cut a longer URL that starts with the same text.
- WebKit opens a preconnect whatever the page's policy says, so a `<link>` to the web is removed.
- Other elements keep a web address the archive does not hold. The caller must stop the page from loading it.
- Chrome saves an archive with no scripts.

## Step records, `step-record-view.ts`

- `status` is 0 when agent-browser recorded no response: Chrome refused or dropped the request, handed it to a download, or was still running it when the HAR was written.
- For such a request, agent-browser writes Chrome's network error as the status text, and fills the type and time with placeholders. The row keeps the error and leaves the other two out.
- `at` is in epoch milliseconds and `bytes` is the response body's size.
- `index` is the request's place in the step's stored HAR entries, and names its `request-<index>.json`.
- The archive keeps Bao's own overlay without its styles, so `ARCHIVE_PAGE_STYLE` hides it.
- A step record names its files by path. `recordFile` refuses one outside the run's folder.
