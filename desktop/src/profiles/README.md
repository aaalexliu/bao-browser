# Chrome profiles: which one a run uses, and what Bao takes from it

[Choose the Chrome profile](../../../docs/agent-browser-engine.md#choose-the-chrome-profile), [Sites that stay in running Chrome](../../../docs/agent-browser-engine.md#sites-that-stay-in-running-chrome), [Lasting Bao profile](../../../docs/agent-browser-engine.md#lasting-bao-profile) and [Pick a Chrome profile](../../../docs/agent-browser-engine.md#pick-a-chrome-profile) cover the behavior. This page holds what the code cannot show.

## The route, `browser-pick.ts`

- Both `unread` and `missed` can hold why running Chrome failed. With `unread` Bao imports no sign-ins. With `missed` the import still runs, and the reason is not saved with the pick.
- `withListing` returns a copy, so the question's own message stays the plain profile list, with no tabs.

## The Bao profile, `bao-profile.ts`

- Chrome decrypts every cookie row it loads. So the temporary copy keeps only the wanted site's rows before Chrome starts on it.
- Bao checks that it can read the profile before anything else. The localStorage reader and the IndexedDB copy would wrap a refusal, and the owner would not get the Files & Folders ask.
- Bao reads the saved cookie times while its Chrome is stopped. It sees later changes through CDP.
- On a Mac, Chrome 159 and later cannot read the `v10` cookies an older Chrome saved in a folder other than its default one, and deletes them. This profile uses Chrome's mock keychain, whose password is a constant in Chrome's source, so before each launch Bao decrypts those cookies and stores them as plain values. Every Chrome version loads a plain value, so Bao does not check the version. New cookies get Chrome's current key.
- A failed write can echo a cookie or a storage value. The report names the step, not the message.
- When Bao cannot read the process list at close, it keeps the marker, and the next session reclaims what is left.

## A Chrome copy, `chrome-profile-copy.ts`

- The source Chrome keeps running, so a file such as a SQLite journal can vanish after the copy lists it. The copy skips it.
- A removal can fail after it has deleted the lease and still leave the copy. Bao then writes a `retained` lease back, so the next run tries again.
- An unreadable process list counts as a Chrome that is still open. The copy stays for the next run to remove.
- Chrome can show the Google account's photo for a default avatar even with `using_gaia_avatar` off. So the copy's avatar is marked as not the default.
- The copy's color is Chrome's own user-color theme, not an extension. Bao sets both generations of the theme preferences, or Chrome's startup migration restores the source's theme.
- A copied new-tab background can set the color again when the first tab opens, so Bao clears it.

## Cookies and tabs in the profile question, `profile-sites.ts`, `profile-tabs.ts` and `snss-tabs.ts`

- Chrome stores cookie times as microseconds since 1601-01-01 UTC. That is past the largest exact JavaScript number, so SQLite turns them into Unix milliseconds. Zero, Chrome's "never", comes out below zero.
- The reason a profile was not read is a fixed phrase. An error could carry a path or a URL.
- Ten tabs are enough to spot the site a task needs. Five profiles at that size still make a small tool reply.
- A `Session_*` file holds the URLs Chrome last wrote for a profile, not the tabs open now. Bao uses it only to match live tabs to a profile.
- In that file, command 6 is a navigation. Command 24 deletes navigation entries and shifts the indexes after them. Bao refuses a file whose last command is cut off.
