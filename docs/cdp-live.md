# Retired live driver

The older live-driver tools and their CLI verbs have been removed. Use [`agent_browser`](agent-browser-engine.md#direct-mcp-commands) through `bao mcp` to drive Chrome.

For older MCP clients, `POST /api/live` returns HTTP 410 with an `error` that says the `live_*` tools were retired and points to `agent_browser` with `command=open` and `args=["<url>"]`. It does not start a live session.

The pass-through records commands and screenshots in Runs. Bao does not block final clicks. [Agent quickstart](agent-quickstart.md) covers setup and [permissions](permissions.md) covers local evidence and profile isolation.
