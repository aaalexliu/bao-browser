# Testing Bao

[README](../README.md) is the product entry point. The old standalone root
extension and its test tools are retired. `npm test`, `test/all.mjs`,
`test/run.mjs`, and the old live-site scripts are no longer entry points.
The native-messaging extension in `extension/` is still bundled in Bao.app.

## Choose the PR checks

Every PR runs static gates and the tests in
[`test/essential.json`](../test/essential.json). The full suite runs only when
asked, by the `full-suite` PR label or through manual dispatch. It has no
schedule and is not a required check. The label starts it at once and keeps it
running on later pushes while the label remains. It runs `desktop/test/unit`:
`agent_browser`, Running Chrome, the run record, the receipt, Chrome profiles,
install, and the app shell. It stages the pinned agent-browser and sets
`AGENT_BROWSER_PROXY_BINARY`, so the native pass-through tests run there
instead of skipping.

The label also starts `full-suite-mac`, which runs the tests that need macOS on
GitHub's `macos-15-intel` machine. They skip on Linux. The job takes every file
in `desktop/test/unit` that skips a test off macOS, so a new Mac-only test runs
there with no list to update.
[Desktop tests](../desktop/test/README.md#required-local-fixtures) says how to
write that skip. The job needs no macOS permission, installed Google Chrome or
sign-in.

The machine is an Intel Mac because GitHub is
[short of Apple silicon ones](https://github.com/orgs/community/discussions/211885)
until about February 2027. When GitHub has no free Mac, the job ends after 15
minutes as cancelled, with "The job was not acquired by Runner" on the run page.
That is not a test failure: run `gh run rerun <run id> --failed`.

Add `full-suite` when a change touches shared runtime, engines, live-browser
behavior, packaging, or test infrastructure that the essential set does not
cover, such as the Library store, the app server, or the MCP server, and when it
touches what a Mac-only test covers. Skip it
when the essential set fully covers the change. Always state the choice and
reason in the PR body.

```sh
gh-axi pr edit <number> --add-label full-suite
gh-axi workflow run guardrails.yml --ref <branch>
```

The full suite is hermetic. It never runs public-site tests or billable model
evals. Read the actual result; an essential pass is not a full-suite pass.
[Selection evidence](ci-test-selection.md) records the retired suites and their
last measured times.

## Run focused local checks

`npm ci` installs the root lockfile.

```sh
npm ci
npx playwright install chromium
npm run check:static
npm run build:desktop
npm run build:extension
node scripts/run-node-test.mjs test/essential-manifest.test.mjs
npm run test:guardrails
```

Use `scripts/test-essential.mjs <group>` for one essential group after building.
It runs each file once: a file that fails once fails the group. Fix a flaky
essential test in its own PR rather than retrying it.
For exact desktop test files, name them:

```sh
npm run test:focused -- mcp.test.js run-view.test.js
```

It builds `desktop/dist` first, so an edited file never runs stale, then runs
only the named files from `desktop/test/unit` through `desktop/test/run-v1.mjs`
with the lane's environment, timeout, `--test-force-exit` and retry. A name may
end in `.js` or `.ts`.
With no name it refuses to run. Pass Node test flags in `--flag=value` form,
such as `--test-name-pattern=login`.

## Run broader checks remotely

CI runs the full suite, through the `full-suite` label. Read that run on the PR's
head; do not run the full suite on the shared Mac. Live browser checks run
through `node desktop/test/run-live.mjs` after `npm run build:desktop`.

[Desktop test guidance](../desktop/test/README.md) owns the hermetic/live lane
rules, media isolation, concurrency, and stale-output checks. Tests use temp
homes, Libraries, native-host config, and profiles. Never use the owner's Chrome
profile or Library. `BAO_HOME` alone does not isolate native-messaging writes;
set a temp `HOME` too. A temp `HOME` does not move Chrome's profile folder:
`laneChildEnv` points `BAO_CHROME_USER_DATA` at a fixture. Keep model keys unset.

## Measure a Snapshot page

Trace's Snapshot view asks `GET /api/runs/<run>/steps/<step>/after.html`, and
the app builds that page from the step's MHTML archive on the server's one
thread. `scripts/snapshot-page-bench.mjs` stores a made-up archive in a
throwaway Library, starts the app server, and times that request from a second
thread. It measures the build in the current folder, so run
`npm run build:desktop` first.

```sh
node scripts/snapshot-page-bench.mjs many-files
node scripts/snapshot-page-bench.mjs one-file
```

`many-files` is a 9 MB archive of a 4.4 MB page with 546 files: 494 stylesheets,
29 pictures and 23 frames. `one-file` is a 12 MB page with one picture. Each
prints the time to the last byte of the page and the longest wait of a
`GET /api/state` sent while the page request was open, for the first request
and then over 5 more, with a hash of the page. A number as the second argument changes
the 5.

## Verify the desktop extension and package

Build with `npm run build:extension`. `install-extension.sh` stages
`extension/dist` by default; set `BAO_EXTENSION_DIR` to a temp directory for
checks. Load that directory unpacked in a fresh Playwright Chromium profile,
not a daily Chrome profile. Confirm its service worker and popup load without
JavaScript errors. Native-host connectivity needs its own temp config and is
not proven just by an unpacked load.

`npm run package:mac` must also pass for packaging changes. Follow
[Rebuild with an existing grant](mac-build.md#rebuild-with-an-existing-grant) and inspect the bundled
`Bao.app/Contents/Resources/extension/dist/manifest.json`. Do not install the
test build over `/Applications/Bao.app` or change system permissions.
