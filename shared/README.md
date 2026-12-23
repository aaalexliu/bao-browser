# Shared code

Code both the desktop app and the extension can import. It uses no Node and no DOM, and it cannot import either product at run time.

## `agent-tabs.ts`

What the extension reports to the desktop relay about Bao's own tabs in the owner's Chrome.

- `opened`: a page in a Bao tab opened this tab.
- `removed`: the tab closed, or the owner took it by pinning it or moving it out of the group.
- `detached`: the owner pressed Cancel on Chrome's debugging bar.

## `mask.ts`, `outbound-secrets.ts` and `step-read.ts`

- `isSensitiveValue` looks at the value only: an exact SSN, or a card number that passes the Luhn check. `SENSITIVE_RE` looks at field names.
- `Scrubbed<T>`: any value below the top may come back as `STRIPPED_SECRET`. A secret table column strips whole cells, booleans and objects included.
- `step-read.ts` reads a step by its shape, because the secret scan here cannot import the desktop's step types.
- `stepEnteredLiteral` is the text a type, select or digits step enters, or the address a navigate step opens.

## `takeover-overlay.ts`

- The overlay's page script is a string, so Chrome can install it in an isolated world.
- `OVERLAY_HOST_ATTRIBUTE` marks the overlay's host element. The receipt's page map uses it to leave Bao's own controls out.
- A `find` acts on the page unless its action is `text`. Its action is the word after the locator, or click when there is none. `nth` takes an index before its selector.
- A held mutation is a command that would change the tab the owner holds: an acting command, an open, or a tab close. Closing the session is not one.
- `staleHold`: a mutation admitted before the owner took the tab does not run after it, even if Done already gave the tab back. One that is held now waits. Anything else runs.
- A run has one control chart. An event the current phase does not allow leaves the state as it is.
- Only the fail-open test passes a short watchdog to `takeoverOverlaySource`.
- The agent's tab and the receipt's step player show the same notch, so a change to `notchHtml` or `notchCss` changes both. The page decides where the notch sits and how it moves. `scope` prefixes every rule, for a page with styles of its own.

## `types.ts`

`OsTarget` is the accessibility element a macOS helper command names. `subrole` comes from macOS; Linux AT-SPI workflows have none.
