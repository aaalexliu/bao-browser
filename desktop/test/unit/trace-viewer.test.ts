// Filmstrip shots and the failure side panel.

import assert from "node:assert/strict";
import test from "node:test";
import { runViewer } from "../../src/app/browser/views";

test("a filmstrip frame uses the cropped shot and an icon when the step has none", () => {
  const html = runViewer({
    id: "run-gap",
    workflowId: "wf",
    status: "failed",
    steps: [
      { id: "type", status: "passed", label: "type the note", action: "type", beforeShot: "type-before.png", afterShot: "type-after.png", startedAt: 0, endedAt: 400 },
      { id: "save", status: "failed", label: "save", phase: "find", startedAt: 800, endedAt: 900 },
    ],
    failure: {
      stepId: "save",
      phase: "find",
      reason: "below-threshold",
      locators: [
        { kind: "testid", label: "testid missing-save", score: 0 },
        { kind: "role", label: "role button Save", score: 42 },
      ],
    },
  }, { name: "upload note", steps: [{ id: "type", label: "type the note" }, { id: "save", label: "save" }] }, "save");
  assert.match(html, /class="frame has-shot[^"]*" data-select-step="type"/);
  assert.match(html, /src="\/api\/runs\/run-gap\/shots\/type-after\.png"/);
  assert.match(html, /data-before="\/api\/runs\/run-gap\/shots\/type-before\.png"/);
  assert.match(html, /data-frame="before"/);
  assert.match(html, /data-frame="after"/);
  const save = html.slice(html.indexOf('data-select-step="save"'));
  assert.match(save, /class="ph"/);
  assert.equal(save.slice(0, save.indexOf("</button>")).includes("<img"), false);
  assert.match(html, /id="failure-panel" data-phase="find"/);
  assert.match(html, /Phase <strong>find<\/strong>/);
  assert.match(html, /data-score="0"/);
  assert.match(html, /data-score="42"/);
  assert.match(html, /testid missing-save/);
  assert.match(html, /role button Save/);
});
