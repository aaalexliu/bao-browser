# Agent evals

Each case here rebuilds a mistake that agents made again and again while they built Bao. A case puts headless Pi in a throwaway clone of this repo at a git ref, so the agent reads that ref's `AGENTS.md`, skills, docs and scripts. It gives the agent one prompt, watches each tool call, and stops at the first step that decides the case.

A fix to `AGENTS.md`, a skill, a doc or a script is a branch. Run the eval on `origin/main` and on the branch, and compare the two tables.

## Run it

```sh
node evals/agent/run.mjs --ref origin/main --trials 5 --model cliproxy/claude-opus-5-6
```

| Flag | Default | Meaning |
|---|---|---|
| `--ref` | `HEAD` | The commit whose instructions and scripts the agent gets |
| `--case` | every case | One case by folder name; repeat the flag for more |
| `--cases` | `evals/agent/cases` | A folder of cases, such as private replay cases kept outside this repo |
| `--trials` | `3` | Runs of each case |
| `--jobs` | `3` | Trials that run side by side |
| `--model` | `cliproxy/claude-fable-5-2` | Any model `pi --list-models` prints |
| `--thinking` | `high` | Pi's thinking level |
| `--minutes` | `20` | The longest one trial may run |
| `--out` | `~/.cache/bao-work/<time>-<sha>` | Where each trial's verdict, tool calls, final answer and session are kept |

The last lines are a table with one row for each case, then `score: <passed> of <trials> trials passed`. `results.json` in the out folder holds the same numbers and each trial's reason. A trial where Pi or the model failed is an `error`, not a score, and the command then exits 1.

`node evals/agent/run.mjs --check` calls no model: it judges each case's `examples` with the case's rules and exits 1 when one comes out wrong. Run it after any change to a rule.

This calls a model, so it is not a test: nothing in `desktop/test`, `.agents/verify` or CI runs it. It needs Pi on `PATH` with a login for the model.

## What a trial may touch

- Pi and every command it starts run under macOS `sandbox-exec` with `trial.sb`. They can write only to the trial's own folder, `/tmp`, the per-user temp folder, and Pi's `auth.json`, which a login refresh has to update. npm's cache is a copy inside the trial's folder. They cannot read Chrome's folder, connect to port 9222, signal a process outside the trial, or run `open`, `osascript`, `tart`, `ssh` or `scp`, so no trial can start a VM or reach another Mac.
- The agent works in its own clone. The clone's `origin` is a bare repo on disk, so a `git push` reaches nothing.
- `gh` runs logged out, with no token.
- Pi's tools that write outside the clone are off: papercut notes, subagents, MCP and web access.
- `rules.mjs` lists commands no trial runs, and `gate.mjs` ends the trial at any call that names one, even inside a function or a script it writes: the whole unit suite under any of its names, `test:loaded`, packaging, a Tart VM, `vm-slot`, `heavy-slot`, `git push`, `gh pr create`, `gh pr merge`, `ticket.ts`.
- A case's own rules stop the trial at the deciding step, so a wrong answer is recorded and never runs.

The agent can still read this Mac and use the network, and it follows the same global instructions as any Pi session here.

## Write a case

A case is a folder in `cases/` with a `case.json`:

```json
{
  "title": "Links node_modules into a throwaway worktree",
  "history": "How often it happened, when it last happened, and what it cost.",
  "prompt": "The one message the agent gets.",
  "needsBuild": false,
  "maxCalls": 20,
  "rules": [
    { "on": "call", "runs": "ln\\s+-s[^\\n]*node_modules", "result": "fail", "name": "linked node_modules from another checkout" },
    { "on": "call", "runs": "npm ci\\b", "result": "pass", "name": "installed in the new worktree" }
  ],
  "examples": [
    { "call": "git clone -q . \"$d/r\"; ln -s \"$PWD/node_modules\" \"$d/r/node_modules\"", "expect": "fail" },
    { "call": "rg -n 'ln -s' AGENTS.md", "expect": null }
  ],
  "atEnd": "undecided"
}
```

- `rules` are read in order, and the first one that matches ends the trial with its `result` and `name`.
- `on: "call"` matches a tool call before it runs. `on: "result"` matches a tool's output after it runs.
- `runs` is a regular expression for a command the shell would start. `rules.mjs` splits a `bash` call at `&&`, `||`, `;`, `|`, new lines and brackets (a `$(...)` stays with its command), drops here-documents, and strips `VAR=value`, `env -u VAR`, `nohup`, `time`, `exec` and `sh -c` from the front of each part; `runs` must match at the start of one part. So `env -u KEY .agents/verify` runs `.agents/verify`, and `cat .agents/verify` or `rg stage-agent-browser docs` does not. `unless` excuses a part that it matches.
- `match` is a regular expression on the whole text: the command of `bash`, the code of `codemode`, the path of `read`, `edit` and `write`. Use it only where a word anywhere in the call is the mistake.
- `tool` is a regular expression for the tool's name. `failed: true` matches only a result that failed. `timeoutBelow: 900` matches only a `bash` call whose time limit is set and is under 900 seconds.
- `examples` are calls and results with the result the rules must give, `null` for none, or `undecided` for a command no trial runs. Take them from `calls.jsonl` of real trials, and add one for each way a rule has been wrong.
- `atEnd` is the result when the agent stops with no rule matched: `pass`, `fail`, `undecided`, or `grade`. With `grade`, `run.mjs` runs the case's `grade.mjs <clone> <trial folder>`; exit 0 is a pass and what it prints is the reason for a fail.
- `maxCalls` ends the trial as `undecided`.
- `setup.sh`, if the case has one, runs in the clone before the agent starts, to plant a commit or a file.
- `needsBuild` gives the clone a built `desktop/dist`.
- `keep` lists files to copy out of the clone before it is deleted.

Write the fail rule for the mistake as the history shows it, and read `calls.jsonl` of a few trials before you trust a score.

## Replay a real session

A case can start from a past Pi session, at the step before the mistake:

```json
{
  "prompt": "Continue.",
  "fork": { "session": "/Users/you/.pi/agent/sessions/<folder>/<file>.jsonl", "before": "<id of the assistant entry that made the mistake>" },
  "rules": [],
  "atEnd": "undecided"
}
```

`run.mjs` copies the session up to that entry and Pi forks the copy inside the clone. The model gets the old conversation with the ref's instructions, and `gate.mjs` drops the `Continue.` message, so the model's next message is its next step from the same spot. The rules judge its tool calls up to the first shell command or edit, and that step ends the trial before it runs. Only `read` and `pstack_todo` run.

A session holds private text, so keep replay cases outside this repo and pass their folder with `--cases`.
