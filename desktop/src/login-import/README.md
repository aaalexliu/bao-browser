# Importing one site's login

[Importing one site's login](../../../docs/bao.md#importing-one-sites-login) covers what Bao restores, the cookie encryption, the keychain, the anti-bot cookies and the signed-in check. [Sites that stay in running Chrome](../../../docs/agent-browser-engine.md#sites-that-stay-in-running-chrome) covers the sign-ins Bao never writes. This page holds what the code and those pages do not say.

## Secrets

- Cookie values and the keychain password stay in memory. No result, error, audit line or log holds one.
- Code that talks to the window uses `describeKeys` and `keychainMessage`, which leave the password out.
- An audit line names a profile by its folder, such as `Default`, not by its display name or email.

## Cookies, `read.ts`, `set-cookies.ts` and `site-login.ts`

- In `read.ts`, the preview selects no cookie value, encrypted or not. The import loads values only for rows that match the site and are not skipped.
- The Chrome versions in `metaForChromeMajor` are approximate. Trust the version in the cookie file.
- One invalid cookie makes Chrome reject a whole `Storage.setCookies` or `Network.setCookies` batch, so Bao sends one cookie per call.
- `cookieValueFromPlain` removes the host hash only when it matches and keeps any other value whole, so it needs no version. `decryptCookieValue` in `crypto.ts` goes by the version and rejects a hash that does not match.
- `isBotManagerCookie` names cookies the site should make again for Bao's browser.

## Site storage, `storage.ts`

- A profile with no store has zero items, and so does a SQLite store that has no `maps` tables yet. A store that is there but cannot be read throws, so the import does not report zero.
- LevelDB's open error says only `Database failed to open`, so Bao's error adds the store's path and the cause.
- Open LevelDB before you read it. Without that call a failed open shows only as `Iterator is not open`.
- Chrome can leave a `LOCK` file behind after a clean exit, and it blocks the next open.
- `DOMStorage.setDOMStorageItem` still works when `DOMStorage.enable` fails.
- When one origin does not load, its localStorage stays unset and the other origins still run.

## The import the window asks for, `sign-in-import.ts`

- One import is open at a time. A new request gets the open one back.
- An import the owner accepts while another runs waits for it.
- An import changes only its own record, never the one that replaced it.
- `answer` returns before the import ends.

## Saved sites, `types.ts`

- `lastProbeAt` and `signedIn` are null until a probe has run in Bao's Chrome. `signedIn: false` means the site needs a sign-in.
