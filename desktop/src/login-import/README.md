# Importing one site's login

[Importing one site's login](../../../docs/bao.md#importing-one-sites-login) covers what Bao restores, the cookie encryption, the keychain, the anti-bot cookies and the signed-in check. [Sites that stay in running Chrome](../../../docs/agent-browser-engine.md#sites-that-stay-in-running-chrome) covers the sign-ins Bao never writes. This page holds what the code and those pages do not say.

## Secrets

- Cookie values and the keychain password stay in memory. No result, error, audit line or log holds one.
- Code that talks to the window uses `describeKeys` and `keychainMessage`, which leave the password out.
- An audit line names a profile by its folder, such as `Default`, not by its display name or email.

## Reading one site's cookies, `site-login.ts`

- `cookieValueFromPlain` removes the host hash only when it matches and keeps any other value whole, so it needs no version. `decryptCookieValue` in [`cookies/crypto.ts`](../cookies/README.md) goes by the version and rejects a hash that does not match.
- `isBotManagerCookie` names cookies the site should make again for Bao's browser.

## The import the window asks for, `sign-in-import.ts`

- One import is open at a time. A new request gets the open one back.
- An import the owner accepts while another runs waits for it.
- An import changes only its own record, never the one that replaced it.
- `answer` returns before the import ends.

## Saved sites, `types.ts`

- `lastProbeAt` and `signedIn` are null until a probe has run in Bao's Chrome. `signedIn: false` means the site needs a sign-in.
- `needsImport` means Chrome dropped the cookies Bao had saved for the site. Every launch of this profile goes through `openLoginChrome`, which sets it. [Sign-ins an older Chrome saved](../../../docs/bao.md#sign-ins-an-older-chrome-saved) says when that happens.
