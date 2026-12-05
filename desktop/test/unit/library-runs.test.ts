import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { listRunViews } from "../../src/mcp/run-view";
import { Library } from "../../src/v1/store";

const legacy = { schema: "bao.run/v4", workflowId: "agent-browser", status: "passed", at: 1, heals: [], steps: [] };

const profile = { directory: "Default", name: "Work", email: "a@b.test", root: "/u", why: "the only profile" };

const wellShaped = {
  kind: "capture",
  pageEngine: "agent-browser",
  task: "Add milk",
  prompts: ["add milk to the list"],
  done: ["Added milk"],
  plan: { pastRunId: "run-past", changes: [{ summary: "Skip search", detail: "Go to the list", steps: [2, 3] }] },
  files: [{ path: "/tmp/a.pdf", bytes: 3, sha256: "abc" }, { path: "/tmp/b.pdf", unread: "gone" }],
  failure: "anything",
  modelCalls: 0,
  signInImports: [{ origin: "https://example.com", found: 1, cookies: 1, storage: 0 }, { origin: "https://bank.test", found: 0, cookies: 0, storage: 0, error: "no cookies", retry: true, bound: true }],
  cleanupError: "close failed",
  browser: { route: "bao", why: "the default", chrome: "/c", userDataDir: "/u", unread: "no profiles" },
  routes: [
    { fromStep: 1, browser: { route: "extension", why: "the default" } },
    { fromStep: 2, browser: { route: "copy", why: "named by the agent", chrome: "/c", userDataDir: "/u", background: true, profile } },
  ],
  profileChoice: { directory: "Default", reason: "work account" },
  inputs: { name: "Ada" },
  savedValues: "name",
  secretInputNames: [],
  video: "run.webm",
  videoStartedAt: 1,
  receipts: [{ stepId: "s1" }],
  trail: [],
  pageLeftOpen: false,
  pageClasses: [{ stepId: "s1", class: "login_wall", reason: "form", evidence: [{ source: "dom", detail: "password" }] }],
  envelope: { status: "needs_human", ask: "Sign in", deadline: null },
};

/** Optional fields with a value of the wrong shape, as a damaged or hand-edited record could hold. */
const wrongShapes: [field: string, value: unknown][] = [
  ["kind", "workflow"],
  ["task", 3],
  ["prompts", "add milk"],
  ["done", [1]],
  ["plan", { pastRunId: "run-past", changes: "skip" }],
  ["files", [{ bytes: 3 }]],
  ["modelCalls", "7"],
  ["signInImports", [{ origin: "https://bank.test", found: 0, cookies: 0, storage: 0, error: 17 }]],
  ["signInImports", [{ origin: "https://bank.test", found: 0, cookies: 0, storage: 0, retry: "yes" }]],
  ["browser", { route: "bao" }],
  ["browser", { route: "bao", why: "the default", chrome: "/c", userDataDir: "/u", unread: 17 }],
  ["browser", { route: "copy", why: "the default", chrome: "/c", userDataDir: "/u" }],
  ["browser", { route: "copy", why: "the default", chrome: "/c", userDataDir: "/u", profile: { ...profile, directory: 17 } }],
  ["browser", { route: "extension", why: "because" }],
  ["routes", [{ fromStep: 1, browser: "bao" }]],
  ["profileChoice", "Default"],
  ["inputs", { name: 1 }],
  ["secretInputNames", "name"],
  ["receipts", {}],
  ["pageClasses", [{ stepId: "s1" }]],
  ["envelope", { ask: "Sign in" }],
];

async function withLibrary(body: (library: Library, write: (id: string, run: object) => Promise<void>) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "bao-runs-"));
  try {
    const library = new Library(root);
    await body(library, (id, run) => writeFile(path.join(root, "runs", `${id}.json`), JSON.stringify({ ...run, id })));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a legacy run without optional fields and a run with every field well shaped both read back", async () => {
  await withLibrary(async (library, write) => {
    await write("run-legacy", legacy);
    await write("run-full", { ...legacy, ...wellShaped });
    assert.deepEqual(library.readRun("run-legacy"), { ...legacy, id: "run-legacy" });
    assert.deepEqual(library.readRun("run-full"), { ...legacy, ...wellShaped, id: "run-full" });
  });
});

test("a run whose optional field has the wrong shape is rejected and left out of the Runs list", async () => {
  await withLibrary(async (library, write) => {
    await write("run-legacy", legacy);
    for (const [index, [field, value]] of wrongShapes.entries()) {
      await write(`run-${index}`, { ...legacy, [field]: value });
      assert.throws(() => library.readRun(`run-${index}`), new RegExp(`invalid run: ${field}$`), `${field}: ${JSON.stringify(value)}`);
    }
    assert.deepEqual(library.listRuns().map((run) => run.id), ["run-legacy"]);
  });
});

test("a list_runs search skips a run whose prompts are not a list and still finds the others", async () => {
  await withLibrary(async (library, write) => {
    await write("run-milk", { ...legacy, task: "Add milk" });
    await write("run-bad", { ...legacy, task: "Add milk", prompts: 3 });
    const found = listRunViews(library, { query: "milk" });
    assert.deepEqual([found.runs.map((run) => run.id), found.skipped], [["run-milk"], 1]);
  });
});
