# The local app and the `bao` command

[Bao desktop app](../../../docs/v1.md) covers what the window shows. The [`browser`](browser/README.md), [`config`](config/README.md) and [`host`](host/README.md) folders have their own pages. This page holds what the code of `server.ts` and `cli.ts` cannot show.

## Requests, `server.ts`

- `foreignOrigin` finds a request whose `Origin` is another site's. One with no `Origin` passes, because a local client such as the CLI sends none.
- The routes that write an agent's config ask for more: this app's own `Origin` and a JSON body.
- The Chrome profile chooser takes a folder name from its own list. It never takes a source path over HTTP.
- An error whose text starts with "The site" answers 400, not 500. `refuseBoundLoginSite` relies on that.
- The Runs list leaves out step pictures, and the stored outputs of old replay runs. A single run's route sends the whole file.
- `/api/runs/<id>/files` answers by place in `recordedFiles`. The window matches answers to files by that order.

## Mac grants, `server.ts`

- Each read of the grants starts a BaoOSHelper process and a macOS permission check. Polls from every window share a read that is still running.
- A finished read answers for 60 seconds, or for 5 seconds when the poll sends `bao-grants-shown: 1`. The window sends it while Settings or the tour's Permissions page is on screen, so a change in System Settings shows within seconds.

## Starting

- `serve` works from any directory: it looks for the checkout in the working directory, then above `desktop/dist`.
- The server asks the login shell for `PATH` at start, so the first look for agents does not wait on it.
- `loginPlatform` changes only the preview's copy. `loginKeys.platform` picks how cookies are decrypted.

## Commands, `cli.ts` and `doctor.ts`

- `bao doctor` reads the Mac grants without a macOS prompt. Its file sits above `config` and `host` because it checks both.
- `bao chrome-hold` is not for people. A session spawns it and joins its endpoint.
- `bao mcp-worker` must keep its name, as [Agent quickstart](../../../docs/agent-quickstart.md#mcp) says: an older `bao mcp` starts it after an update.
