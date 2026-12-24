# A Chrome profile's cookies and site storage

This folder reads and writes the files of a Chrome profile that hold a sign-in. It sits below `launch.ts`, `profiles` and `login-import`, so it starts no Chrome and picks no profile. [Importing one site's login](../../../docs/bao.md#importing-one-sites-login) covers the cookie encryption, and [Sites that stay in running Chrome](../../../docs/agent-browser-engine.md#sites-that-stay-in-running-chrome) covers `bound-sign-in.ts`.

## The cookie database, `read.ts` and `set-cookies.ts`

- In `read.ts`, the preview selects no cookie value, encrypted or not. The import loads values only for rows that match the site and are not skipped.
- The Chrome versions in `metaForChromeMajor` are approximate. Trust the version in the cookie file.
- One invalid cookie makes Chrome reject a whole `Storage.setCookies` or `Network.setCookies` batch, so Bao sends one cookie per call.

## Site storage, `storage.ts`

- A profile with no store has zero items, and so does a SQLite store that has no `maps` tables yet. A store that is there but cannot be read throws, so the import does not report zero.
- LevelDB's open error says only `Database failed to open`, so Bao's error adds the store's path and the cause.
- Open LevelDB before you read it. Without that call a failed open shows only as `Iterator is not open`.
- Chrome can leave a `LOCK` file behind after a clean exit, and it blocks the next open.
- `DOMStorage.setDOMStorageItem` still works when `DOMStorage.enable` fails.
- When one origin does not load, its localStorage stays unset and the other origins still run.
