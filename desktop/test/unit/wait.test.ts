import assert from "node:assert/strict";
import test from "node:test";
import { holds, inTime, until } from "../support/wait";

test("until gives back the value it waited for", async () => {
  const reads = [undefined, null, "", "ready"];
  assert.equal(await until("a value", () => reads.shift()), "ready");
});

test("until looks once more after its limit, then fails with what it waited for", async () => {
  let reads = 0;
  await assert.rejects(until("the page", () => { reads++; return false; }, 1), /timed out waiting for the page/);
  assert.equal(reads, 2);
});

test("holds fails as soon as the check turns false", async () => {
  const checks = [true, true, false];
  await assert.rejects(holds("Chrome stays up", () => checks.shift()!, 60_000), /stopped being true: Chrome stays up/);
  await holds("Chrome stays up", () => true, 1);
});

test("inTime passes on the promise's own result and fails when it never settles", async () => {
  assert.equal(await inTime("a reply", Promise.resolve("reply"), 60_000), "reply");
  await assert.rejects(inTime("a reply", Promise.reject(new Error("refused")), 60_000), /refused/);
  await assert.rejects(inTime("a reply", new Promise(() => undefined), 1), /timed out waiting for a reply/);
});

test("the limits run on the real clock in a test that mocks its timers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let reads = 0;
  assert.equal(await until("the second read", () => ++reads === 2), true);
  await assert.rejects(inTime("a reply", new Promise(() => undefined), 1), /timed out waiting for a reply/);
});
