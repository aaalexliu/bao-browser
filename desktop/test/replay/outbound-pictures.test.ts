import { targetFor, testWorkflow } from "../support/workflow";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import test from "node:test";
import { hasPrivatePictureInput } from "../../../shared/outbound-secrets";
import { blankPng } from "../../src/v1/redacted-png";
import type { Identity, WorkflowStep, WorkflowV2 } from "../../src/v1/schema";
import { shotFile, workflowShotName } from "../../src/v1/shots";
import { Library } from "../../src/v1/store";
import { saveState, syncAll } from "../../src/v1/sync";

function typeStep(id: string, index: number, node: Identity): WorkflowStep {
  return { id, index, timeoutMs: 1000, caption: { text: "Click Pay" }, action: "type", target: targetFor(node), text: { literal: "" } };
}

function workflow(id: string): WorkflowV2 {
  return testWorkflow({
    schema: "bao.workflow/v4", id, name: "Synthetic picture upload", createdAt: 1,
    startUrl: "http://127.0.0.1:9/fixture", inputs: [],
    steps: [{
      id: "go",
      index: 0,
      timeoutMs: 1000,
      caption: { text: "Click Pay" },
      action: "click",
      target: { locators: [{ kind: "role", role: "button", name: "Click Pay" }] },
    }],
  });
}

test("the shared outbound picture rule recognizes private input kinds and nested field identities", () => {
  for (const name of ["password", "card", "cc-exp", "one time code", "SSN", "CVV", "routing number", "PIN"]) {
    const doc = workflow("declaration");
    doc.inputs = [{ name: "answer", type: "text", label: name, supply: "must" }];
    assert.equal(hasPrivatePictureInput(doc), true, name);
    doc.inputs = [{ name: name, type: "text", label: name, supply: "must" }];
    assert.equal(hasPrivatePictureInput(doc), true, name);
  }
  const secret = workflow("secret");
  secret.inputs = [{ name: "answer", type: "secret", label: "answer", supply: "must" }];
  assert.equal(hasPrivatePictureInput(secret), true);
  const hints: Partial<Identity>[] = [
    { inputType: "password" },
    ...["current-password", "new-password", "cc-number", "cc-csc", "cc-exp", "cc-exp-month", "cc-exp-year", "cc-name", "one-time-code"].map((autocomplete) => ({ autocomplete })),
    { nameAttr: "ssn" }, { id: "pin" }, { label: "Routing number" }, { placeholder: "CVV" },
    { name: "Card number", nameAttr: "answer" },
  ];
  for (const hint of hints) {
    const doc = workflow("field");
    const typed = typeStep("go", 0, { surface: "dom", role: "textbox", tag: "input", path: [], ...hint });
    doc.steps = [typed];
    assert.equal(hasPrivatePictureInput(doc), true, JSON.stringify(hint));
    doc.steps = [{ id: "go", index: 0, timeoutMs: 1000, caption: { text: "Click Pay" }, action: "for_each", forEach: { over: { kind: "input", name: "rows" }, steps: [typed] } }];
    assert.equal(hasPrivatePictureInput(doc), true, `nested ${JSON.stringify(hint)}`);
  }
  const ordinary = workflow("ordinary");
  ordinary.inputs = [{ name: "email", type: "text", label: "email", supply: "must" }, { name: "attachment", type: "file", label: "attachment", supply: "must" }];
  assert.equal(hasPrivatePictureInput(ordinary), false);
});

test("sync omits private-workflow step pictures from versions and runs without changing local crops", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "bao-outbound-pictures-"));
  const library = new Library(root);
  const sent = new Map<string, { shots: { stepId: string; png: string }[] }>();
  const server = createServer((req, res) => {
    if (req.url === "/api/sync/snapshot") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    void text(req).then((body) => {
      if (req.method === "POST") sent.set(req.url!, JSON.parse(body) as { shots: { stepId: string; png: string }[] });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url === "/api/devices" ? { devices: [], categories: [] } : { version: 1, ok: true }));
    }).catch((error: unknown) => { res.writeHead(500); res.end(String(error)); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    saveState(root, {
      server: `http://127.0.0.1:${address.port}`, deviceToken: "fixture-token", deviceId: "fixture", deviceName: "Fixture",
      backedUp: true, workflows: {}, pushedRuns: [], remoteDevices: [], remoteCategories: [], conflicts: [],
    });
    const png = blankPng(120, 60);
    const localFiles: string[] = [];
    for (const id of ["private-declared", "private-field", "ordinary"]) {
      const doc = workflow(id);
      if (id === "private-declared") doc.inputs = [{ name: "PIN", type: "text", label: "PIN", supply: "must" }];
      if (id === "private-field") doc.steps.push(typeStep("card", 1, { surface: "dom", role: "textbox", tag: "input", autocomplete: "cc-number", path: [] }));
      library.save(doc);
      const runId = `run-${id}`;
      library.saveRun({ id: runId, workflowId: id, status: "passed", at: 1, heals: [], steps: doc.steps.map((step) => ({ id: step.id, status: "passed" })) });
      for (const step of doc.steps) {
        const files = [
          path.join(root, "shots", "workflows", id, workflowShotName(step.id)),
          path.join(root, "shots", "runs", runId, shotFile(step.id, "after")),
        ];
        for (const file of files) {
          mkdirSync(path.dirname(file), { recursive: true });
          writeFileSync(file, png);
          localFiles.push(file);
        }
      }
    }
    for (const id of ["missing", "deleted", "damaged"]) {
      if (id === "deleted") { library.save(workflow(id)); library.remove(id); }
      if (id === "damaged") writeFileSync(path.join(root, "workflows", `${id}.json`), "{invalid");
      library.saveRun({ id: `run-${id}`, workflowId: id, status: "passed", at: 1, heals: [], steps: [{ id: "go", status: "passed" }] });
      const file = path.join(root, "shots", "runs", `run-${id}`, shotFile("go", "after"));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, png);
      localFiles.push(file);
    }
    await syncAll(library, "push");
    for (const id of ["missing", "deleted", "damaged"]) {
      const body = sent.get(`/api/workflows/${id}/runs`);
      assert.ok(body, id);
      assert.deepEqual(body.shots, [], id);
      assert.equal(sent.has(`/api/workflows/${id}/versions`), false, id);
    }
    for (const id of ["private-declared", "private-field", "ordinary"]) {
      for (const suffix of ["versions", "runs"]) {
        const body = sent.get(`/api/workflows/${id}/${suffix}`);
        assert.ok(body, `${id}/${suffix}`);
        assert.deepEqual(body.shots.map((shot) => shot.stepId), id === "ordinary" ? ["go"] : [], `${id}/${suffix}`);
      }
    }
    for (const file of localFiles) assert.deepEqual(readFileSync(file), png);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
