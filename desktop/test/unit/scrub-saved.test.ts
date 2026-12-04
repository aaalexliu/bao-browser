import assert from "node:assert/strict";
import test from "node:test";
import { scrubSaved, type Scrubbed } from "../../../shared/outbound-secrets";
import { STRIPPED_SECRET } from "../../../shared/saved-secrets";

type Stripped = typeof STRIPPED_SECRET;
/** `true` only when type T admits the stripped string, so assigning `true` fails to compile otherwise. */
type AdmitsStripped<T> = Stripped extends T ? true : false;

test("scrubSaved strips whole cells of a secret table column, booleans and objects included", () => {
  const workflow = {
    schema: "bao.workflow/v4",
    inputs: [{ name: "rows", type: "table", default: [{ flag: true, nested: { a: 1 } }] }],
    steps: [{ action: "type", text: { input: "rows" }, sensitive: true }],
  };
  assert.deepEqual(scrubSaved(workflow), { ...workflow, inputs: [{ ...workflow.inputs[0], default: [{ flag: STRIPPED_SECRET, nested: STRIPPED_SECRET }] }] });
  type Cell = (typeof workflow)["inputs"][number]["default"][number];
  const flag: AdmitsStripped<Scrubbed<Cell>["flag"]> = true;
  const nested: AdmitsStripped<Scrubbed<Cell>["nested"]> = true;
  assert.deepEqual([flag, nested], [true, true]);
});

test("scrubSaved strips a secret number argument to the stripped string", () => {
  const args = { value: 123456789 };
  assert.deepEqual(scrubSaved(args, { args }), { value: STRIPPED_SECRET }, "123456789 reads as a social security number");
  const value: AdmitsStripped<Scrubbed<typeof args>["value"]> = true;
  assert.equal(value, true);
});
