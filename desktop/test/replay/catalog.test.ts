import { testWorkflow } from "../support/workflow";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { startApp } from "../../src/app/server";
import { Library } from "../../src/v1/store";
import { type WorkflowV2 } from "../../src/v1/schema";

test("a refused app run does not adopt an imported author value", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "bao-cat-refuse-"));
  const library = new Library(home);
  library.save({
    ...workflow("extension", "Imported extension"),
    driver: "extension",
    imported: true,
    inputs: [{ name: "who", type: "text", label: "Who", supply: "saved", default: "front desk" }],
  });
  library.updateSettings({ pageEngine: "agent-browser" });
  const app = await startApp({ home, port: 0, extensionHost: false });
  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/replay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "extension", args: { who: "me" } }),
    });
    assert.equal(response.status, 409);
    const stored = library.read("extension");
    assert.equal(stored.inputs[0]?.default, "front desk");
    assert.equal(stored.inputs[0]?.ownerSaved, undefined);
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("file import keeps an owner's workflow unmarked and marks a new file", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "bao-cat-file-"));
  const library = new Library(home);
  const owner = workflow("mine", "Mine");
  library.save(owner);
  const app = await startApp({ home, port: 0, extensionHost: false });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const replaced = await fetch(`${base}/api/workflows/import`, {
      method: "POST",
      body: JSON.stringify({ ...owner, name: "Mine edited", imported: true }),
    });
    assert.equal(replaced.status, 200, await replaced.clone().text());
    assert.equal(library.read("mine").imported, undefined);
    assert.equal(library.read("mine").name, "Mine edited");
    const shared = {
      ...workflow("shared", "Shared"),
      inputs: [{ name: "who", type: "text", label: "Who", supply: "saved", default: "author", ownerSaved: true }],
    };
    const imported = await fetch(`${base}/api/workflows/import`, {
      method: "POST",
      body: JSON.stringify(shared),
    });
    assert.equal(imported.status, 200, await imported.clone().text());
    assert.equal(library.read("shared").imported, true);
    assert.equal(library.read("shared").inputs[0]?.ownerSaved, undefined);
    const again = await fetch(`${base}/api/workflows/import`, {
      method: "POST",
      body: JSON.stringify({ ...shared, imported: undefined, name: "Shared again" }),
    });
    assert.equal(again.status, 200, await again.clone().text());
    assert.equal(library.read("shared").imported, true);
    assert.equal(library.read("shared").name, "Shared again");
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("desktop replay keeps its engine refusal for extension workflows", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "bao-cat-app-"));
  const library = new Library(home);
  library.save({ ...workflow("extension", "Extension replay"), driver: "extension" });
  library.updateSettings({ pageEngine: "agent-browser" });
  const app = await startApp({ home, port: 0, extensionHost: false });
  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/api/replay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "extension" }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "pass-through sessions do not support saved workflow replay" });
    assert.deepEqual(library.listRuns(), []);
    assert.equal(existsSync(path.join(home, "chrome-profile")), false);
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});

function workflow(id: string, name: string): WorkflowV2 {
  return testWorkflow({
    schema: "bao.workflow/v4",
    id,
    name,
    startUrl: "https://example.com",
    createdAt: 1,
    inputs: [{ name: "query", type: "text", label: "Query", supply: "must" }],
    steps: [{ id: "go", index: 0, timeoutMs: 1000, caption: { text: `${name} step` }, action: "key", key: "Enter" }],
  });
}
