import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AuditTrail, type AuditOrigin } from "../../src/proxy/audit";
import { MacOsExecutor } from "../../src/proxy/macos-exec";
import { MacOsHelper, type AxHit, type AxNode } from "../../src/proxy/os-macos";

const BUNDLE = "com.apple.TextEdit";
const ORIGIN: AuditOrigin = { source: { agent: "test", vendor: "bao", adapter: "mcp-ax" }, raw: { tool: "click" } };

function node(role: string, name: string, actions: string[] = []): AxNode {
  return {
    role, subrole: "", title: "", description: "", identifier: "", name, value: "", actions,
    frame: { x: 10, y: 20, w: 30, h: 40 }, path: [{ role: "AXWindow", name: "Untitled" }], pid: 7, app: BUNDLE, useful: true,
  };
}

/** Answers each helper command from a script and writes a different picture for each `shot`. */
class FakeHelper extends MacOsHelper {
  shots = 0;
  constructor(private readonly answers: Record<string, ((args: string[]) => AxHit) | AxHit[]>) {
    super("/nonexistent/FakeHelper.app");
  }

  override async exec(args: string[]): Promise<AxHit> {
    this.calls.push(args);
    const command = args[0]!;
    if (command === "shot") {
      await writeFile(args[args.indexOf("--out") + 1]!, `png-${++this.shots}`);
      return { ok: true };
    }
    if (command === "nodes") return { ok: true, nodes: [node("AXWindow", "Untitled"), node("AXGroup", "")], geometry: { screen_w: 1440, screen_h: 900, flip_y: false } };
    const answer = this.answers[command];
    if (!answer) throw new Error(`unexpected helper command ${command}`);
    if (typeof answer === "function") return answer(args);
    const next = answer.shift();
    if (!next) throw new Error(`no answer left for ${command}`);
    return next;
  }

  commands(): string[] {
    return this.calls.map((args) => args[0]!).filter((command) => command !== "shot" && command !== "nodes");
  }
}

async function executorWith(t: test.TestContext, helper: FakeHelper): Promise<{ exec: MacOsExecutor; trail: AuditTrail }> {
  const work = await mkdtemp(path.join(tmpdir(), "bao-macos-exec-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const trail = new AuditTrail();
  return { exec: new MacOsExecutor(trail, helper, BUNDLE, work), trail };
}

/** The `--bundle --role --name --path` a helper command names, so a test can see which control it reaches. */
function targetArgs(args: string[], node: AxNode): void {
  assert.deepEqual(args.slice(1, 9), ["--bundle", node.app, "--role", node.role, "--name", node.name, "--path", JSON.stringify(node.path)]);
}

const sha = (text: string) => "sha256:" + createHash("sha256").update(text).digest("hex");

test("observe returns the window picture and records a read with its hash and named nodes", async (t) => {
  const helper = new FakeHelper({});
  const { exec, trail } = await executorWith(t, helper);
  const seen = await exec.observe(ORIGIN);
  assert.equal(seen.png.toString(), "png-1");
  assert.deepEqual(seen.ax, [{ role: "AXWindow", name: "Untitled" }]);
  assert.equal(trail.events.length, 1);
  const [event] = trail.events;
  assert.equal(event?.kind, "read");
  assert.equal(event?.op, "screenshot");
  assert.equal(event?.after?.screenshot, sha("png-1"));
  assert.equal(event?.after?.url, `os://${BUNDLE}`);
});

test("a click on a pressable element presses it and records the act with before and after pictures", async (t) => {
  const button = node("AXButton", "Save", ["AXPress"]);
  const helper = new FakeHelper({ hit: [{ ok: true, useful: true, element: button }], press: [{ ok: true }] });
  const { exec, trail } = await executorWith(t, helper);
  const result = await exec.act({ op: "click", x: 15, y: 25 }, ORIGIN);
  assert.deepEqual(result, { unresolved: false });
  assert.deepEqual(helper.commands(), ["hit", "press"]);
  const press = helper.calls.find((args) => args[0] === "press")!;
  targetArgs(press, button);
  const [event] = trail.events;
  assert.equal(event?.op, "osClick");
  assert.equal(event?.unresolved, undefined);
  assert.deepEqual(event?.provenance, { x: 15, y: 25, space: "screen" });
  assert.equal(event?.os?.role, "AXButton");
  assert.equal(event?.os?.name, "Save");
  assert.equal(event?.before?.screenshot, sha("png-1"));
  assert.equal(event?.after?.screenshot, sha("png-2"));
});

test("a click on a text field with no AXPress focuses it by role and name", async (t) => {
  const field = node("AXTextField", "Title");
  const helper = new FakeHelper({ hit: [{ ok: true, useful: true, element: field }], "focus-role": [{ ok: true }] });
  const { exec } = await executorWith(t, helper);
  assert.deepEqual(await exec.act({ op: "click", x: 1, y: 2 }, ORIGIN), { unresolved: false });
  const focus = helper.calls.find((args) => args[0] === "focus-role")!;
  assert.deepEqual(focus.slice(1), ["--bundle", BUNDLE, "--role", "AXTextField", "--name", "Title"]);
});

test("a click the helper cannot resolve or perform is unresolved, records why, and presses nothing", async (t) => {
  const cases: { name: string; answers: ConstructorParameters<typeof FakeHelper>[0]; reason: string; commands: string[] }[] = [
    { name: "no element", answers: { hit: [{ ok: true, useful: false, reason: "point is outside the window" }] }, reason: "point is outside the window", commands: ["hit"] },
    { name: "no reason", answers: { hit: [{ ok: true, useful: false }] }, reason: "no useful accessibility element", commands: ["hit"] },
    { name: "not pressable", answers: { hit: [{ ok: true, useful: true, element: node("AXImage", "Logo") }] }, reason: "AXImage has no AXPress", commands: ["hit"] },
    {
      name: "press refused",
      answers: { hit: [{ ok: true, useful: true, element: node("AXButton", "Save", ["AXPress"]) }], press: () => { throw new Error("AXPress failed: -25204"); } },
      reason: "AXPress failed: -25204",
      commands: ["hit", "press"],
    },
  ];
  for (const item of cases) {
    const helper = new FakeHelper(item.answers);
    const { exec, trail } = await executorWith(t, helper);
    assert.deepEqual(await exec.act({ op: "click", x: 3, y: 4 }, ORIGIN), { unresolved: true, reason: item.reason }, item.name);
    assert.deepEqual(helper.commands(), item.commands, item.name);
    assert.equal(trail.events.length, 1, item.name);
    assert.equal(trail.events[0]?.op, "osClick", item.name);
    assert.deepEqual(trail.events[0]?.unresolved, { reason: item.reason }, item.name);
    assert.equal(trail.events[0]?.after, undefined, item.name);
  }
});

test("typing sets the focused control's value and marks only a sensitive value", async (t) => {
  for (const [text, sensitive] of [["hello", undefined], ["123-45-6789", true]] as const) {
    const body = node("AXTextArea", "Body");
    const helper = new FakeHelper({ focus: [{ ok: true, useful: true, element: body }], "set-value": [{ ok: true }] });
    const { exec, trail } = await executorWith(t, helper);
    assert.deepEqual(await exec.act({ op: "type", text }, ORIGIN), { unresolved: false });
    const set = helper.calls.find((args) => args[0] === "set-value")!;
    targetArgs(set, body);
    assert.equal(set[set.indexOf("--value") + 1], text);
    assert.equal(trail.events[0]?.op, "osSetValue");
    assert.equal(trail.events[0]?.os?.value, text);
    assert.equal(trail.events[0]?.sensitive, sensitive, text);
  }
});

test("typing with nothing focused focuses the text area first, and is unresolved when that fails too", async (t) => {
  const notes = { ...node("AXTextArea", "Notes"), path: [{ role: "AXWindow", name: "Notes" }, { role: "AXScrollArea", name: "" }] };
  const helper = new FakeHelper({
    focus: [{ ok: true, useful: false }, { ok: true, useful: true, element: notes }],
    "focus-role": [{ ok: true }],
    "set-value": [{ ok: true }],
  });
  const { exec } = await executorWith(t, helper);
  assert.deepEqual(await exec.act({ op: "type", text: "hi" }, ORIGIN), { unresolved: false });
  assert.deepEqual(helper.commands(), ["focus", "focus-role", "focus", "set-value"]);
  const focusRole = helper.calls.find((args) => args[0] === "focus-role")!;
  assert.deepEqual(focusRole.slice(1), ["--bundle", BUNDLE, "--role", "AXTextArea"]);
  targetArgs(helper.calls.find((args) => args[0] === "set-value")!, notes);

  const none = new FakeHelper({ focus: [{ ok: true, useful: false }, { ok: true, useful: false }], "focus-role": () => { throw new Error("no text area"); } });
  const { exec: blind, trail } = await executorWith(t, none);
  const reason = "type has no focused text control";
  assert.deepEqual(await blind.act({ op: "type", text: "hi" }, ORIGIN), { unresolved: true, reason });
  assert.ok(!none.commands().includes("set-value"));
  assert.deepEqual(trail.events[0]?.unresolved, { reason });
});

test("a keypress sends the joined combo and records it, or records the helper's refusal", async (t) => {
  const helper = new FakeHelper({ key: [{ ok: true }] });
  const { exec, trail } = await executorWith(t, helper);
  assert.deepEqual(await exec.act({ op: "keypress", keys: ["cmd", "s"] }, ORIGIN), { unresolved: false });
  const key = helper.calls.find((args) => args[0] === "key")!;
  assert.deepEqual(key.slice(1), ["--bundle", BUNDLE, "--combo", "cmd+s"]);
  assert.equal(trail.events[0]?.op, "osKey");
  assert.equal(trail.events[0]?.os?.key, "cmd+s");

  const refusing = new FakeHelper({ key: () => { throw new Error("key refused"); } });
  const { exec: refused, trail: refusedTrail } = await executorWith(t, refusing);
  assert.deepEqual(await refused.act({ op: "keypress", keys: ["cmd", "q"] }, ORIGIN), { unresolved: true, reason: "key refused" });
  assert.deepEqual(refusedTrail.events[0]?.unresolved, { reason: "key refused" });
});

test("each act gets the next event id in the trail", async (t) => {
  const helper = new FakeHelper({ key: [{ ok: true }, { ok: true }] });
  const { exec, trail } = await executorWith(t, helper);
  await exec.observe(ORIGIN);
  await exec.act({ op: "keypress", keys: ["a"] }, ORIGIN);
  await exec.act({ op: "keypress", keys: ["b"] }, ORIGIN);
  assert.deepEqual(trail.events.map((event) => event.id), ["evt-0", "evt-1", "evt-2"]);
});
