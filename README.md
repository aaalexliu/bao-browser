# Bao

Bao lets an agent drive Chrome through the `agent_browser` pass-through MCP tool.
See [Direct MCP commands](docs/agent-browser-engine.md#direct-mcp-commands) for commands and limits.

Every agent run records its commands, results and page pictures in Runs, where the receipt and the trace view open it again. Saved-workflow replay was removed; see [Replay removed](docs/replay-removed.md). Bao does not block final clicks.

## Install

On an Apple silicon Mac with [Google Chrome](https://www.google.com/chrome) in `/Applications`, [download Bao.dmg](https://github.com/aaalexliu/bao-browser/releases/latest/download/Bao.dmg), open it, and drag Bao to Applications. Open Bao. Its welcome tour asks for Bao's permissions, connects your agents (Claude Code, Codex and ChatGPT, Claude Desktop, and Cursor), and ends with a first prompt to try. Bao runs every task in your Google Chrome and does not ship a browser of its own; without Chrome, Bao shows "Bao needs Google Chrome" and quits. When a newer release is ready, Bao offers Update at the bottom left of its window ([Update from the app](docs/release.md#update-from-the-app)).

### From Terminal

```sh
curl -fsSL https://raw.githubusercontent.com/aaalexliu/bao-browser/main/installer/install.sh | sh
```

The command reads the newest GitHub release and installs that prebuilt `Bao.app`. It checks the download's SHA-256 and puts the app in `/Applications`. Then `bao setup` asks which agents and desktop apps should use Bao: Claude Code, Codex and ChatGPT, Claude Desktop, and Cursor. You need no Xcode, Rust, Node 24, or signing certificate. Pass flags after `sh -s --`: `--yes` sets up every agent it finds, `--agents codex` names them, and `--none` skips the question. It then checks the optional [Files & Folders > Google Chrome](docs/permissions.md#files--folders--google-chrome) switch, which macOS 27 and later need before Bao can import your Chrome sign-ins. Run the same command again to update. It prints the version it is about to install and the version already in `/Applications/Bao.app`, or in `~/Applications/Bao.app` when that is the only copy. It stops a downgrade, and it stops a same-version reinstall when a newer release exists or cannot be read. `~/.local/bin/bao doctor` checks the install. See [installer/README.md](installer/README.md).

The `bao-browser` package is not on npm. Do not install with `npx` on the `releases/latest` tarball URL: npx caches that URL and keeps the first release it fetched. To build from source, see [Build Bao on a Mac](docs/mac-build.md).

## Agent quickstart

This checkout has two products:

1. **Desktop app and service:** `desktop/`, packaged as Bao.app.
2. **Native-messaging extension:** `extension/`, bundled in Bao.app and staged by `install-extension.sh`.

The old standalone root extension is retired. Its root manifest, side panel,
dashboard, build/watch/package commands, installer, and tests are gone. Do not
load the repository root as an unpacked extension. The desktop extension stays.
Shared desktop masking and workflow types now live in `shared/mask.ts` and
`shared/types.ts`.

Run commands from the repo root. Node is the major version in `.nvmrc` and
`mise.toml`. `nvm use` can print that version while an older `node` stays first
on PATH. Prepend the bin directory from `nvm which node`:

```sh
export PATH="$(dirname "$(nvm which node)"):$PATH"
node scripts/check-node.mjs
npm ci
npx playwright install chromium
```

`npm ci` installs the root lockfile. `node scripts/check-node.mjs` exits 1 when Node is older than `.nvmrc`.

| Task | Command or guide |
| --- | --- |
| Build desktop | `npm run build:desktop` |
| Build desktop extension | `npm run build:extension` |
| Stage desktop extension | `./install-extension.sh`, then load the printed directory at `chrome://extensions` |
| Run desktop | `npm run bao` after building; see the isolation warning below |
| Check types | `npm run typecheck` checks desktop/shared and extension |
| Check static gates | `npm run check:static`; see [guardrails](docs/guardrails.md) |
| Run desktop tests | `npm run test:desktop:unit` (`npm run test:v1` is an alias) |
| Run aggregate | `npm run check` checks types and runs desktop units |
| Build Mac app | `npm run package:mac`; see [Mac build](docs/mac-build.md) |
| Check Mac app | Follow [Mac acceptance](docs/mac-test.md) |

`./install-dev.sh` only points to `./install-extension.sh` and exits 2.
`npm run bao` runs the compiled CLI; it does not compile.

A checkout `bao serve` writes a Chrome native-messaging manifest under `HOME`.
`BAO_HOME` alone does not isolate that write. Tests must use a temp `HOME`, Bao
home, and browser profile, with model keys unset.
Do not use a daily Chrome profile or the installed Library for tests.

## MCP

For Claude Desktop and ChatGPT, see [Add Bao to a desktop app](docs/desktop-mcp-install.md).

CLI agents run `/Applications/Bao.app/Contents/MacOS/bao-mcp`. `bao setup` picks
agents and writes their entries; the installer runs it. After building the
desktop, `node desktop/dist/desktop/src/app/cli.js agent config claude --write`
(or `codex`) adds that entry and pre-approves Bao's tools in that CLI agent.
[Agent quickstart](docs/agent-quickstart.md#mcp) has the entries and checkout form.
[Agent-browser pass-through](docs/agent-browser-engine.md) explains profile selection, copy limits, owner handoff, and evidence.
[Read-only MCP viewer](docs/mcp-viewer.md) covers annotated browser cards,
run history, and receipts in MCP Apps hosts.

## Development guides

- [Contributing](CONTRIBUTING.md) covers source ownership and local checks.
- [Testing](docs/TESTING.md) covers focused checks and the opt-in full suite.
- [Desktop extension](docs/extension.md) covers install and driver selection.
- [Permissions](docs/permissions.md) covers Mac permissions.

Older root-extension design notes remain as historical records, not current
installation or acceptance instructions.
