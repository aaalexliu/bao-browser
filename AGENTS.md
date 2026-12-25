# Work in this checkout

This file is the rule for the whole checkout.

## Search this tree

Search this checkout only, unless the person who asked authorizes a wider search. Skip `.git`, `.toolchain`, dependency directories such as `node_modules`, and generated output such as `dist` and `out`.

## Load skills by name

Load an applicable skill by its name through the harness. pstack skills come from the harness's own install (pstack-pi in Pi); this repo keeps no copy.

Use architect before a big shape decision, arena when one attempt would lock in the wrong design, and principle-prove-it-works before calling a spike done.

## Run the checks that match the change

Run one root `npm ci` in every new worktree, detached and throwaway ones included. It installs `node_modules` in about 10 seconds. Do not link `node_modules` from another checkout.

`npm run typecheck` runs two passes: `typecheck:desktop` (including shared code) and `typecheck:extension`.

On the Mac, run `.agents/verify` and the test files you work on. Give `.agents/verify` a command of its own with a time limit of at least 30 minutes: it takes about a minute on an idle Mac and more than 10 when other agents are running, and a run that dies at its limit starts again from nothing. It runs every static gate, so do not run `npm run check:static` or `npm run test:guardrails` beside it. `npm run test:focused -- <file> ...` compiles with `tsc -p tsconfig.desktop.json`, then `desktop/test/run-v1.mjs` runs only the named files from `desktop/test/unit`. A non-zero exit fails this pass. The runner drops `CI`, the vendor model keys, and every inherited name that starts with `BAO` except `BAO_TEST_TIME_SCALE`. Do not run a compiled test with bare `node --test`: only this runner pins the test browser, drops those names and loads the guard that keeps a test off the daily Chrome. To run one test of a file, add `--test-name-pattern=<text>` after the file name. The tests that drive the native `agent-browser` skip unless `AGENT_BROWSER_PROXY_BINARY` names the pinned binary: stage it with `node desktop/packaging/stage-agent-browser.mjs "$PWD/.toolchain/agent-browser"` and set the variable to `$PWD/.toolchain/agent-browser/agent-browser`. Do not use the copy inside an installed Bao.app or one on `PATH`, which may be another version. The suite does not request public hosts. Tests that may reach public hosts are in `desktop/test/live`. They run only through `desktop/test/run-live.mjs`, which sets `BAO_LIVE_TESTS=1`. `desktop/test/README.md` describes both runners.

CI runs the rest. Every PR gets the static gates and the tests in `test/essential.json`. The `full-suite` label runs all of `desktop/test/unit` on Linux, and the files that skip a test off macOS on a GitHub Mac. Read that run on the PR's head; do not run the full suite on the Mac. `docs/TESTING.md` says when to add the label. The PR checks without the label run on Linux, where tests that need macOS skip, so add it when you change what those tests cover.

The old root extension and `npm test` entry point are retired. Current test commands are in `docs/TESTING.md`.

Build an installed Mac app from `docs/mac-build.md`. The short human pass is `docs/mac-test.md`. Do not lengthen that card. The `agent_browser` pass-through defaults to the owner's running Chrome; explicit `browser: "bao"` uses a lasting Bao profile with no Mac privacy grants. `docs/agent-browser-engine.md` owns browser selection. `browser: "current"` uses Bao's Device Control and Data Access grant to drive running Chrome; it needs neither Automation nor Screen Recording. The engineering pass is `docs/agent-acceptance.md`. Record helper permission bits when testing a helper feature or the current-Chrome route; copy-route proof needs no grants. Permission switches are in `docs/permissions.md`. Extension install is in `docs/extension.md`. Live Chrome notes are in `docs/cdp-live-chrome.md`.

`desktop/packaging/macos/package-app.sh` runs `desktop/packaging/helper-identity.js` on `desktop/os-helper-macos/BaoOSHelper.app`, or on `BAO_HELPER_APP` when that is set. The script exits before it compiles or signs when the helper is missing, not `dev.bao.oshelper`, has no `BaoRunsUnderBao` key in its `Info.plist` (a build that disclaims), or does not match the build's signing: a self-signed certificate build needs a helper signed by that certificate (the pinned `bao dev signing` hash, or `BAO_HELPER_CERT_HASH`), a Developer ID build needs a helper whose designated requirement names `BAO_APPLE_TEAM_ID`, and an ad-hoc build (`BAO_SIGN_IDENTITY=-`) needs an ad-hoc helper. The helper is gitignored, so a fresh worktree has none. This Bao needs a rebuilt BaoOSHelper that does not disclaim when Bao starts it. Bao starts the helper under a Bao process that answers for itself, so macOS checks Bao. Do not copy the helper out of an installed app: a helper built before the `BaoRunsUnderBao` key has none, so `package-app.sh` refuses it. The script checks the designated requirement, not a CDHash.

## Keep tests off a daily profile

A test uses a throwaway Bao home, a throwaway Chrome profile, and a throwaway native-host config. Unit tests create that home with `mkdtemp`. `desktop/test/run-v1.mjs` sets `BAO_TEST_BROWSER` to Playwright's Chromium and stops when that binary is missing. Run `npx playwright install chromium` to get it. While `BAO_TEST_BROWSER` is set, every owned launch in `desktop/src/chrome/launch.ts` starts that binary with `--use-mock-keychain` and `--password-store=basic`, so the suite does not open the installed Google Chrome or the login keychain. `desktop/src/chrome/launch.ts` refuses a browser whose user-data directory is the daily Chrome profile. `assertNotDailyChrome` in `desktop/src/chrome/profile.ts` compares `path.resolve` and does not follow symlinks. Do not pass a link to the daily profile directory.

Use `agent_browser` for agent Chrome control. Tests must pass a synthetic `BAO_AGENT_BROWSER_PROFILE_ROOT`; never point it at a daily profile. Saved-workflow replay was removed; `docs/replay-removed.md` says where the old code is.

`bao serve` writes `com.bao.desktop.json` under the real home's Chrome NativeMessagingHosts directories. `defaultConfigHome` in `desktop/src/extension/install-host.ts` returns `homedir()`. `BAO_HOME` does not move that write. The write replaces the installed app's manifest. On a Mac with Bao.app installed, run a checkout `bao serve` only when asked. Then quit it and reopen Bao from Finder.

## Use the signed helper

The helper is the signed app BaoOSHelper. Its bundle id is `dev.bao.oshelper`, from `desktop/os-helper-macos/Info.plist`. The installed copy is `/Applications/Bao.app/Contents/Resources/BaoOSHelper.app`. `helperApp` in `desktop/src/cdp-live/ax.ts` ignores a missing `BAO_OS_HELPER` and a value that is not an existing `.app`. It then uses the installed helper. An existing `.app` path is used with no signature check. The signer for the grant is `bao dev signing`, from `docs/mac-build.md`.

Do not rebuild BaoOSHelper unless the task explicitly authorizes it. When it does, re-sign only with the existing `bao dev signing` identity so the designated requirement and the existing grants survive. Do not pass `--deep` to `codesign`. Do not reset its privacy permissions. Do not grant Device Control and Data Access or Screen Recording to see whether a different failure goes away.

`remoteDebuggingBlock` in `desktop/src/mac/helper-capabilities.ts` stops the helper's remote-debugging toggle when the helper asked for a permission prompt or Device Control and Data Access is off. Screen Recording does not stop it. Bao-profile and copied-profile pass-through do not call this helper path. `chromeHelper` in `desktop/src/cdp-live/ax.ts` refuses the helper's `shot` command, so that Chrome wrapper never uses Screen Recording. Window capture and the MCP driver (`bao mcp-ax`) still need Screen Recording. `helper available` reports helper presence, not permission readiness. Optional grants do not affect the label, and app status does not check Automation. `capabilityReport` in `desktop/src/mac/helper-capabilities.ts` sets that label.

## Do not bill a model from a test

Leave `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, and `CURSOR_API_KEY` unset. `desktop/test/run-v1.mjs` and `desktop/test/run-live.mjs` drop them for the suites they spawn. Bao itself calls no model.

## Leave no step for the owner

Bao does each step itself; when it cannot, that is a product bug. A fix that ends with the owner reloading, restarting or clicking something is not done: file the root-cause ticket at once, link it, and keep the ticket open. Example: [ALE-833](https://linear.app/aaalexliu/issue/ALE-833) shipped a card that told the owner to reload Claude after each Bao update; [ALE-840](https://linear.app/aaalexliu/issue/ALE-840) removed the cause.

## Show the running app

A UI change needs before and after evidence from the running app: the Runs place, a run's receipt, or Settings, on a throwaway Library.

A test on a real site does not make a write that cannot be undone. Bao does not block final clicks in `agent_browser`; the test must stay within the owner's explicit authorization. The pass-through records raw commands, results, and page screenshots locally, without credential redaction. Do not send real credentials to a fixture run.
