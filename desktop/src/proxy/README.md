# `bao mcp-ax`

A stdio MCP server that drives Calculator and TextEdit, and no other app, through macOS accessibility.

- `macos-exec.ts` is the only code that hit-tests or clicks. It finds the element under a coordinate with `AXUIElementCopyElementAtPosition` and presses it with `AXPress`.
- `audit.ts` only adds to its trail. Each event is one read or one act, with what the agent sent and the element it hit. `screenshot` is the picture's SHA-256; the bytes are in the transcript.
- `spike-macos-host.ts` quits only the apps this process started. `launchIfDown` returns a pid only when it started the app.

## The helper client, `os-macos.ts`

- Press and set-value name an element by role and name. They take no coordinate.
- A checkout has no helper inside a bundle until `package-app.sh` copies one.
- With Bao.app's launcher, the helper starts under `bao --run-helper`, so macOS asks about Bao. That launcher finds its own bundle's helper and takes no path. Without it, the helper starts by itself.
- The helper leads its own process group. A timeout kills the group, so no helper outlives the call.
- Bao trusts a permissions report only when macOS names Bao as the responsible app. An old helper that disclaimed itself names none.
- `frame` is `[x, y, width, height]` from `ae-open` and an `AxFrame` from `checkbox-read`. Either may be null.
