# Saved-workflow replay was removed

Bao used to save an agent's or a person's browser task as a workflow and run it again with no model. It recorded steps with several locators per element, replayed them in Playwright, the Chrome extension or running Chrome, repaired a missed locator, and asked a model to heal a step that still missed. A heal waited for review before Bao kept it. Saved workflows synced between Macs through the `web/` registry, could be listed on a marketplace, and a cloud agent could run one on the Mac through an outbound relay. Since [ALE-224](https://linear.app/aaalexliu/issue/ALE-224) all of it sat behind Settings > Replay, off by default.

[ALE-447](https://linear.app/aaalexliu/issue/ALE-447) removed it. Bao now keeps one job: an agent's run through `agent_browser`, recorded with full evidence. A later run can read a past run of the same task instead of replaying it.

## The last version that has it

The git tag `replay-final` marks the last commit with replay, heal, sync, the registry and the relay. Read or check out the old code there:

```sh
git fetch origin tag replay-final
git checkout replay-final
```

Bao does not migrate or delete old Library folders (`workflows/`, `trails/`, `promotions/`); it stops reading them.

## The PRs that removed it

- [bao-browser#469](https://github.com/aaalexliu/bao-browser/pull/469): `search_workflows`, `describe_workflow`, `run_workflow`, `finish_task` saving a workflow, the marketplace review, and the remote relay for cloud agents with Settings > Remote access.
- [bao-browser#478](https://github.com/aaalexliu/bao-browser/pull/478): the `web/` registry, sync (`bao sync`, Settings > Technical details > Sync, scheduled backups, conflict drafts), and the marketplace with Share > Publish to marketplace.
- [bao-browser#479](https://github.com/aaalexliu/bao-browser/pull/479): the `desktop/test/replay` test lane, `npm run test:desktop:replay` and the `replay-suite` CI job. The deleted files and their last measured times are in `docs/ci-test-selection.md`, "Replay lane".

## Where the old docs were

Read these at the tag, for example `git show replay-final:docs/workflow-schema.md`.

| Part | Doc at `replay-final` |
| --- | --- |
| What the Replay switch hid | `docs/bao.md`, "Replay switch" |
| The MCP workflow tools | `docs/bao.md`, "MCP"; `docs/agent-browser-engine.md`, "Saved workflows" |
| The remote relay and remote MCP | `docs/bao.md`, "2026-10-27 — Outbound WebSocket relay" and "2026-10-24 — Remote MCP for a cloud agent" |
| Sync, sharing, the marketplace and the registry | `docs/bao.md`, "Sync, share, and run Bao workflows"; `docs/backend-webapp-design.md`; `web/` |
| The workflow file format | `docs/workflow-schema.md` |
| Locators, element identity and repair | `docs/element-identity.md`; `docs/bao.md`, "2026-10-21 — Real-app drift and multi-locator" |
| Heal and heal review | `docs/bao.md`, "Heal", "Heal on the Cursor account" and "Read a failure before healing it" |
| Drift runs | `docs/drift-*.md`, `docs/drift-real-workflows/` |
| Record, Teach and Guide me, the Workflows place | `docs/v1.md`; `docs/agent-acceptance.md` |
| The extension driver and recorder | `docs/extension.md` |
| The replay test lane and the `replay-suite` check | `docs/TESTING.md`; `docs/ci-test-selection.md`; `desktop/test/README.md` |
| Evals of replay drivers | `docs/eval/`, `docs/evals/` |
