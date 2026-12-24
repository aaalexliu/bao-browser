# Bao notes

These are historical decisions and current reference notes. Use [Agent quickstart](agent-quickstart.md) for the current pass-through. Saved-workflow replay, heal, Record and the replay drivers were removed; their spike log is in this file at the tag `replay-final` (see [Replay removed](replay-removed.md)).

Goal: You just want your personal agent to use your own computer, because all the bot-blocking on cloud VMs is so annoying. Cloud-VM agents get bot-walled and payment-blocked, so bao drives the user's real Chrome and real session (#117 installed-Chrome launch) instead of a streamed VM. See Riley Brown, [the VM is overrated](https://x.com/rileybrown/status/2113773696863064377).

## Decisions

### 2026-10-22 — Look like a normal browser

[Agent browser engine](agent-browser-engine.md) owns product browser selection. [Desktop tests](../desktop/test/README.md#camera-and-microphone-isolation) owns test-browser selection and media isolation for tests. Bao does not look up `google-chrome` on `PATH`. A wrapper there can inject `--no-sandbox` and port 9222.

Playwright's `launchPersistentContext` was putting `--no-sandbox` on the command line whenever `chromiumSandbox` was left unset, plus `--disable-extensions`, a debugging pipe, a mock keychain, SwiftShader, and a long `--disable-features` list. That launch reports `navigator.webdriver === true`, and on a Mac the window shows the unsupported-flag infobar for `--no-sandbox`. A Chrome process started with the profile and a private port keeps `navigator.webdriver === false` after the attach, including after `Runtime.evaluate`. The port is never 9222, and the profile is never the daily Chrome.

The Mac app is headed unless `BAO_HEADED=0`. `--no-sandbox` is never added on macOS, including when `BAO_CHROME_NO_SANDBOX=1` or `CI` is set. Linux adds `--no-sandbox` and `--disable-dev-shm-usage` only when `BAO_CHROME_NO_SANDBOX=1` or `CI` is `1` / `true`. The sandbox starts on a normal Linux desktop.

The app's own Bao profile is one directory, `<home>/chrome-profile`, which login import writes into; the [copied-profile trial](agent-browser-engine.md#pick-a-chrome-profile) has its own lifecycle. Hermetic tests still get a throwaway profile. The launch does not pass `--restore-last-session`. Saved tabs are removed before Chrome starts, the window is parked on `about:blank`, and the first navigation is the one Bao issues.

Bao does not spoof a fingerprint, patch `navigator`, or solve a check. It also does not pass the switches that advertise automation. A check that is still on the page stays the existing pause: complete the check in the Bao window, then click Done.

### 2026-10-22 — Clocks use the machine zone

The desktop window uses one formatter (`desktop/src/v1/time.ts`). A shown time is the machine's zone with the short zone name, for example `Oct 22, 12:50 AM EDT`. A time from the last day also leads with how long ago (`23 min ago · Oct 22, 12:50 AM EDT`) on rows that have the room: the runs list and saved logins. Stored instants, HAR times, and cookie expirations stay ISO. A unit test renders those pages and fails if an ISO `Z` timestamp, a `YYYY-MM-DD` date, or a clock with no zone is left in the HTML.

# Importing one site's login

Bao can bring a single site's session from the person's Chrome into Bao's own Chrome. The person names the site and clicks **Import this site's login from my Chrome**. That click authorizes this import to read only the clicked site's origins, and it never shows cookie values, localStorage values, or IndexedDB contents.

The form asks for the site. Probe URL, extra same-host origins, a signed-in selector or text, and the anti-bot choice sit under Advanced. A blank probe uses the page that was typed, when that page is an http or https URL. Otherwise it uses the origin. Anti-bot cookies are skipped unless Advanced says to include them.

The profile picker lists every profile in that Chrome's `Local State`: name, email, avatar or initials, how many cookies match the site, how many of those will be imported, how many are expired, how many are anti-bot cookies, the localStorage item count, and the IndexedDB origin count. A picture that is only one color is shown as initials on that color. The profile with the most matching cookies is already selected. The person can import that profile or decline. The act bar stays only while that choice is open. Bao does not assume `Default` when another profile has more matches.

## What is restored

Three stores, all limited to the clicked site:

- **Cookies.** The profile's cookie SQLite (`Network/Cookies`, or the legacy `Cookies` file). A cookie matches when it is host-only for that host, or a domain cookie for that host or a parent that is not a public suffix. Expired cookies are counted and left behind. Bao sets the ones it keeps one at a time with `Network.setCookie`, so one rejected `__Host-` or `SameSite=None` row does not drop the session cookie next to it. A cookie with no expiry is a session cookie. Chrome deletes those on a clean exit unless the profile is set to continue where you left off. Bao sets that on its own profile: `session.restore_on_startup` is 1. The launch does not pass `--restore-last-session`, because a restored tab navigates on its own and can interrupt the first navigation. Before each launch Bao deletes the saved tab files (`Sessions`, `Current Session`, `Current Tabs`, `Last Session`, and `Last Tabs`) so Chrome has no tab to reopen. The window starts on `about:blank`, and the caller then navigates to its own URL. A session cookie still stays in Bao's profile when Bao's Chrome exits, and the next launch sends it. Bao does not mark the profile as crashed, and it does not read the person's Chrome again to fill a cookie back in. If the cookie is gone, Re-check on the Logins screen reports needs sign-in.
- **localStorage.** Chrome keeps every origin in one LevelDB, `Local Storage/leveldb`. The map key is `_`, the origin, a NUL, and the item key. The value is tagged Latin-1 or UTF-16. `VERSION` and `META` rows are not site data. Chromium 156 and later keep the store in one SQLite file, `LocalStorage`, with `maps` joined to `map_entries`; stable Chrome 158 still writes LevelDB. When that file is present, Bao reads it too. A first-party `storage_key` is the origin and a slash; Bao skips partitioned keys. A value with `value_compression_type` 1 is zstd-compressed, and Bao skips any other type. Bao then writes the items into its own Chrome one at a time with `DOMStorage.setDOMStorageItem`. One rejected item does not drop the rest.
- **IndexedDB.** Chrome stores this as one directory per origin, named `scheme_host_port.indexeddb.leveldb` (and `.indexeddb.blob` when Chrome has one). The default port is `0`. Bao copies only the directories for the clicked origin, and for extra origins the person listed on the **same host**. It skips `LOCK` files. There is no CDP call that writes IndexedDB, so the copy happens before Bao's Chrome starts.

An extra origin on a different host is ignored. A preview click does not copy IndexedDB. It only counts.

The result line is `Imported N. Signed in: yes.` or `Imported N. Signed in: no.` N is the number of cookies Chrome accepted. Storage is the next sentence, when there is any: `Restored N localStorage items and M IndexedDB origins.`

## Login import stays site-scoped

Copying a whole Chrome profile would bring every site's cookies, storage, history, and passwords. A site-login import authorizes only one site's origins, not that broader read. The source profile stays where Chrome left it. Bao reads the cookie database and the storage for those origins, then writes them into a profile Bao owns. The separate [agent-browser profile chooser](agent-browser-engine.md#pick-a-chrome-profile) owns whole-profile copy consent and lifecycle; an import click does not authorize it.

That owned profile is not the daily Chrome, and it is not started with remote-debugging port 9222. An agent run with `browser: "bao"` uses its own Bao agent profile; see [Agent browser engine](agent-browser-engine.md).

## CDP getCookies on the person's Chrome

`Storage.getCookies` and `Network.getCookies` only answer if that Chrome was launched with a debugging port. Chrome then shows a debugging banner, and the profile is locked, so the person cannot use the same window at the same time. Bao's owned-browser launcher refuses port 9222 and refuses the daily profile. A site-import click authorizes a read of one site, not a debugging attachment to the daily Chrome; the write goes into Bao's Chrome. Explicit live-session authorization is a separate path described in [CDP live](cdp-live.md).

Playwright `storageState` is a different tool. It is a JSON snapshot of cookies and localStorage from a browser context the caller already controls. It does not read the person's Chrome, and it does not include IndexedDB. It is the right shape for a test fixture. It is not an import.

Browserbase Contexts persist a whole browser profile and reuse it on a later session. A site-login import does not grant that access. It reads localStorage and IndexedDB for the clicked origins, without retaining the entire source profile.

## Signed in, and still signed in

After the cookies and localStorage are in place, Bao loads the probe URL in its own Chrome. The signed-in decision waits until that page has been open for at least 5 seconds and the network is idle. It is not taken at DOMContentLoaded, so a client redirect that follows the first paint still counts. With no selector and no text, signed in means the final URL is not a login URL (`login`, `sign-in`, and the same words with an underscore or an extra hyphen). A site can instead name a selector, a text fragment, or both. Those are combined, and the login URL is then ignored. The probe URL should be a page that redirects to login when the session is dead. If the probe URL is itself the login page, Bao treats a healthy session as signed out.

The import click saves the site.

Saved sites appear in Settings → Logins and on the Logins screen, opened with Import a login… or the command list. The Logins screen shows the last probe time and whether that probe was live or needs sign-in. Re-check loads the probe in Bao's Chrome only. It does not read the person's profile. Remove… asks for confirmation before dropping the saved site. It does not delete cookies already in Bao's profile.

## Sign-ins an older Chrome saved

On a Mac, Chrome 159 and later cannot read the `v10` cookies an older Chrome saved in a folder other than its default one, and deletes them. Bao's profile is such a folder, so the first time Bao opens it on Chrome 159, every site imported before then loses its sign-in, not only the site Bao opened. Bao does not decrypt the old cookies or turn that protection off.

Each time Bao opens this profile it compares the saved sites that had cookies on disk with the cookies Chrome loaded. A site with none left shows **Needs a new import**. Importing it again reads the person's Chrome and saves cookies the new Chrome can read, which clears the mark. So does a Re-check that finds the site's signed-in selector or text. Any other Re-check leaves the mark, because many sites show a guest the same page. So a person who signs in by hand in Bao's window sees the mark until they import the site or name a selector or text under Advanced.

## Sites that tie the session down

Some sessions do not survive a change of browser, even when the cookies and storage copied cleanly. Bao skips anti-bot cookies by default. A site can be switched to include them. Bao does not spoof a fingerprint or solve a captcha, and it does not pass automation switches. There is no stealth plugin that rewrites navigator.

The cookie names Bao treats as anti-bot:

| Vendor | Names |
|---|---|
| Imperva | `reese84`, `___utmvc`, `visid_incap_*`, `incap_ses_*`, `nlbi_*` |
| Akamai | `_abck`, `bm_sz`, `ak_bmsc`, `bm_sv`, `bm_mi`, `bm_so` |
| Cloudflare | `cf_clearance`, `__cf_bm`, `cf_chl_*` |
| DataDome | `datadome` |
| HUMAN | `_px`, `_px2`, `_px3`, `_pxvid`, `_pxhd`, `pxcts` |
| Kasada | `KP_UIDz*` |

Experian is the case that made the default. After the Imperva cookies were skipped, the site redirected to `/login`. The same shape shows up anywhere a bot manager binds a clearance cookie to the browser that received it: Akamai on a retail front, Cloudflare on a site that sits behind a challenge, DataDome, HUMAN (PerimeterX), and Kasada.

Other binding that a copy cannot honestly replay:

- WebAuthn and passkeys stay on the authenticator that created them.
- TLS token binding and similar channel bindings fail in a second process.
- A device id in a cookie or in localStorage often fails a server check against the browser that minted it. Bao still copies that localStorage, because it is part of the site's state. The probe then says whether the session stuck.
- An IP-bound session fails when the network changes.

When that happens, the reliable path is to sign in once in Bao's window. The button is **Sign in once in Bao's window**.

What Bao says, depending on what it found:

Only anti-bot cookies were available, and skip is the policy:

> This site only had anti-bot cookies (Imperva) for Bao to see. Bao skipped them. Skipping them is the default. Sign in once in Bao's window. That is the reliable path. Bao will not spoof a fingerprint, solve a captcha, or hide that this Chrome is automated.

Session cookies were imported, anti-bot cookies were skipped, and the probe landed on a login URL:

> This site ties the session to its anti-bot cookies (Imperva). Bao skipped those cookies. Skipping them is the default, and the site sent Bao's Chrome to a login page. Sign in once in Bao's window. That is the reliable path. Bao will not spoof a fingerprint, solve a captcha, or hide that this Chrome is automated. You can include anti-bot cookies for this site and import again. They are bound to the browser that received them, so the session often still fails.

The anti-bot cookies were included, and the probe still failed:

> Bao imported the anti-bot cookies as well. The site still sent Bao's Chrome to a login page. Those cookies are tied to the browser that received them. Sign in once in Bao's window. That is the reliable path. Bao will not spoof a fingerprint, solve a captcha, or hide that this Chrome is automated.

Nothing about those cookies explains the miss:

> The session did not stick. Sign in once in Bao's window. That is the reliable path. Bao will not spoof a fingerprint, solve a captcha, or hide that this Chrome is automated.

The vendor in parentheses follows the cookies that were actually present. Two vendors are joined with "and". The same sentences are the ones on the result card.

## macOS keychain

On macOS the cookie key is the keychain item "Chrome Safe Storage", account Chrome. Bao runs `security find-generic-password -s "Chrome Safe Storage" -a Chrome -w` and waits up to 60 seconds. The password is the PBKDF2 password as the string the keychain returns. Bao does not base64-decode it. The KDF is PBKDF2-HMAC-SHA1, salt `saltysalt`, 1003 iterations, a 16-byte key, AES-128-CBC, and an IV of 16 spaces.

Linux v10 uses the password `peanuts` and 1 iteration. Linux v11 uses the libsecret password (`chrome_libsecret_os_crypt_password_v2`, then the v1 schema) with the same KDF, and Bao retries the empty password Chrome still accepts. This build does not decrypt Windows cookies. The result there tells the person to sign in once in Bao's window.

Cookie DB meta version 24 and later (Chrome 130 through the current 15x line; Chromium main is still 24) stores raw SHA-256 of `host_key` in front of the decrypted value. The file's `meta` version is what Bao trusts. A 129 build that already wrote meta 24 is treated as prefixed. Older files are not stripped. A prefix that does not match the row's host is rejected with `host prefix does not match`. A row that has both a plaintext value and an encrypted value is rejected. `v12` and `v20` are `unsupported cipher`.

Preview does not need the key. On macOS the picker says:

> **macOS will ask for Chrome Safe Storage**
>
> When you import, macOS asks whether bao may use the "Chrome Safe Storage" item in your keychain. Click Always Allow. If you do not see the prompt, look behind this window. Allow once makes the next import ask again.

**Always Allow** keeps the next import from asking again. **Allow** once asks the next time. If the prompt is behind the window, that is a missed prompt, not a wrong password.

If the prompt is missed, dismissed, or the item is absent, Bao does not decrypt, does not launch Chrome, and does not load the probe. The result is `Imported 0. Signed in: no.` The sentence under it is `Bao did not load the site, because the cookies could not be decrypted.` The note for a missed prompt is:

> **Allow the Chrome Safe Storage prompt**
>
> The keychain prompt was not answered. It may be behind this window. macOS asks whether bao may use the "Chrome Safe Storage" item in your keychain. That item is the key for this site's cookies. Click Always Allow. Allow once makes the next import ask again. A missed prompt does not mean the password was wrong. Bao reads cookies only for the site you clicked, and it does not show cookie values.

A dismissed prompt starts with `The keychain prompt was dismissed.` A missing item is titled `Chrome Safe Storage is not in the keychain` and says Bao looked for that item and did not decrypt any cookies. The secret itself is not shown, logged, or written into the result.

# MCP

The operational steps for the default `bao mcp` server are in [Agent quickstart](agent-quickstart.md).

`bao mcp` lists `get_run`, `list_runs`, `start_task`, `agent_browser`, and `finish_task`. They run inside `bao mcp` without a running Bao app. MCP Apps hosts also get the reader tools described in [Read-only MCP run viewer](mcp-viewer.md), which owns UI negotiation, visibility, and privacy limits. The older live-driver tools have been removed. `bao mcp-live` remains an alias. [Direct MCP commands](agent-browser-engine.md#direct-mcp-commands) describes the pass-through, recording, cleanup, and raw evidence.

| Tool | What it returns |
| --- | --- |
| `get_run` | An outcome built from a stored run, with its totals and its steps 50 a page. See the lookup rules below. |
| `list_runs` | Five recently updated stored runs per page, with run id, name, time, status, step count, the site hosts it was on, and `nextOffset` for paging. With `query`, only runs where every word appears, ignoring case, in the task name, the user's prompts, or a host. Pass a listed id to `get_run` to read its outcome. |
| `agent_browser` | The step result in [Direct MCP commands](agent-browser-engine.md#direct-mcp-commands), which also owns browser choices. The session records commands and [pass-through evidence](agent-browser-engine.md#evidence) in Runs. It does not block final clicks. |

Use Bao's tools to find runs, not folder browsing. Catalog success and error replies replace the old `libraries` array with `library.active.path`, the one selected Library, and `library.inactive`, other roots with recognized data. Each inactive root has its path, `state: "not_used_or_searched"`, data-file counts in `contents`, and `lastUpdated`, the latest data-file mtime in ISO 8601 (or null if no file could be inspected). Paths under the user's home use `~`. Bao resolves this identity at MCP startup; an explicit `--home` or `BAO_HOME` leaves `inactive` empty. Bao does not search, merge, migrate, or delete inactive roots. Catalog errors return `isError: true` with `{ error, library }` in their text content. Native `agent_browser` output stays unchanged, apart from a snapshot that asks for `find` or `diff`.

`get_run` takes `run_id` and reads `runs/<run_id>.json` in the selected library. Lookup does not rewrite the file. The app's Runs view lists stored records in `runs/` and skips unreadable or invalid run records.

For a stored-only run, `status` keeps the saved spelling, using the envelope's status when present. `outcome` maps `passed`, `ok`, and `completed` to `ok`; `needs-sign-in` to `needs_signin`; and `paused`, `running`, and `idle` to `needs_human`. `needs_signin`, `needs_approval`, and `needs_human` keep their names. `recording` maps to `recording`; `failed`, `timed-out`, `timeout`, and `stopped` map to `failed`. Unrecognized statuses, including an empty string, return `unknown` with the raw `status`, not an error. On an `ok` outcome, `step` is the saved envelope step, else the last step with an id, or absent when the run has no steps. A recording capture points `step` at the stopped step and includes no reason or ask. Any other outcome uses the envelope step, else the stopped step. An `ok` outcome's reason is the envelope reason, and not a failed step's reason. Any other non-recording outcome uses the envelope reason, then the stopped step. A recording run includes no reason. Ask comes from the envelope, and for an outcome other than `ok` falls back to that reason. `totals` holds `durationMs` (from the run's start to its last step's end), `steps`, and `outputTokens` ([Tool output tokens](#tool-output-tokens), null when no step stored a count). `steps` lists 50 steps from `step_offset` (default 0), and `nextStepOffset` names the next page or is null. Each step has its `number` from 1, `id`, `action` (the sentence that led its result), `command` and `args`, the page `url`, `status`, `durationMs`, the native `error` of a failed step, the agent's `why`, and `outputTokens`. `get_run` leaves out native output and pictures. A run's `link` is `bao://receipt/<runId>`, which opens that exact run in Bao's Runs view. `nativeOutputNote` points to that link for native output. A run of a saved workflow, from before replay was removed, gets the same `bao://receipt/<runId>` link. A capture whose opening call named a Chrome profile also returns `profileChoice`. [Choose the Chrome profile](agent-browser-engine.md#choose-the-chrome-profile) owns that field.

## Tool output tokens

Each `start_task` and `agent_browser` step stores `outputTokens`: how many tokens of text Bao returned to the agent for that step. Bao counts every text block in the call's `content` with the `o200k_base` encoding from the [`gpt-tokenizer`](https://www.npmjs.com/package/gpt-tokenizer) package, and counts a special token's spelling, such as `<|endoftext|>`, as plain text. In a batch, each command's own part (its numbered sentence, native output and lines after it) goes to its step, and the lead, run and session lines go to the batch's last step. When a call fails with an error, the error text is the call's output. `o200k_base` is a fixed yardstick for comparing two runs; it is not the calling model's own tokenizer, and Bao does not estimate the model's total tokens. A step recorded before Bao counted has no `outputTokens`.
