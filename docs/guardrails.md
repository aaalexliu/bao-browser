# Stop new drift

The `Guardrails / guardrails` GitHub check runs on pull requests and pushes to
`main`, on Linux with Node from `.nvmrc`. Make this check required in the branch
rules. A workflow alone cannot turn on branch protection.

Run the checks locally with the commands below. The
[PR workflow](../.github/workflows/guardrails-pr.yml) owns the blocking invocation.
The [full workflow](../.github/workflows/guardrails.yml) runs all desktop tests
without test-name exclusions, only with the `full-suite` PR label or manual
dispatch. It has no nightly schedule and is not a required check.
[Testing guidance](TESTING.md#choose-the-pr-checks) explains when to opt in.
Always state that choice and its reason in the PR body. The full workflow runs
desktop tests only. The old root-extension build, 21 serial suites, and
legacy essential group are retired. The desktop native-messaging extension and
its tests remain. [Retirement evidence](ci-test-selection.md#legacy-extension-retirement)
lists the deleted suites, timings, and behavior.

```sh
npm ci
npm run check:static
npm run test:guardrails
node scripts/run-node-test.mjs test/essential-manifest.test.mjs
npx playwright install chromium
npm run build:desktop
# Run one group from test/essential.json, with an isolated HOME:
( export HOME="$(mktemp -d)"; trap 'rm -rf "$HOME"' EXIT
  node scripts/test-essential.mjs <group> )
# Opt in to the full remote check when the change needs it:
gh-axi pr edit <number> --add-label full-suite
```

`check:static` runs the baseline budget check, both TypeScript checks, typed
ESLint, the import gate, the code structure check, and Knip. It never starts Bao or a browser. Run `npm ci`
first; the static checks need its packages.

`npm run hooks:enable` turns on two hooks. `pre-commit` runs
[gitleaks](https://github.com/gitleaks/gitleaks) on the staged changes and
refuses a commit that holds a secret, or any commit while `gitleaks` is not
installed. `pre-push` runs `check:static`. Hooks are bypassable; CI is the gate.

The PR check keeps typecheck, typed lint, architecture, baseline budgets, and
all guardrail self-tests. [Coverage and selection evidence](ci-test-selection.md)
records each test file's measured yield and the opt-in-only inventory.
Independent static gates and essential groups run in
parallel. The `guardrails` job fails unless every gate and group passes, so the
required check name stays unchanged.

[`test/essential.json`](../test/essential.json) is the only essential-test set.
It gives each group a reason, lists its test files, and names selected tests when
a large mixed file contains both safety cases and slower feature cases. A
manifest self-test rejects missing files, stale test names, and overlapping
selections. The full workflow always runs the full source inventory. Tests for retired
features leave both the source inventory and the manifest. The retired live
driver's tests are listed in [selection evidence](ci-test-selection.md). The
pass-through keeps sign-in and bot-wall handoffs and redirect coverage; it has
no final-click guard.

Both workflows cache npm downloads and the lockfile-pinned Playwright Chromium.
Ubuntu 24.04 already has Chromium's system libraries, so the essential groups
skip apt browser setup. The optional full check keeps main's canonical
`playwright install --with-deps chromium`, including its extra fonts, so full
suite layout tests retain their original environment. Only groups that declare
`ffmpeg` in the manifest set up video tools. The core group contains video privacy checks, which need them. The experian
group needs them for the Running Chrome host-stop video cases. Both workflows use the shared
[CI video-tools action](../.github/actions/setup-ffmpeg/action.yml), with a pinned
static FFmpeg/ffprobe release, a content-keyed cache, and SHA-256 checks on every
use. A cache miss downloads two files with a 20-second limit each instead of
installing 87 apt packages. No system encoder or apt fallback can bypass the
pinned hashes.
The test jobs also cache lockfile-pinned dependencies and compiled desktop code,
with source/configuration hashes in the build key. The key includes the PR
workflow so build flags cannot reuse a stale artifact. Essential jobs restore
`node_modules`, not a second global npm-download cache. Their build uses
`--noCheck` only to emit JavaScript. The required `static (types)` gate still runs
both full typechecks on every commit. Local and full-suite builds retain
normal TypeScript checking. A 433-file comparison found byte-identical JavaScript
from normal and emit-only builds.

CI gives the test commands a throwaway `HOME` and no vendor API keys. It keeps
Playwright's browser cache outside that home. The desktop runner also strips
inherited `BAO*` settings and disables account healing. Public-site tests,
billable evals, native helper builds, signing, and macOS permission checks do
not belong in this job.

## Typed lint

`eslint.config.mjs` enables correctness rules on TypeScript in `desktop/src`,
`desktop/test`, `extension/src`, and `shared`. It uses the two product
tsconfigs. The desktop project includes all shared files, even those no product
imports yet. It excludes dependencies and generated output. It adds no
formatting rules. `no-unnecessary-type-assertion` rejects an `as` or `!` that
changes nothing. `require-await` rejects an `async` function that never awaits;
where a caller needs a promise, return `Promise.resolve` or `Promise.reject`, so
that a failure still rejects. JavaScript and HTML-embedded scripts are not typed-lint
coverage in this first step.

Only package-qualified `node:test` registration calls (`test`, `it`, `describe`,
`suite`) are promise exceptions. Other test promises must pass the same rules
as source. Null comparisons may use `== null` or `!= null`. Inline ESLint
configuration cannot bypass the checked-in rules. TypeScript suppression
comments are forbidden.

`eslint-suppressions.json` owns the migration budgets by file and rule.
These entries mark migration work, not proven product bugs. Background work
should catch errors or use a task helper that reports them. `void` alone does
not handle a rejection.

ESLint's built-in bulk suppressions count errors per file and rule. They do
not identify a source line. Replacing an old error with a new one in the same
file/rule can fit the old budget. New files get no budget. This is a migration
gate, not a claim that every changed line is safe.

## No comments

`bao/no-comments`, a local rule in `eslint.config.mjs`, reports every comment,
doc blocks included, with no exceptions. Say what the code does in a name or a
type. Say why in a test's title, or in the README of the folder that holds the
file: an incident, a limit, a trap. Do not move a comment into a string. Files
outside typed lint keep theirs; three of them need `// @ts-check`.

## Import ownership

`.dependency-cruiser.cjs` separates desktop and the desktop-connected extension.
No product may add imports of another product's
implementation, including type-only imports. Main's browser-safe helpers in
`shared/` sit outside both products. Products may import them. Shared
helpers may reuse product contracts through type-only imports, but must not
import product runtime code. Both graph passes include shared files, including
those no product imports yet. The retired root extension's masking and workflow contracts now live in
`shared/mask.ts` and `shared/types.ts`, because desktop code still imports them.

The gate also blocks `desktop/src/v1/` imports of app views and view types. The current mixed `v1/` directory
is not treated as a pure domain layer. A full services/adapters split remains
future work.

`.dependency-cruiser-known-violations.json` owns the explicit existing
rule/source/target exceptions. The product rules cover all directions,
including the extension's host grant helper. Shared masking and types no longer
need cross-product exceptions. Both `views.ts` and `view-types.ts` are protected.

Both graph passes resolve imports with `tsconfig.desktop.json`. The products
use relative imports.

`.dependency-cruiser.runtime.cjs` checks a second graph with type-only edges
removed. Runtime cycles have no baseline and must stay at zero. Type-only
cycles are not runtime initialization bugs and are not banned here. Static
imports do not cover HTTP calls, subprocess links, or dynamically built paths.

## Code structure

The `architecture` gate runs `npm run deslop`:
[deslop-please](https://github.com/deterministic-machines/deslop-please) 0.3.0
over the TypeScript and JavaScript files. `scripts/deslop.sh` pins it by sha256
and downloads it into `node_modules/.cache` on first use. It has builds for
Apple-chip Macs and Linux only. It finds seven things: a module cycle, a tangle,
a field used outside its module, a shallow module (one that exports most of its
functions), a directory with more than 15 entries, a file with more than 2,000
lines, and a test that sleeps or reads the real clock.

`.deslop-please.allow` lists the findings Bao keeps: two wide test folders, and
one helper in a test file, `shiftClock`, that must read the real clock. Those pass, and a new one fails.
[`desktop/src/README.md`](../desktop/src/README.md) shows which folder sits on
which layer. Fix a new finding by asking what the code is
for, not by moving files until the check passes:

- **Module cycle or tangle**: decide which module sits on which layer, and make
  the lower one stop using the upper one.
- **Field leak or shallow module**: find how callers use the module and hide the
  rest behind a narrow interface, all at once, not one export at a time.
- **Wide directory**: group the files by what they are for. Do not make a folder
  for one file.
- **Long file**: split it where its parts stop sharing state.
- **Time in test**: wait for the thing the test waits for, such as an event, a
  process exit or a file, or pass the clock in and let the test set it. A test
  that must poll Chrome uses one shared helper, not its own loop.

Never add a finding to the list to get past the check. `baselines:check` counts
what the list names for each kind of finding, each module of a cycle or tangle
counting as one, and fails a count above the target commit's. So a new finding
passes only when the same pull request fixes an old one of its kind: one shared
wait helper can replace a hundred hand-written loops. After you fix a listed
finding, run `npm run deslop:allow` to drop it; `npm run deslop` fails while the
list names a finding that is gone.

A listed wide directory or shallow module can still get worse, because
deslop-please names the entry by its path alone.

A newer deslop-please can find more in the same code. So when a pull request
changes `version=` in `scripts/deslop.sh`, `baselines:check` skips the count and
prints that the list starts over. It fails unless the script sets
`version` once, on a line that is exactly `version=` and three numbers, so a
stray space or a second line cannot pass for an upgrade.
Review every line of the list in that pull request, and change nothing else in
it: a finding added beside the upgrade is not counted either.

deslop-please skips what a `.ignore` file names, so `npm run deslop` fails while
the checkout holds one. To keep ripgrep out of a folder, use `.rgignore`.

The count is per kind, not per finding, on purpose: a rename changes a finding's
name, and one shared helper that replaces ten loops is itself a new name. Like
every gate here, the check runs the pull request's own copy of its scripts, so a
change to `scripts/deslop.sh` or `scripts/check-baselines.mjs` needs a careful
review.

## Dead code

The `dead-code` gate runs `npm run dead-code:check`: [Knip](https://knip.dev)
with every issue type an error. It fails on a file nothing reaches, an export no
other file imports, an unused or undeclared dependency, and an import cycle.
There is no list of old findings, and the gate ignores a Knip suppressions file.

`knip.json` names as entries only the files something outside the import graph
starts: the app, the extension, the installer, test files, and each script or
preload that a shell script, a workflow, a manifest or a doc names by path. Name
a new one by its path; a glob over `scripts/` would let an orphan pass.

Exports of an entry file count too. When code reads an export through a path
Knip cannot follow, such as `createRequire(...)(path.resolve(...))`, import that
name in `test/guardrails.test.mjs`, which also checks that it exists. Knip does
not check the exports of five files a tool loads for itself: `eslint.config.mjs`,
the two `.dependency-cruiser` configs, `extension/build.mjs`, and
`desktop/test/failed-files-reporter.mjs`. It skips `fixtures/`, where the
Electron app has its own dependencies.

When Knip reports code you use only in its own file, drop the `export`. When it
reports code nothing uses, delete it.

## Secrets

The `secrets` gate runs `npm run secrets:check`: gitleaks over every commit
`HEAD` reaches, with inline `gitleaks:allow` comments ignored. It compares each
commit, merges included, with its first parent, so every line that was ever in
the history shows up as added once. Plain `git log -p` prints nothing for a
merge, and would miss a token typed while resolving a conflict.

The gate needs `gitleaks` on `PATH`; CI downloads a pinned release and checks
its hash. It fails on a shallow clone and when gitleaks cannot read the history,
because gitleaks itself reports "no leaks found" then.

`.gitleaksignore` lists the made-up test values already in history by commit,
file, rule and line. It cannot grow. When a new test value trips the scan,
change the value and rewrite the branch's commits, or build it at run time.
Treat a real secret as leaked once it is pushed: revoke it first.

## Baselines only shrink

CI compares each lint file/rule count, each graph rule/source/target edge,
each `.gitleaksignore` line and each `.deslop-please.allow` count by kind of
finding to the trusted target commit. Pushes to `main` compare to the previous commit.
Local checks default to the merge base of `HEAD` and `origin/main`, so a branch
behind `main` is not blamed for entries `main` has since removed. Run
`git fetch origin main` to refresh `origin/main`.
`BASELINE_REF=<commit>` selects a different reference for a local check. A
missing reference, or no merge base, fails, rather than silently skipping the
comparison.

The first addition of these baseline files has no prior budget and needs full
review. Once present on `main`, adding or increasing a suppression, moving a
budget to a new file, or adding a graph edge fails `baselines:check`, even if
the linter or cruiser would otherwise suppress it. Deleting a suppressed source
file also fails until its lint entry is removed. ESLint and dependency-cruiser
report unused suppressions and stale graph entries as failures.

After fixing old findings, prune the built-in files:

```sh
npm run lint:prune
npm run arch:prune
npm run deslop:allow
npm run check:static
```

Do not regenerate a larger baseline to make new code pass. Fix the new code.
The initial adoption used ESLint's `--suppress-all` and dependency-cruiser's
`--baseline`; those are not normal development commands.

`test:guardrails` runs the actual tools in throwaway repositories. It proves
that floating promises, type-only and runtime forbidden imports, runtime
cycles, increased/new suppressions, a test that sleeps, a longer structure
list, and unused entries fail. It also proves
safe `node:test` registration, type-only cycles, and budget pruning pass.

## Desktop runner

See [Desktop tests](../desktop/test/README.md) for the runner's concurrency
default and override options. CI uses TAP to report failures at once.
`--test-timeout` fails a test that does not finish. `--test-force-exit` ends
each test process after its tests finish, so a failed browser startup cannot
leave a fixture server open until the job times out. The desktop runners, the
essential runner, and the coverage runner pass both. Failed assertions still
fail the job.

## Compiler floor

Both projects enable `noFallthroughCasesInSwitch`, `noUnusedLocals`,
`noUnusedParameters`, `noImplicitReturns`, `noUncheckedIndexedAccess`, and
`exactOptionalPropertyTypes`. The desktop project (`tsconfig.desktop.json`) also
enables `noImplicitOverride`. Source-wide formatting, the run store rewrite, and
Rust lint remain out of this step.

With `exactOptionalPropertyTypes`, `name?: string` means the key may be missing,
not that it may hold `undefined`. When a value may be missing, leave the key out
of anything Bao stores: runs, step records and recorded commands. For options
and state that stay in memory, type the property `string | undefined`. Do not
cast.
