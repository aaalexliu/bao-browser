# The MCP server and its run viewer

[MCP](../../../docs/agent-quickstart.md#mcp) covers the two processes and how a Bao update reaches a chat. [Read-only MCP run viewer](../../../docs/mcp-viewer.md) covers the cards, the step list and what each kind of client gets. [Tool output tokens](../../../docs/bao.md#tool-output-tokens) covers the count. This page holds what the code and those pages do not say.

## The relay, `relay.ts`

- Keep this file small. It stays loaded for the life of a connection, so a change here reaches a connection only when it opens.
- An update replaces the bundle folder that `bao-mcp` starts in. The relay keeps that folder's path and starts each new server there.
- When a server exits, the relay reads what it wrote first. It waits at most 1 second, because a process the server left behind can hold the pipe open.
- When a new server exits before it takes over, its own exit starts the next one or ends the connection.

## Framing, `frame.ts`

- MCP over stdio is one JSON message per line. `Content-Length` framing comes from the Language Server Protocol. Bao still reads it, so an older client does not hang.
- Replies are always one JSON message per line, whatever framing the client sent.

## The tool server, `server.ts`

- Claude Code, which Claude Desktop runs, shows the model only the first 4096 characters of `INSTRUCTIONS` and of each tool description. It sends `inputSchema` whole. Put the most needed text first, and put detail about a field in that field's description.
- When stdin closes, the browser session ends at once, and queued catalog calls finish with no time limit. A signal or an update stops that wait at 15 seconds.
- Requests run one at a time, in the order they arrive. One call skips that queue: `inspect_run` on a connection that draws cards. A host that sends card reads and tool calls on one connection would otherwise get no card read answered while a command runs, up to 120 seconds in `wait_for_owner`, and the card says Bao did not answer after 30. `inspect_run` only reads Library files, as a card on a second connection already does beside a command. An update and a closing stdin still wait for it. `node scripts/card-read-bench.mjs <checkout>...` times `inspect_run` during a 40-second wait, for each built checkout.
- The other card reads stay in the queue. A page of thumbnails takes real time, and a `get_run` or `list_runs` the model sends must follow the command before it.
- An `open` that fails to start a session, or that asks which Chrome profile, leaves no run to hold the plan. The agent sends the plan again when it retries.
- A run record the viewer cannot show does not change `get_run`'s text receipt.
- A text-only client shows the person only a few lines of each result, and its model read the browser lines in full on the open. So later results there leave out the short line that repeats them.
- After a failed command, a batch without `--bail` runs only reads, so it does not act on a page the failure left.
- When a batch's first command throws, the client gets that command's error, as a lone call gives.
- An owner wait or a refused run ends a batch with the result that command alone would give, after the sentences of the commands before it.

## Token counts, `output-tokens.ts`

- Loading the encoding takes about a second. The first count pays for it, so the server starts without that wait.
- A step an earlier call recorded keeps that call's count.
- When a count fails, the step has none and the agent's call still returns.

## Results and cards, `tool-card.ts`

- A batch's run line follows the output. A model read `Run <id>` and then `1.` as one id that ends in 1.
- A profile question carries `needs_profile` in `structuredContent`, so an agent that reads only that does not take it for an owner wait. Its second text block shows the shape of the next call. The profile in it is an example, not the answer.

## Run reads, `run-view.ts`

- A capture with 255 steps of native output runs to a few MB. So a `list_runs` query reads records up to 64 MiB, past the viewer's 2 MiB limit.

## The viewer's script, `viewer.ts`

- `viewerMain` goes into the HTML as its own compiled source, so it can use no import and no value from outside itself. `CARD_WORDS` reaches it as an argument, and its `waited` repeats the one in `agent-browser-describe.ts`. Change both together.
- Reads and changes of the step list run one at a time, so a live read and a page read never mix.
- Newest first, a step's offset is the run's step count minus its number. The count only grows, so an old count can repeat a row but never skip one.
- After a failed page read only the button loads again, so a lasting error does not repeat as the list scrolls.
- When a switch of order fails, the list stays as it was. When the first read fails, the card comes back.
- Rows whose small picture failed to load ask again after the next live read or page.
- Every read that ends starts the live timer again, also one that failed or lost to a newer read. Otherwise a card would stop updating while its run still records.
- A redraw finds the focused button by `data-key`. A button whose words change while the run records, such as **See all N steps**, needs one.
- `Not connected` is the MCP SDK's error for a request on a closed connection. The server crashed, or Bao 0.3.14 or older stopped it for an update. Claude Desktop does not open a card's connection again until its window reloads.
