# Build Bao on a Mac

This is the contributor rebuild. Users install with the command in the [README](../README.md#install); [Release Bao](release.md) covers that build. The pass on an installed app is [Test Bao on a Mac](mac-test.md).

Do not open the listen address in a browser. The product is the [Bao window](#launch), with no address bar. A second double-click focuses that window. It does not start a second server.

## Launch

Double-click `/Applications/Bao.app` in Finder. No Terminal window, and no `BAO_NODE`.

The native window keeps the title **Bao** but hides the title text and makes the title bar transparent. The page fills the window behind the standard Mac window buttons. Drag the blank top-left sidebar strip to move the window. Double-click that strip to zoom or restore, unless the macOS title-bar double-click setting selects Minimize or Do Nothing. The strip covers the top-left 212 by 52 points, not the full window width. Both browser and native views leave 52 px above the sidebar navigation. At narrow widths, the native window also leaves 52 px above the list header for the window buttons and drag strip.

`bao-main.c` finds Node 24 or newer on its own:

1. `BAO_NODE`, when it is an absolute path to Node 24 or newer. A relative path is ignored. Bao ignores `BAO_NODE` when it answers to macOS for itself, as it does from Finder, so a caller cannot run its own Node under Bao's Files & Folders grant. Without `BAO_NODE`, `Contents/Resources/node/bin/node` when the build bundled one.
2. `/opt/homebrew/bin/node`, then `/usr/local/bin/node`. Then the keg-only prefixes `/opt/homebrew/opt/node@24/bin/node` and `/usr/local/opt/node@24/bin/node`, because `brew install node@24` does not link `node` into `bin`.
3. The newest Node 24 or newer under `~/.local/share/mise/installs/node/*/bin/node`, then `~/.nvm/versions/node/*/bin/node`, then `~/.volta/tools/image/node/*/bin/node`, then `~/.volta/bin/node`.
4. One login shell: `$SHELL -lc 'command -v node'`. Finder often leaves `SHELL` unset, so the fallback is `/bin/zsh`, then `/bin/bash`. An alias is ignored. The shell is not asked when an earlier path already works.

Bao.app's icon is `desktop/packaging/macos/AppIcon.icns`, named by `CFBundleIconFile` in `Info.plist`. After a change to `assets/icon.svg`, run `npm run icons:mac` on a Mac to remake it.

By default Node is not copied into the app. Set `BAO_BUNDLE_NODE` to a nodejs.org `node` binary (24 or newer) to copy it to `Contents/Resources/node/bin/node`; it keeps its own Developer ID signature, and the [release build](release.md) uses it. `codesign --deep` on `Bao.app` would change the helper CDHash and drop the grant. Leave the helper's signature alone.

If `/Applications/Google Chrome.app` is missing, Bao shows a native alert, "Bao needs Google Chrome", and quits: every task runs in the person's Google Chrome, and Bao.app ships no browser. If Node 24 is not found, Bao shows a native alert that says to install it. If the server never accepts a connection, Bao shows an alert and does not open the window. Opening Bao starts no Chrome or Chromium process. Its UI runs in a native `WKWebView` owned by Bao.app. Closing the window keeps Bao open; clicking its Dock icon reopens that window. Quit Bao stops the local server. Clicked external HTTP and HTTPS links open in the default browser; `mailto` links open in the default mail app. Clicked `x-apple.systempreferences` links open System Settings. Redirects and scripts cannot open another app.

The default home is `~/Library/Application Support/bao`. Do not delete it. The default port is `4787`. Leave `BAO_HOME` and `BAO_PORT` unset for the installed app.

After a crash or Force Quit, the next launch stops an orphaned server only when it belongs to the current user and matches this app's Node executable, runtime directory, home, port, and `serve` arguments. An unrelated listener stays untouched. If Bao cannot recover the port, it shows “Bao's local port is in use.” Quit the process using that port, then open Bao again.

## Prerequisites

Install these before `package-app.sh`. Node is for the build. Finder finds that same Node later.

### Node 24 or newer

`package.json` asks for Node `>=24`.

```sh
node -v
command -v node
```

`node -v` prints `v24` or a higher major. `command -v node` prints an absolute path. If the version starts with `v22` or lower, install Node 24 before `npm install`. On an older Node, `npm install` prints `EBADENGINE`.

Homebrew on Apple silicon:

```sh
brew install node@24
```

`$(brew --prefix node@24)/bin/node -v` prints `v24` or higher.

### Google Chrome

Install Chrome from [https://www.google.com/chrome/](https://www.google.com/chrome/) if it is not already in `/Applications`.

```sh
/bin/ls -d "/Applications/Google Chrome.app"
```

The command prints `/Applications/Google Chrome.app`. Use `/bin/ls`. A shell `ls` can be an alias.

Chrome is for tasks, not the [product window](#launch). Owned capture and replay choose their browser through `resolveNormalChrome` in `desktop/src/launch.ts`, as [Select the driver](extension.md#select-the-driver) describes. The [`agent_browser` pass-through](agent-browser-engine.md#direct-mcp-commands) has separate browser choices and profile lifecycles. The older daily live-driver attach path is retired.

### Xcode Command Line Tools

The helper and the app need `clang`, `codesign`, and `hdiutil`. `Bao.dmg` also needs `swift` and `/usr/bin/python3`, which `make-dmg.sh` uses to install dmgbuild into `~/Library/Caches/bao-build` on its first run.

```sh
xcode-select -p
xcrun --find clang
xcrun --find codesign
xcrun --find hdiutil
```

Run `xcode-select --install` only when `xcode-select -p` fails. When the tools are already present, `--install` can raise the system install dialog anyway.

`xcode-select -p` prints `/Library/Developer/CommandLineTools` or an Xcode.app path. The three `xcrun --find` lines print absolute paths.

### Rust, for a helper rebuild

`desktop/os-helper-macos/package-app.sh` runs cargo from `~/dev/bao-mac-toolchain/cargo` unless `CARGO_HOME` is already set. Skip the installer when `"$HOME/dev/bao-mac-toolchain/cargo/bin/cargo" --version` already prints `cargo 1.`. A Mac that already has the helper grant follows [Rebuild with an existing grant](#rebuild-with-an-existing-grant), which explains when the helper can be reused. A machine without that signed helper uses [Fresh setup](#fresh-setup).

```sh
mkdir -p "$HOME/dev/bao-mac-toolchain"
export RUSTUP_HOME="$HOME/dev/bao-mac-toolchain/rustup"
export CARGO_HOME="$HOME/dev/bao-mac-toolchain/cargo"
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --default-toolchain stable
"$CARGO_HOME/bin/cargo" --version
```

`cargo --version` prints `cargo 1.` followed by a version. `--no-modify-path` does not edit the shell rc file.

### Signing identity `bao dev signing`

Both package scripts sign with `BAO_SIGN_IDENTITY`, which defaults to the login-keychain certificate `bao dev signing`. Keep that certificate. The grant follows it plus the bundle id. A new self-signed certificate is a different app, and the grant does not follow it. Device Control and Data Access follows Bao (`dev.bao.desktop`); [Device Control and Data Access](permissions.md#device-control-and-data-access) owns that check. Developer ID renewal follows the team requirement in [Release Bao](release.md#signing). `BAO_SIGN_IDENTITY=-` signs ad-hoc, as a release without a signing secret does; [Release Bao](release.md#signing) explains what that costs.

```sh
security find-certificate -c 'bao dev signing' >/dev/null && echo 'certificate present'
security find-identity -v -p codesigning | grep -F 'bao dev signing' || true
```

If the certificate is present, skip the `openssl` block. `find-identity -p codesigning` can print nothing while that certificate is in the login keychain and `codesign --sign "bao dev signing"` still works. Do not create a second certificate with the same common name.

If the certificate is absent:

```sh
WORKDIR=$(mktemp -d)
openssl req -new -newkey rsa:2048 -x509 -days 3650 -nodes \
  -subj "/CN=bao dev signing" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -keyout "$WORKDIR/key.pem" -out "$WORKDIR/cert.pem"
openssl pkcs12 -export -inkey "$WORKDIR/key.pem" -in "$WORKDIR/cert.pem" \
  -out "$WORKDIR/bao.p12" -name "bao dev signing" -passout pass:
security import "$WORKDIR/bao.p12" -P "" -T /usr/bin/codesign -f pkcs12
rm -rf "$WORKDIR"
```

`security find-certificate -c 'bao dev signing'` succeeds. `find-identity -p codesigning` may still print nothing. There is no notarization step.

### This checkout

Package the checkout you have. `v1/desktop` is the integration branch when that is the branch you mean to ship. Do not switch to it if you are already on the branch you are packaging.

```sh
git rev-parse --abbrev-ref HEAD
git status -sb
```

`git rev-parse` prints the branch name. `git status -sb` prints that branch and a clean or dirty worktree.

To clone for the first time, check out the branch you intend to package.

```sh
git clone https://github.com/aaalexliu/bao-browser.git
cd bao-browser
git checkout v1/desktop
```

Replace `v1/desktop` with the branch you are packaging.

## Fresh setup

Use this when `desktop/os-helper-macos/BaoOSHelper.app` is missing, or when `codesign -dvvv` does not show identifier `dev.bao.oshelper` signed by `bao dev signing`. The helper is gitignored. Packaging stops if it is missing.

The helper script signs bundle id `dev.bao.oshelper` with `BAO_SIGN_IDENTITY`. Do not pass `--deep` to `codesign`. Do not sign the helper ad-hoc, and do not drop a raw executable in place of the `.app`.

```sh
npm install
export BAO_SIGN_IDENTITY="${BAO_SIGN_IDENTITY:-bao dev signing}"
bash desktop/os-helper-macos/package-app.sh
bash desktop/packaging/macos/package-app.sh
file desktop/packaging/macos/dist/Bao.app/Contents/MacOS/bao
```

`npm install` finishes before the desktop script runs `tsc`. The helper script prints a `codesign` verify. Packaging checks the helper before compiling or signing, as described in [Rebuild with an existing grant](#rebuild-with-an-existing-grant), then copies it into `Bao.app` without signing it again.

The desktop script stages Playwright, `classic-level`, `diff`, `jsonc-parser`, `toml-eslint-parser`, and `sharp`, as listed in `desktop/packaging/runtime-packages.json`. It reads those six versions from `package-lock.json` and runs `npm install`. That install resolves transitive versions from the registry. It is not `npm ci`. A version match on the day of the build is not a lockfile install of the transitive tree. The staged tree includes the native binary for this Mac. The script compiles `extension/src/host-grant.ts` to `Contents/Resources/extension/src/host-grant.js`. It builds the window script to `Contents/Resources/bao/src/app/app.js`, so launch does not need the TypeScript sources or esbuild. It copies `desktop/src/library-home.cjs` and `desktop/src/print-home.cjs` to `Contents/Resources/bao/src`, next to the compiled server. The launcher runs that `print-home.cjs` to pick the library, and staging fails unless it prints `ok`. It copies the unpacked extension to `Contents/Resources/extension/dist`. To check staged module resolution, it copies `bao`, `extension`, `src`, `web`, and `shared` to a temp directory outside the checkout, unsets `NODE_PATH` and `NODE_OPTIONS`, points `HOME` at an empty temp directory, and requires `./src/app/server.js`, `playwright`, and `classic-level`. Each resolved file must realpath inside that copy. A module that exists only in the repo, on `NODE_PATH`, in `$HOME/.node_modules`, or through a symlink to another directory does not pass. The same check runs at the end of staging, so a missing `classic-level` cannot load the repo copy. The `extension`, `src`, `web`, and `shared` copies are there so the server require can see `host-grant`, the shared secret sanitizer, and the other relative modules. A module that a staged package lists under `optionalDependencies` and that the copy lacks fails to load during the check, as it does in the installed app, even when the repo or `NODE_PATH` has it. The check then prints `require-staged: optional <name> is not staged; the app loads without it`. On macOS that is Playwright's `fsevents`: the registry entry for `fsevents@2.3.2` runs `node-gyp rebuild`, the package ships no `binding.gyp`, and the staged `npm install` drops it. Playwright catches the failed require and falls back to `fs.watch`.

`stage-runtime.sh` also runs `desktop/packaging/stage-agent-browser.mjs`. The version, archive URL, archive checksum, and platform executable checksums come from [`agent-browser-pin.json`](../desktop/packaging/agent-browser-pin.json). Staging checks both hashes, sets the executable bit, and copies the native binary, license, skill data, upstream package metadata, and pin into `Contents/Resources/agent-browser`. It fails on a checksum mismatch or an unpinned platform. `BAO_AGENT_BROWSER_ARCHIVE` can name a local archive instead of downloading it; the same checks still apply. The Mac package signs and verifies the staged executable as `dev.bao.agent-browser` with `BAO_SIGN_IDENTITY`.

It compiles `bao-main.c`, `bao-launch.c`, `bao-window.m`, and `bao-notify.m` into `Bao.app` (`dev.bao.desktop`), linked with AppKit and WebKit. `bao-window.m` owns the native window, navigation policy, file and JavaScript panels, menus, and server shutdown. WebKit stores UI preferences under Bao's own bundle identity; workflow JSON and runs stay in the same Library. `build-mcp-launcher.sh` compiles `bao-mcp.c` and `bao-launch.c` into `Contents/MacOS/bao-mcp`, the agents' MCP entry ([Agent quickstart](agent-quickstart.md#mcp)). It also compiles `bao-front.m` into `Contents/MacOS/bao-front`, which the copy owner handoff uses to activate that copy's browser process ([Keep Bao's Chrome behind](agent-browser-engine.md#keep-baos-chrome-behind)). Before `bao-mcp` and `Bao.app` are signed, `prove-mcp-launcher.mjs` starts that launcher with no `node` on `PATH` and a temp `HOME` that holds only the test library the proof plants. It checks one MCP exchange: the `bao` server, its tools, a search that reads the app's library and not a `.bao-mcp` library in the caller's directory, and a live tool that says to open the app. The launcher is then signed on its own as `dev.bao.mcp`, and `bao-front` as `dev.bao.front`, then `Bao.app` is signed. Before creating `Bao.dmg`, `prove-apple-events.mjs` checks that the built app's `Contents/Info.plist` has a non-empty string for `NSAppleEventsUsageDescription`. This check does not request or verify an Automation grant. The script writes `Bao.dmg` and `bao.mcpb` beside the app. [Add Bao to a desktop app](desktop-mcp-install.md#build-the-claude-desktop-extension) describes the manifest, Node requirement, and official MCPB validation commands.

- `npm install` ends without `EBADENGINE`.
- The desktop script prints `MCP_LAUNCHER ok`, `APPLE_EVENTS ok`, and then `WROTE` lines for `Bao.app`, `Bao.dmg`, and `bao.mcpb`.
- `file` prints `Mach-O 64-bit executable arm64` for `Contents/MacOS/bao`.
- `codesign -dvvv` on the nested helper prints `Identifier=dev.bao.oshelper` and `Authority=bao dev signing`.

## Rebuild with an existing grant

Use this when this Mac already has the helper grant. Reuse the signed helper only when its commands match this Bao and it does not disclaim when Bao starts it. This Bao needs that rebuilt BaoOSHelper. A helper copied from an older install disclaims, and Bao rejects its permissions report. If its source has changed, rebuild it with `desktop/os-helper-macos/package-app.sh` and the existing `bao dev signing` identity before packaging. That script includes the Automation entitlement from `desktop/os-helper-macos/entitlements.plist`. Do not pass `--deep` to `codesign` or replace the helper with an ad-hoc signature or a raw binary. Keep the signing identity described under [Signing identity](#signing-identity-bao-dev-signing); release identities follow [Release Bao](release.md#signing). An old helper answers `unknown command`, or a permissions report whose responsible process is not `Bao.app/Contents/MacOS/bao`; Bao then says `BaoOSHelper is older than this Bao; rebuild it`.

```sh
npm install
export BAO_SIGN_IDENTITY="${BAO_SIGN_IDENTITY:-bao dev signing}"
bash desktop/packaging/macos/package-app.sh
file desktop/packaging/macos/dist/Bao.app/Contents/MacOS/bao
```

The desktop script reads `desktop/os-helper-macos/BaoOSHelper.app` (or `BAO_HELPER_APP` when set) and exits before it compiles or signs if any of these are true.

- The path is missing.
- The path is not an app bundle with `Contents/MacOS/BaoOSHelper`.
- `codesign --verify --strict` fails.
- The identifier is not `dev.bao.oshelper`.
- The signature does not match the build mode: a certificate build rejects an ad-hoc helper, and `BAO_SIGN_IDENTITY=-` requires one.
- The certificate name selector does not match the first `Authority` line. For a self-signed build, a hash selector must match `BAO_HELPER_CERT_HASH` instead.
- The self-signed helper's designated requirement is not exactly `identifier "dev.bao.oshelper" and certificate leaf = H"a522e15d431a2f36ace451dd575a02e9e877fbd1"`. To use a new self-signed certificate, set `BAO_HELPER_CERT_HASH` to its SHA-1: 40 hex digits, with optional colons. Developer ID builds use the team requirement in [Release Bao](release.md#signing), not this leaf pin.

`codesign -dvvv` prints a CDHash. Rebuilding the helper changes it. The CDHash is not the acceptance check.

Inspect the helper you are about to nest:

```sh
codesign --verify --strict --verbose=2 desktop/os-helper-macos/BaoOSHelper.app
codesign -dvvv desktop/os-helper-macos/BaoOSHelper.app
codesign -d -r- desktop/os-helper-macos/BaoOSHelper.app
```

Compare the identifier, Authority, and designated requirement against the checks above.

## Install or update

Quit Bao from the Dock. Replacing the app does not remove the library.

```sh
rm -rf /Applications/Bao.app
cp -a desktop/packaging/macos/dist/Bao.app /Applications/Bao.app
codesign --verify --strict --verbose=2 /Applications/Bao.app
codesign --verify --strict --verbose=2 /Applications/Bao.app/Contents/Resources/BaoOSHelper.app
codesign -dvvv /Applications/Bao.app/Contents/Resources/BaoOSHelper.app
open /Applications/Bao.app
```

Do not delete `~/Library/Application Support/bao`. Do not run `codesign --deep` on `Bao.app`. A local build has no `com.apple.quarantine` attribute, so Finder Open does not show the Gatekeeper sheets. A downloaded copy does. Those sheets are macOS.

Quit Bao from the Dock and open `/Applications/Bao.app` again. A second open focuses the window. It does not start a second server. Check helper presence in Settings against [Which grant each job needs](permissions.md#which-grant-each-job-needs).

## Logs

Bao does not write a launch log. Finder does not keep the server stdout. The server prints one line, `bao <port> home <home>`, when a terminal is attached.

An import appends a line to `~/Library/Application Support/bao/audit/import-login.jsonl`. That directory is the library. Do not delete it to clear a log.

## Roll back

Keep the previous `Bao.app` or `Bao.dmg`. Quit Bao from the Dock. Replace `/Applications/Bao.app` with that copy. Leave `~/Library/Application Support/bao` in place. Open the restored app from Finder.

```sh
rm -rf /Applications/Bao.app
cp -a /path/to/previous/Bao.app /Applications/Bao.app
codesign --verify --strict --verbose=2 /Applications/Bao.app/Contents/Resources/BaoOSHelper.app
open /Applications/Bao.app
```

The nested helper in the restored app must still be the signed `dev.bao.oshelper` bundle. Do not copy an ad-hoc helper or a raw executable into it.

## Permissions

[What Bao asks permission for](permissions.md) owns the optional feature requirements and status-check policy.

Quit Bao from the Dock and open it from Finder again. No new privacy sheet. Check helper presence in Settings. Do not grant permissions to make this check pass. See [Which grant each job needs](permissions.md#which-grant-each-job-needs) for the helper label and API capability contract.

An agent can check the local server. This is not a page to open:

```sh
curl -s "http://127.0.0.1:4787/api/state"
```

Interpret `helper` using [Which grant each job needs](permissions.md#which-grant-each-job-needs), not as a native-feature readiness check. `curl -s "http://127.0.0.1:4787/api/pids"` prints JSON whose `helper` path ends in `Bao.app/Contents/Resources/BaoOSHelper.app`.

## Behavior a rebuild must keep

The Capture field defaults to `/fixture`. The owned browser opens that page on this server. The product window does not show the listen address. Stop saves the page URL at stop time. The fixture's Log in button moves to `/secure`, and this server serves the fixture there too.

A chooser and a Finder drop each add a `file` input. The password value stays in the local Library for replay. The absolute path of the file is absent. The trail says `Typed values are saved in the local Library for replay.` The drag has to be a real file drop. A scripted pointer move does not start an `NSDraggingSession`. Do not rebuild the helper to record one.

Replay sets a file input with `DOM.setFileInputFiles`, and a drop zone with a synthetic `DataTransfer`. Run again after moving the replay window. The next run reuses that window. Chrome for Testing is moved with CDP `Browser.setWindowBounds`. The helper is also tried with the replay pid. A size row can stay `n/a-harness` when `AXSize` is rejected (`-25200`). A step failure counts only after the requested bounds landed.

On macOS, the optional native-window recorder can save an ordinary browser replay to `videos/<runId>.webm` only with explicit `BAO_REPLAY_VIDEO=1`, `BAO_HEADED=1`, a `BaoWindowVideo.app`, a passing Screen Recording probe, and ffmpeg. The picture is that replay's window: a ScreenCaptureKit filter (`SCContentFilter`, desktop-independent window), not a display crop. Without the opt-in, Bao does not probe Screen Recording or start this recorder. Pass-through command recording uses the separate [CDP evidence path](agent-browser-engine.md#evidence). Supported single-page pass-through tasks save replayable workflows when the session ends; other tasks stay capture-only with a reason.

A `login` step without a supplied or saved password waits under the [saved-file replay rules](permissions.md#secret-text-in-saved-files). In that handoff, replay does not type the password or press Log in. The bar says to sign in in the Bao window. `Bao.app` posts that sentence with `UNUserNotificationCenter` (category `bao.act`). The Dock badge is `!`. `osascript` is not used, and BaoOSHelper does not post the notification.

A confirm step uses the same bar. Replay does not press the site button. Place order and Reserve are that pause.

Settings → Runs and heals → When a page changes defaults to **Heal it**. Check Settings → AI help for the active model. `BAO_HEAL_FIXTURE=1` is a local stand-in (`bao-heal-fixture`). Do not cause a miss while Model reads **cursor account**.

A date field is stored as a relative input. `+14d` replays as that day. A download step saves under the run directory. An `open` step can hand the file to Preview. A bot check pauses the run before any heal. The status is **needs you**. Model calls stay at 0.
