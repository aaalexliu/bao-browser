import { testWorkflow } from "../support/workflow";
import type { WorkflowV2 } from "../../src/v1/schema";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { getRun } from "../../src/mcp/catalog";
import { Library } from "../../src/v1/store";

const secret = "fixture-outbound-password";
const stripped = "[secret stripped]";

function workflow(): WorkflowV2 {
  return testWorkflow({
    schema: "bao.workflow/v4", id: "outbound", name: "Outbound", createdAt: 1,
    startUrl: "https://example.test/",
    inputs: [{ name: "password", type: "secret", label: "Password", supply: "saved", default: secret }],
    steps: [{
      id: "password",
      index: 0,
      timeoutMs: 5000,
      caption: { text: "Password" },
      action: "type",
      target: {
        locators: [{ kind: "testid", value: "password" }, { kind: "css", value: "[data-testid=\"password\"]" }],
        hint: { role: "textbox", surface: "dom" },
      },
      text: { input: "password" },
      check: { kind: "value", match: "{{password}}", timeoutMs: 5000 },
    }],
  });
}

test("public run lookups scrub raw outputs without rewriting the run file", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-outbound-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const library = new Library(root);
  library.save(workflow());
  const outputs = [{ name: "password", type: "text" as const, value: secret }];
  library.saveRun({
    id: "raw", workflowId: "outbound", status: "passed", at: 1, heals: [],
    inputs: { password: secret }, steps: [{ id: "password", status: "passed", value: secret }], outputs,
  });
  assert.deepEqual(getRun(library, "raw").outputs, [{ name: "password", type: "text", value: stripped }]);
  assert.deepEqual(library.readRun("raw").outputs, outputs);
  assert.equal((library.readRun("raw").steps[0] as { value: string }).value, secret);
});

for (const damage of ["missing", "invalid JSON", "invalid structure", "unreadable file"] as const) {
  test(`public run lookups remain readable and scrubbed when their workflow has ${damage}`, (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "bao-outbound-damaged-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const library = new Library(root);
    const workflowFile = path.join(root, "workflows", "outbound.json");
    if (damage === "invalid JSON") writeFileSync(workflowFile, "{");
    if (damage === "invalid structure") writeFileSync(workflowFile, JSON.stringify({ schema: "bao.workflow/v4" }));
    if (damage === "unreadable file") mkdirSync(workflowFile);
    const outputs = [
      { name: "token", type: "text" as const, value: "sk-damagedWorkflowToken" },
      { name: "card", type: "text" as const, value: "4111111111111111" },
      { name: "note", type: "text" as const, value: "Keep this note" },
    ];
    library.saveRun({
      id: "raw", workflowId: "outbound", status: "passed", at: 1, heals: [],
      steps: [{ id: "entry", status: "passed" }], outputs,
    });
    const raw = library.readRun("raw");
    const expected = [
      { name: "token", type: "text", value: stripped },
      { name: "card", type: "text", value: stripped },
      { name: "note", type: "text", value: "Keep this note" },
    ];
    const found = getRun(library, "raw");
    assert.equal(found.runId, "raw");
    assert.equal(found.outcome, "ok");
    assert.deepEqual(found.outputs, expected);
    assert.deepEqual(library.readRun("raw"), raw);
  });
}
