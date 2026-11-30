import assert from "node:assert/strict";
import test from "node:test";
import { consequentialCopy, driverLabel, permissionPreview } from "../../../web/src/lib/permissions";

test("a permissions preview names sites, secrets, the driver, and confirm or submit", () => {
  const both = permissionPreview({
    startUrl: "https://pay.example/checkout",
    inputs: [
      { name: "note", type: "text", label: "Note" },
      { name: "password", type: "secret", label: "Password" },
    ],
    steps: [
      { action: "click", caption: { text: "Open" }, target: { hint: { surface: "dom" } } },
      { action: "click", caption: { text: "Save the note" }, target: { hint: { surface: "ax" } } },
      { action: "handoff", reason: "owner-press", caption: { text: "you press Confirm" }, target: { hint: { surface: "dom" } } },
    ],
  });
  assert.deepEqual(both.sites, ["https://pay.example"]);
  assert.deepEqual(both.inputs.map((input) => [input.name, input.secret]), [["note", false], ["password", true]]);
  assert.equal(both.driver, "browser and computer-use");
  assert.equal(driverLabel(both.driver), "Browser and computer use");
  assert.equal(both.confirm, true);
  assert.equal(both.submit, false);
  assert.equal(consequentialCopy(both), "Includes a button only you press.");

  const submit = permissionPreview({
    startUrl: "http://127.0.0.1:9/form",
    inputs: [{ name: "password", label: "Password", type: "secret" }],
    steps: [{ action: "click", caption: { text: "Submit the form" }, target: { hint: { surface: "dom" }, locators: [{ value: "Submit" }] } }],
  });
  assert.equal(submit.driver, "browser");
  assert.equal(driverLabel(submit.driver), "Browser");
  assert.equal(submit.confirm, false);
  assert.equal(submit.submit, true);
  assert.equal(consequentialCopy(submit), "Can press submit.");
  assert.equal(submit.inputs[0]?.secret, true);

  const quiet = permissionPreview({
    startUrl: "https://example.com/search",
    inputs: [],
    steps: [{ action: "key", caption: { text: "Open the fixture" }, target: { hint: { surface: "dom" } } }],
  });
  assert.equal(quiet.confirm, false);
  assert.equal(quiet.submit, false);
  assert.equal(consequentialCopy(quiet), "Does not press confirm or submit.");
  assert.equal(permissionPreview({
    steps: [{ action: "click", caption: { text: "submission" }, target: { hint: { surface: "ax" } } }],
  }).driver, "computer-use");
  assert.equal(driverLabel("computer-use"), "Computer use");
  assert.equal(permissionPreview({ startUrl: "https://example.com" }).driver, "browser");
});
