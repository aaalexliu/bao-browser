# Writing agents' configs

[Agent quickstart](../../../../docs/agent-quickstart.md#mcp) covers what Bao writes for Claude Code and Codex, and what it leaves alone. [Add Bao to a desktop app](../../../../docs/desktop-mcp-install.md) covers the Settings buttons. This page holds what the code cannot show.

## Finding agents, `agents.ts` and `setup.ts`

- Finder starts Bao with `PATH=/usr/bin:/bin:/usr/sbin:/sbin`. That misses Homebrew and `~/.local/bin`, where `claude` and `codex` usually are, so `windowProbe` asks the login shell, once.
- The shell is interactive as well as login, because Terminal's `PATH` can be set in either kind of file.
- Its stdin is `/dev/null`, so a profile that asks a question gets no answer and moves on.
- The answer counts at the printed line, not at exit: a daemon the profile starts can hold stdout open. After 5 seconds Bao gives up.
- A row's state is `other` when the agent starts a different `bao-mcp`, such as another copy of Bao.app.
- Claude Code keeps its MCP servers in `~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json`. Its permission rules are in another file, `settings.json`.
- `--app` resolves to the real path, so `/tmp` and `/private/tmp` name one app. The launcher sees itself by its real path.
- The picker redraws by moving the cursor up a fixed number of lines. `clip` cuts each line to the terminal's width, because a wrapped line would break that count.
- Tests set `openPermissions` and `macGrants` on `Probe`, so they open no window and start no helper.

## Writing

- `claude mcp add` refuses a name that is taken, so Bao removes its entry first.
- `writeConfig` writes to the file a link names, so a file a dotfiles manager owns stays a link.
- Codex's limit is 180 seconds for two more reasons than the quickstart gives: a Running Chrome call waits for the helper to press Chrome's Allow, and `wait_for_owner` can wait 120 seconds.
- When Bao removes `[mcp_servers.bao.env]`, comments just above the next table stay, because they belong to that table.
- Cursor reads the same `mcpServers` shape as Claude Desktop, so `editClaude` writes both.
