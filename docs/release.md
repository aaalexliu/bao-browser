# Release Bao

Users install Bao from `Bao.dmg`, as the [README](../README.md#install) says: they drag it to Applications, and its welcome tour sets it up. The Terminal command there, which runs `bao setup`, stays as the other route. This page covers how that release is built, signed, and checked. [Build Bao on a Mac](mac-build.md) stays the contributor path.

## Pieces

| Piece | File | Job |
| --- | --- | --- |
| Release build | `.github/workflows/mac-release.yml` | Runs on a published GitHub release or a manual run, never on a pull request. Apple silicon only (`macos-15`). It installs a minimal Rust toolchain for the helper and sets `BAO_SKIP_DMG=1`, so `package-app.sh` skips `Bao.dmg`. The workflow makes `Bao.dmg` itself, after it notarizes the app. It marks the release Latest only after it attaches the files. |
| Disk image | `desktop/packaging/macos/make-dmg.sh`, `dmg-settings.py`, `dmg-background.swift` | Makes `Bao.dmg`: a window with Bao's icon, an arrow and an Applications link over a background that says "Drag Bao to Applications". [dmgbuild](https://github.com/dmgbuild/dmgbuild), pinned and installed into a cached venv, writes the window layout with no Finder or AppleScript. The script signs the image, and `notarize-app.sh` notarizes and staples it. |
| Bundled Node | `desktop/packaging/macos/fetch-node.sh`, `node-pin.json` | Downloads the pinned nodejs.org Node and checks its SHA-256. `package-app.sh` copies it to `Contents/Resources/node/bin/node` when `BAO_BUNDLE_NODE` names it. It keeps the Node.js Foundation Developer ID signature. |
| Node lookup | `bao_pick_node` in `desktop/packaging/macos/bao-launch.c` | `BAO_NODE`, then the bundled Node, then the lookup in [Build Bao on a Mac](mac-build.md#launch). A process that answers to macOS as Bao skips `BAO_NODE`, and `bao --run-node` runs only the bundle's own `src/app/cli.js` with `NODE_OPTIONS` and `NODE_PATH` cleared. |
| `bao-cli` | `bao-mcp.c` built with `-DBAO_CLI` | Runs `node src/app/cli.js [args]` from inside the app, through `Contents/MacOS/bao --run-node --own` so macOS asks about Bao for Chrome's folder ([`bao-run-node.h`](../desktop/packaging/macos/bao-run-node.h)). The installer links `~/.local/bin/bao` to it. |
| `bao setup` | `desktop/src/app/config/setup.ts` | Finds agents and desktop apps, shows the picker, and writes each pick through `agentMain` and `DesktopMcpInstaller`. Ends in the permission window ([Files & Folders > Google Chrome](permissions.md#files--folders--google-chrome)). |
| `bao doctor` | `desktop/src/app/doctor.ts` | Checks the app, its signatures, the quarantine mark, Node, Chrome, whether Bao can read Chrome's folder, each agent entry, and one MCP handshake. |
| Release asset | `desktop/packaging/macos/make-release-asset.sh` | Zips `Bao.app` with `ditto` and writes `release.json` with the zip's URL, size, and SHA-256. |
| Installer | `installer/`, packed by `desktop/packaging/macos/pack-installer.sh` | The `bao-browser` package: no dependencies and no install script. It reads the `release.json` packed inside it. |

## When to release

A scheduled agent reads `main` once a day and starts a release when this section says to. Merged work reaches users only through a release, so a release that never ships hides the work: from 0.3.6 on 2026-11-16 to 0.3.7 on 2026-11-28, 21 commits waited on `main`.

Do not start a release when any of these holds:

- An open PR titled `Release: <version>` exists.
- The latest `mac-release.yml` run failed. A new release would fail the same way, so fix that first.
- The latest `guardrails` run on `main` failed.

Sort each PR merged since the last release tag (`gh api repos/aaalexliu/bao-browser/compare/v<last>...main`). A PR is user-facing when it changes what a person using Bao sees or gets:

- The app window: Runs, receipts, Settings, permissions, the footer.
- What an agent gets through `bao mcp`: tools, their output, the cards in Claude or ChatGPT, error messages.
- The Chrome extension, Running Chrome reliability, take control, tabs and tab groups.
- What a run records and shows: steps, pictures, video, downloads and uploads, the HAR (`run.har.zst` in the run folder, `run.har` as a download).
- Install and update: the installer, signing, Mac permission setup.

These are not user-facing: `docs/`, tests, CI, lint, refactors that keep behavior, agent skills under `.pi/` or `.agents/`, the version bump itself, and the removal of saved-workflow replay ([Replay removed](replay-removed.md)), unless the PR says it also changes a first run. A PR that mixes both counts as user-facing. When the title and body do not settle it, read the PR's `src/` diff.

Release when any of these holds:

- One user-facing fix for something that broke or failed in a real run.
- Two or more user-facing improvements.
- One user-facing improvement merged three or more days ago.

A release bumps the patch number, such as 0.3.7 to 0.3.8. Only the owner picks a minor or major bump.

To cut it:

1. One PR titled `Release: <version>` that changes only `version` in `package.json` and both top `version` fields in `package-lock.json`, like [#439](https://github.com/aaalexliu/bao-browser/pull/439). Squash-merge it once `guardrails` passes.
2. Publish a GitHub release tagged `v<version>` on that merge commit, titled `Bao <version> - <headline>`, where the headline is the change a user notices first, and not marked Latest:

   ```sh
   gh release create v<version> --repo aaalexliu/bao-browser --target <merge sha> --latest=false \
     --title "Bao <version> - <headline>" --notes-file notes.md
   ```

   The notes list each user-facing PR in one plain sentence with its full PR link, then one line counting the internal changes.
3. Check that the `mac-release.yml` run is green, the release lists `Bao.dmg`, `Bao-<version>-darwin-arm64.zip`, `release.json` and `bao-browser.tgz`, and `gh release list --repo aaalexliu/bao-browser --limit 1` shows it as Latest. If the run fails, do not rerun it into that release (see below); report the failing step. The one exception is a run whose job never got a runner, shown as "The job was not acquired by Runner of type hosted" with no step run: it attached nothing, so rerun it with `gh run rerun <run id> --repo aaalexliu/bao-browser` until a runner takes it. The previous release stays Latest in the meantime.

## Build a release

Bao's version is `version` in the root `package.json`. `desktop/packaging/macos/stamp-version.sh` writes it into the app's `Info.plist`, and `desktop/packaging/build-mcpb.mjs` writes it into the `bao.mcpb` manifest. Every build, local or release, reports it in the About panel, `bao --version`, `bao doctor`, and the MCP `initialize` reply. To release, bump that version on `main` first, then publish a release tagged `v` plus that version from that commit, such as `v1.2.3`.

Publishing a GitHub release runs `mac-release.yml`. When the tag is not `v` plus the `package.json` version, the run still builds and attaches the files, using the tag's version, and posts a warning that names both versions. That warning means `main` missed the bump: set `package.json` to the tag's version on `main`. The run attaches `Bao.dmg`, `Bao-<version>-darwin-arm64.zip`, `release.json`, and the installer packed with that `release.json` as `bao-browser.tgz`. That `release.json` names the zip by its full release URL. Only then does the run mark the release Latest, so `releases/latest` keeps serving the previous release's files while the build runs, and after a run that fails. A release published as Latest anyway, as the web form does by default, has no files yet: the `keep-latest` job hands Latest back to the newest earlier release that has `release.json` and posts a warning, and the build takes it once the files are attached. `Bao.dmg` keeps one name in every release, so https://github.com/aaalexliu/bao-browser/releases/latest/download/Bao.dmg always gets the newest one. `installer/install.sh` reads `release.json` from `releases/latest`, then runs the versioned `bao-browser.tgz`, so the latest release installs with:

```sh
curl -fsSL https://raw.githubusercontent.com/aaalexliu/bao-browser/main/installer/install.sh | sh
```

`npx` on the `releases/latest` tarball URL is the wrong command. npx caches that URL and keeps the first release it fetched. The installer prints the version it is about to install and the version already in `/Applications/Bao.app`, or in `~/Applications/Bao.app` when that is the only copy. It refuses a downgrade, and it refuses a same-version reinstall when a newer release exists or cannot be read. When the Bao it replaces has a different designated requirement (an ad-hoc build, or another certificate), the installer runs `tccutil reset All` for that Bao's bundle id and its BaoOSHelper's before setup opens the permission window. macOS keeps each grant with the requirement it was made for, so those old rows look on in System Settings but no longer match. The same certificate keeps every grant.

A rerun never replaces those files: a published `bao-browser` pins the zip's size and SHA-256, and a rebuilt zip never matches. When the release already has any of them, the run stops; publish a new release instead.

A manual run (**Actions → Mac release → Run workflow**) builds the same files and uploads them as the `bao-mac-<sha>` artifact. Its `release.json` names the zip by file name, so the latest release's installer installs it from a download folder:

```sh
curl -fsSL https://raw.githubusercontent.com/aaalexliu/bao-browser/main/installer/install.sh | sh -s -- --release ~/Downloads/bao-mac-<sha>/release.json
```

The installer package is not on npm yet. The owner decides the npm account, signing, and license first. Publishing would be:

```sh
bash desktop/packaging/macos/pack-installer.sh path/to/release.json /tmp/bao-installer
npm publish /tmp/bao-installer/bao-browser-<version>.tgz
```

`pack-installer.sh` refuses a `release.json` whose URL is a bare file name.

## Update from the app

A running Developer ID Bao updates itself from the same `release.json`. `desktop/src/app/host/update.ts` owns it. It reads `releases/latest/download/release.json` (`BAO_UPDATE_RELEASE` names another path or URL) at these times:

- Ten seconds after the server starts.
- Every four hours after that. Node's timers do not count time the Mac sleeps, so this timer can run hours late after a wake.
- When the window comes to the front: the page posts `POST /api/update/check` when the window gains focus or the page becomes visible. The server skips it while a check runs or when the last check started less than five minutes ago, by the wall clock, which does count sleep.

It goes on only when all of these hold:

- The running `Bao.app` passes `codesign --verify --strict` against a Developer ID Application requirement for `dev.bao.desktop` and team `X5NS8BYVVK`. A `bao dev signing` or ad-hoc build never offers an update: a release would change its signing identity and drop its grants.
- This user can write the app and its folder, and the server runs under that app's own window (`Contents/MacOS/bao`), not `bao serve` from a terminal.
- The release's `x.y.z` is newer than the running app's. No downgrade, no same-version reinstall.

It then downloads the zip into `~/Library/Caches/bao/downloads`, the installer's cache, checks its size and SHA-256, and unpacks it with `ditto` into a `.bao-update-*` folder beside the app. The unpacked app must have bundle id `dev.bao.desktop` and the release's version, pass `codesign --verify --strict --deep` against the same team requirement, and pass `spctl --assess` as `Notarized Developer ID`. A download that fails any check is deleted and logged. Later timed and window checks skip that version and report the same error; a manual check (`POST /api/update/check` with `{ "manual": true }`) forgets the rejection and fetches it again. Only a release that passes every check becomes `ready` in `/api/state`. The sidebar footer then shows an Update pill, which posts to `/api/update` and reads Updating… until Bao quits. A refusal shows as a note under the pill.

Settings → Updates reads the same status: the installed version, when the last check ended and what it found (up to date, a newer release downloading, ready with an Update button that does what the pill does, or failed with the error), and Check for updates, which makes the manual check. A build that never updates itself shows its version and why, with no button.

`/api/state` reports `update` as one status:

- `{ version, off }` when this Bao never updates itself, with `off` naming why: `no-app` (not run from a `Bao.app`), `unsigned` (no release signature), `read-only` (Bao cannot write the app or its folder), or `no-window` (a server no Bao window started).
- Otherwise `{ version, off: null, checking, last, ready }`: `checking` is the check running now, with `downloading` set once it found a newer release; `last` is when the last check ended, with its `error` or null; `ready` is the checked release Update installs, with `phase` `ready` or `installing`.

`POST /api/update` answers 409 while a restart would cut off work the app's server owns: an agent run on Running Chrome through the Bao extension, whose connection goes through the server, or a Chrome sign-in import that waits on the owner or runs. An agent run on any other route lives in its own `bao-mcp` process and outlives the restart. Otherwise it starts a detached `/bin/sh` that waits for the Bao window process to exit, moves the old app into the stage folder and the new one into its place (moving the old one back if that fails), runs `open` on the app, and deletes the stage. Then the server sends the window `SIGTERM`. A check still running at the click leaves that stage alone. The Library and agent configs live outside the app, so the swap leaves them as they were. The new app carries the same team requirement, which is what macOS keys Bao's grants to (see the installer's same-certificate rule above). Running agents keep their `bao-mcp`, which exits once its bundle changes so the agent app starts the new one ([Agent quickstart](agent-quickstart.md)). The next start removes any `.bao-update-*` folder an earlier Bao left.

## Signing

Without a signing secret, the release build signs every part ad-hoc (`BAO_SIGN_IDENTITY=-`). `desktop/packaging/helper-identity.js` then accepts only an ad-hoc `dev.bao.oshelper` helper.

- `npx` and `curl` downloads carry no quarantine mark, so Gatekeeper does not stop an ad-hoc app. A copy downloaded in a browser needs System Settings → Privacy & Security → Open Anyway.
- macOS keys an ad-hoc Bao grant to one build, so Device Control and Data Access does not survive an update. The same holds for Bao's Files & Folders > Google Chrome switch, so an ad-hoc build leaves agents with their own app's switch; a certificate build makes `bao-mcp` answer as Bao ([Files & Folders](permissions.md#files--folders--google-chrome)). Reading the source for a copied profile needs the [Chrome-folder grant](permissions.md#files--folders--google-chrome), not Accessibility. Running Chrome, the default, uses Bao's Device Control and Data Access grant.
- The app still runs `BaoOSHelper permissions-ax` for the Settings label. That reads Device Control and Data Access without a prompt.

To sign with one project certificate, add two repository secrets: `BAO_SIGNING_P12`, a base64 `.p12` of the certificate and key, and `BAO_SIGNING_P12_PASSWORD`. `desktop/packaging/macos/ci-signing.sh` imports it into a temporary keychain and sets `BAO_SIGN_IDENTITY` to its SHA-1. A self-signed certificate like `bao dev signing` also sets `BAO_HELPER_CERT_HASH` to that SHA-1. Every update signed by it keeps Bao's Device Control and Data Access grant. Gatekeeper treats it like an ad-hoc signature.

Apple Developer ID opens from a browser download and keeps the grant across certificate renewal. It needs `BAO_APPLE_TEAM_ID` as well as the `.p12`. `ci-signing.sh` does not pin that helper to the leaf SHA-1. `helper-identity.js` accepts Apple's requirement form, which names the team id:

```
identifier "dev.bao.oshelper" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = TEAMID
```

A quoted team id is accepted too. A self-signed certificate still has to match the leaf hash.

Every executable is signed with the hardened runtime: `bao`, `bao-mcp`, `bao-cli`, `bao-front`, and agent-browser. Bao.app ships no browser; tasks run in the person's installed Google Chrome. The helper and the bundled Node already have it, and the build preserves both signatures. Before sealing Bao.app, `sign-runtime.sh` signs the staged native Node addons and libraries (including `classic-level`, `sharp`, and libvips) inside out, without `--deep`. `bao` gets the JIT entitlements a WebKit window needs (`allow-jit` and `allow-unsigned-executable-memory`) and nothing more. The launchers, agent-browser, and staged native Node dependencies get no extra entitlements. A Developer ID signature also gets a timestamp, which notarization requires. A self-signed certificate cannot timestamp.

When `BAO_NOTARY_KEY_P8` (a base64 `.p8`), `BAO_NOTARY_KEY_ID`, and `BAO_NOTARY_ISSUER_ID` are all set, `notarize-app.sh` zips the app, runs `xcrun notarytool submit --wait` with that App Store Connect API key, then `xcrun stapler staple`, before `make-release-asset.sh`. If any notary secret is missing, that step skips and the release is not notarized. With all three set, it fails before contacting Apple when `BAO_SIGN_IDENTITY` is empty or `-`, or `BAO_APPLE_TEAM_ID` is missing. A release with no signing secret is still ad-hoc.

## Build the release locally

This builds what `mac-release.yml` builds, with an ad-hoc signature. Copy the helper and sign the copy ad-hoc, so the signed helper and its grant stay as they are:

```sh
cp -a desktop/os-helper-macos/BaoOSHelper.app /tmp/BaoOSHelper.app
codesign --force --options runtime --entitlements desktop/os-helper-macos/entitlements.plist \
  --identifier dev.bao.oshelper -s - /tmp/BaoOSHelper.app
BAO_SIGN_IDENTITY=- BAO_HELPER_APP=/tmp/BaoOSHelper.app BAO_DIST=/tmp/bao-dist \
  BAO_BUNDLE_NODE="$(bash desktop/packaging/macos/fetch-node.sh /tmp/bao-node)" \
  bash desktop/packaging/macos/package-app.sh
bash desktop/packaging/macos/make-release-asset.sh /tmp/bao-dist/Bao.app /tmp/bao-release
```

Install it into a temp HOME and a temp Applications folder, never `/Applications`:

```sh
mkdir -p /tmp/bao-home /tmp/bao-apps
env -u CODEX_HOME -u CLAUDE_CONFIG_DIR HOME=/tmp/bao-home \
  node installer/bin/bao-browser.mjs --dir /tmp/bao-apps --release /tmp/bao-release/release.json
```
