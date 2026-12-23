# Library records and the words on them

[Bao desktop app](../../../docs/v1.md) lists the files a Library holds. [Clocks use the machine zone](../../../docs/bao.md#2026-10-22--clocks-use-the-machine-zone) covers `time.ts`. This page holds what the code and those pages do not say.

## The Library, `store.ts`

- Bao writes a record to a temporary file and renames it over the old one, so a reader never sees half a file.
- `settings()` throws on a file it cannot read or parse. If it returned nothing instead, the next save would replace the owner's file.
- Settings of removed features, such as replay and heal, stay in `settings.json` until the next save. Bao does not read them.
- `welcomeTour` is absent until the tour ends, so the first open shows it.
- A run from an older build may lack any optional field.
- `prompts` holds the user's own messages, word for word, from the latest `open` or `finish_task` that gave them.
- `envelope` is the run's stop or handoff for the owner. No secret goes in it.
- `ROUTE_WHYS` and `PROFILE_WHYS` are keyed by the unions in `browser-pick.ts`, so the compiler reports a reason added or dropped there.

## Commands, `tab-command.ts` and `file-operands.ts`

- agent-browser 0.41.2, the pinned version, takes its global flags out before it reads a command. So a tab command behind a flag is still a tab command. Compare both flag lists with the CLI when the pin moves.
- `tab` with no word after it lists the tabs.
- The app's browser bundle reads both files through `caption.ts`, so they import nothing from Node.

## Captions, `caption.ts` and `schema.ts`

- A citation is the element's own string.
- No sentence or citation holds an `@e` ref.
- agent-browser writes a name as a JSON string, so `10"` arrives as `"10\""`.

## Page classes, `page-class.ts`

- The login import's probe uses these classes. Only page evidence decides one: no model call.
- A page that opened on a member address and settled on a login address is signed out.
- A password field on the address the run opened belongs to that page. One that shows up after the address changes means the session ended.
- A challenge frame counts only when it is at least 40 by 40 pixels. An ad's frame with no box is not a check.
- A dialog that holds the step's target is the form, not something to close.

## The filmstrip, `filmstrip.ts`

- It shows time spent acting. A gap over 3 seconds is cut, so a pause does not stretch the strip: a 2-second pause stays, and a 12-second one reads `skipped 12s`.

## Local addresses, `visible-copy.ts`

- Bao's pages never show the address this Mac listens on. `visibleCopy` turns one into words.
- A stored `Open` caption may leave out the scheme, so `visibleCopy` also reads `Open 127.0.0.1:9/secure`.
- `controlKey` stands in for a local origin in the HTML, and `expandControlKey` turns it back for the request.
