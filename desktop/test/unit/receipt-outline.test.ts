import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { receiptOutline, type OutlineRun, type OutlineStep } from "../../src/app/browser/receipt-outline";
import { runReceipt, runsList, runStatusGlyph, type RunSummary } from "../../src/app/browser/views";
import { inspectRunView } from "../../src/mcp/run-view";
import { Library } from "../../src/v1/store";

function step(input: {
  label: string;
  status?: string;
  command?: string;
  args?: string[];
  title?: string;
  url?: string;
  summary?: string;
  stderr?: string;
  shot?: string;
  shotNote?: string;
  at?: number;
  target?: string;
}): OutlineStep {
  return {
    status: input.status || "passed",
    label: input.label,
    caption: input.target ? { text: input.label, citation: { text: input.target } } : undefined,
    startedAt: input.at,
    endedAt: input.at === undefined ? undefined : input.at + 200,
    afterShot: input.shot,
    shotNote: input.shotNote,
    summary: input.title || input.url || input.summary ? { text: input.summary, page: { title: input.title, url: input.url } } : undefined,
    native: input.command ? {
      command: input.command,
      args: input.args,
      results: input.stderr ? [{ stderr: input.stderr, stdout: "", exitCode: 1 }] : undefined,
    } : undefined,
  };
}

function receipt(run: OutlineRun): string {
  return runReceipt({
    view: "receipt",
    run: {
      id: run.id || "run",
      workflowId: "agent-browser",
      name: "Receipt",
      status: run.status || "passed",
      at: run.at ?? 1_000,
      kind: "capture",
      stepCount: run.steps?.length || 0,
      modelCalls: null,
    },
    reason: run.envelope?.reason,
    steps: [],
    stepOffset: 0,
    nextStepOffset: null,
  } as unknown as ReturnType<typeof inspectRunView>, "Receipt", run as never);
}

function stepList(html: string): string {
  return html.match(/<div class="receipt-chapters">[\s\S]*?<\/section><\/div><\/div>/)?.[0] || "";
}

for (const [verb, expected] of [
  ["list", "Listed tabs"],
  ["new", "Opened a new tab"],
  ["close", "Closed a tab"],
  ["2", "Switched tab"],
] as const) {
  test(`receipt tab ${verb} overrides stale labels in the step list and inspector`, () => {
    const run: OutlineRun = { steps: [step({ label: "Switch tab", command: "tab", args: [verb, "--json"], title: "Tabs", url: "https://fixture.test/tabs" })] };
    assert.deepEqual(receiptOutline(run).chapters[0]?.rows, [{ step: 1, line: expected, status: "passed" }]);
    const html = receipt(run);
    assert.ok(stepList(html).includes(expected));
    assert.ok(html.includes(`<strong>${expected}</strong>`));
    assert.ok(html.includes(`tab · ${verb} · --json`));
    assert.doesNotMatch(html, /Switch tab/);
    const failed = receipt({ steps: [step({ label: "Switch tab", status: "failed", command: "tab", args: [verb] })] });
    assert.match(stepList(failed), new RegExp(`<li data-step="1" class="failed">[\\s\\S]*?${expected}`), "the failed step shows as failed in the step list");
    assert.doesNotMatch(failed, /Steps not passed/);
    assert.doesNotMatch(failed, /Switch tab/);
  });
}

for (const [args, expected, wrong] of [
  [["--json", "close", "t2"], "Closed a tab", "Listed tabs"],
  [["--json", "new"], "Opened a new tab", "Listed tabs"],
  [["--quiet", "list"], "Listed tabs", "Switched tab"],
  [["--session", "name", "close", "t2"], "Closed a tab", "Switched tab"],
  [["--json", "true", "close", "t2"], "Closed a tab", "Listed tabs"],
] as const) {
  test(`receipt tab ${args.join(" ")} names the verb after flags`, () => {
    const recorded = [...args];
    const run: OutlineRun = { steps: [step({ label: "Switch tab", command: "tab", args: recorded, title: "Tabs", url: "https://fixture.test/tabs" })] };
    assert.deepEqual(receiptOutline(run).chapters[0]?.rows, [{ step: 1, line: expected, status: "passed" }]);
    const html = receipt(run);
    assert.ok(stepList(html).includes(expected));
    assert.ok(html.includes(`<strong>${expected}</strong>`));
    assert.ok(html.includes(`tab · ${recorded.join(" · ")}`));
    assert.equal(html.includes(wrong), false);
    assert.doesNotMatch(html, /Switch tab/);
    const failed = receipt({ steps: [step({ label: "Switch tab", status: "failed", command: "tab", args: recorded })] });
    assert.match(stepList(failed), new RegExp(`<li data-step="1" class="failed">[\\s\\S]*?${expected}`), "the failed step shows as failed in the step list");
    assert.equal(failed.includes(wrong), false);
    assert.doesNotMatch(failed, /Switch tab/);
  });
}

test("recorded run icons stay neutral unless a step failed", () => {
  const run: RunSummary = { id: "tabs", workflowId: "agent-browser", kind: "capture", pageEngine: "agent-browser", status: "passed" };
  const neutral = runsList([{ ...run, steps: [{ id: "list", status: "passed" }] }]);
  assert.ok(neutral.includes(`<span class="run-glyph recorded" aria-hidden="true">${runStatusGlyph("recorded")}</span>`));
  assert.notEqual(runStatusGlyph("recorded"), runStatusGlyph("passed"));
  for (const selected of ["", "tabs"]) {
    const failed = runsList([{ ...run, steps: [{ id: "close", status: "failed" }, { id: "list", status: "passed" }] }], selected);
    assert.ok(failed.includes(`<span class="run-glyph failed" aria-hidden="true">${runStatusGlyph("failed")}</span>`));
    assert.match(failed, /Recorded as passed/);
    assert.match(failed, /1 failed/);
  }
});

test("a pizza run shows its pages, clicks, and the agent's own words", () => {
  const run: OutlineRun = {
    id: "pizza-shaped",
    status: "passed",
    at: 10_000,
    done: ["Added Ceres Mott St"],
    envelope: { status: "passed", reason: "Created a list and verified it shows exactly 3 places." },
    steps: [
      step({ label: "Open www.google.com/maps", command: "open", args: ["https://www.google.com/maps"], title: "Google Maps", url: "https://www.google.com/maps", at: 11_000 }),
      step({ label: "Click Saved", target: "Saved", status: "failed", command: "click", args: ["@e1"], title: "Google Gemini", url: "https://gemini.google.com/app", stderr: "✗ Could not locate element with role=button name=Saved", at: 12_000 }),
      step({ label: "Click Saved", target: "Saved", command: "click", args: ["@e2"], title: "Google Maps", url: "https://www.google.com/maps", at: 13_000 }),
      step({ label: "Type", command: "fill", args: ["@e3", "nytimes pizza"], title: "Untitled list - Google Maps", url: "https://www.google.com/maps/search/nytimes+pizza", at: 14_000 }),
      step({ label: "Type", command: "fill", args: ["@e4", "Ceres Mott St"], title: "Google Maps", url: "https://www.google.com/maps/search/ceres", at: 15_000 }),
      step({ label: "Click Ceres pizza", target: "Ceres pizza", command: "click", args: ["@e5"], title: "Google Maps", url: "https://www.google.com/maps/search/ceres", at: 16_000 }),
      step({ label: "Type", command: "fill", args: ["@e6", "Amore Pizza 30-27 Stratton Street"], title: "Google Maps", url: "https://www.google.com/maps/search/amore", at: 17_000 }),
      step({ label: "Click Amore Pizza 30-27 Stratton Street Flushing Queens", target: "Amore Pizza 30-27 Stratton Street Flushing Queens", command: "click", args: ["@e7"], title: "Amore Pizza - Google Maps", url: "https://www.google.com/maps/place/Amore", shot: "amore.png", at: 18_000 }),
      step({ label: "Type", command: "fill", args: ["@e8", "Brooklyn DOP 237 5th Ave"], title: "Google Maps", url: "https://www.google.com/maps/search/brooklyn", at: 19_000 }),
      step({ label: "Click Brooklyn DOP 237 5th Ave", target: "Brooklyn DOP 237 5th Ave", command: "click", args: ["@e9"], title: "Brooklyn DOP - Google Maps", url: "https://www.google.com/maps/place/Brooklyn", shot: "brooklyn.png", at: 20_000 }),
      step({ label: "Click nytimes pizza Private · 3 places", target: "nytimes pizza Private · 3 places", command: "click", args: ["@e10"], title: "nytimes pizza - Google Maps", url: "https://www.google.com/maps/placelists/1", shot: "list.png", at: 21_000 }),
    ],
  };
  const outline = receiptOutline(run);
  assert.equal(outline.pageTitle, "nytimes pizza - Google Maps");
  assert.equal(outline.shot?.file, "list.png");
  assert.equal(outline.shot?.label, "nytimes pizza - Google Maps");
  assert.equal(outline.chapters.some((chapter) => chapter.title === "Amore Pizza" && chapter.clicks.some((click) => click.label.includes("Amore Pizza") && click.status === "passed")), true);
  assert.equal(outline.chapters.some((chapter) => chapter.title.endsWith("Google Maps") && chapter.title !== "Google Maps"), false);
  assert.equal(outline.chapters.some((chapter) => chapter.clicks.some((click) => click.label === "Click Ceres pizza" && click.status === "passed")), true);
  assert.equal(outline.chapters.flatMap((chapter) => chapter.rows).find((row) => row.status === "failed")?.line, 'Clicked "Saved"');

  const html = receipt(run);
  assert.match(html, /Last recorded page: nytimes pizza - Google Maps\./);
  assert.doesNotMatch(html.split('id="receipt-details"')[0]!, /\d+ passed\.|\d+ failed|Steps not passed/, "failed steps are not the headline");
  assert.match(html, /Agent said[\s\S]*Created a list and verified it shows exactly 3 places\./);
  assert.match(html, /Agent listed[\s\S]*Added Ceres Mott St/);
  assert.match(stepList(html), /Clicked &quot;Ceres pizza&quot;/);
  assert.match(stepList(html), /Typed &quot;nytimes pizza&quot; into a text field/);
  assert.match(stepList(html), /Opened https:\/\/www\.google\.com\/maps/);
  const listed = stepList(html);
  assert.equal(listed.match(/<li data-step="\d+"/g)?.length, run.steps?.length, "every step has a row");
  assert.deepEqual([...listed.matchAll(/class="receipt-chapter-title">([^<]*)<\/span><span class="receipt-range">([^<]*)</g)].map((found) => `${found[1]}: ${found[2]}`).slice(0, 3), ["Google Maps: Step 1", "Google Gemini: Step 2", "Google Maps: Step 3"]);
  assert.match(listed, /<li data-step="2" class="failed"><button type="button" class="receipt-step" data-receipt-step="2"><span class="receipt-step-number">2<\/span><span class="receipt-step-line">Clicked &quot;Saved&quot;<\/span>/);
  assert.match(listed, /<li data-step="11" data-picture="\/api\/runs\/pizza-shaped\/shots\/list\.png">/, "a row carries its step's picture for the player");
  const player = html.match(/<section class="receipt-player"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(player, /data-steps="11"/);
  assert.deepEqual([...player.matchAll(/class="player-mark" data-receipt-step="(\d+)" style="left:([\d.]+)%" title="([^"]*)"/g)].map((found) => found.slice(1, 4)).slice(0, 4), [
    ["1", "0.00", "Google Maps"], ["2", "10.00", "Google Gemini"], ["3", "20.00", "Google Maps"], ["4", "30.00", "Untitled list"],
  ], "the bar has a mark where each chapter starts");
  assert.equal(player.match(/class="player-mark"/g)?.length, listed.match(/class="receipt-chapter-title"/g)?.length);
  assert.ok(html.indexOf('class="receipt-proof"') < html.indexOf('id="receipt-player"') && html.indexOf('id="receipt-player"') < html.indexOf('class="receipt-chapters"'), "the player sits between the proof shot and the step list");
  assert.match(stepList(html), /Step 2/);
  assert.doesNotMatch(stepList(html), /@e5|#|4–4|4-4/);
  assert.match(html, /Recorded as passed/);
  assert.doesNotMatch(html, /class="run-state passed"/);
  const proof = html.match(/<figure class="receipt-proof">[\s\S]*?<\/figure>/)?.[0] || "";
  assert.match(proof, /<button type="button" class="receipt-proof-open" data-full-picture="\/api\/runs\/pizza-shaped\/shots\/list\.png"[^>]*><img src="\/api\/runs\/pizza-shaped\/shots\/list\.png" alt="nytimes pizza - Google Maps"><\/button>/, "the last page is a button that opens it full size");
  assert.doesNotMatch(proof, /receipt-proof-note/, "a picture of the page it names needs no note");
  const order = ["Agent said", "What got done", "Agent listed", 'class="receipt-proof"', 'class="receipt-chapters"', 'id="receipt-details"', "Command inspector"].map((part) => html.indexOf(part));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "the agent's words, what got done, the last page, the steps, then the closed details with the inspector");
  assert.ok(order[0]! > 0);
  assert.doesNotMatch(html, /id="receipt-details" open/, "details start closed");
  assert.doesNotMatch(html, /the agent claimed|not confirmed|Submitted|Confirmation was not captured|Submission was not observed|Saved draft/i);
  assert.doesNotMatch(html, /<h3 id="receipt-step-heading" class="section"/);
  assert.match(html, /Command inspector/);
  assert.doesNotMatch(html, /Next steps|Previous steps/);
  assert.match(html, /data-search="[^"]*fill @e8 Brooklyn DOP 237 5th Ave/);
});

test("a form lists every passed fill in order and hides email", () => {
  const steps = [
    step({ label: "Type into \"Name\"", command: "fill", args: ["@name", "Ada Lovelace"], title: "Order", url: "https://fixture.test/order" }),
    step({ label: "Type into \"Email\"", command: "fill", args: ["@email", "ada@fixture.test"], title: "Order", url: "https://fixture.test/order" }),
    step({ label: "Type into \"Email\"", command: "fill", args: ["@email", "other@bad.test"], status: "failed", title: "Order", url: "https://fixture.test/order" }),
    step({ label: "Type into \"Password\"", command: "fill", args: ["@password", "s3cret-value"], title: "Order", url: "https://fixture.test/order" }),
    step({ label: "Type into \"Note\"", command: "fill", args: ["@note", "old note"], title: "Order", url: "https://fixture.test/order" }),
    step({ label: "Type into \"Note\"", command: "fill", args: ["@note", ""], title: "Order", url: "https://fixture.test/order" }),
    step({ label: "Type into \"Notes\"", command: "type", args: ["@notes", "Thank you for your help"], title: "Order", url: "https://fixture.test/order", summary: "Typed \"Thank you for your help\" into \"Notes\"." }),
    step({ label: "Click Submit", target: "Submit", command: "click", args: ["@submit"], title: "Order", url: "https://fixture.test/order" }),
    step({ label: "Read the page", command: "snapshot", title: "Thank you. Your order could not be submitted.", url: "https://fixture.test/thanks" }),
  ];
  const outline = receiptOutline({ status: "passed", steps });
  assert.equal(outline.pageTitle, "Thank you. Your order could not be submitted.");
  assert.equal(outline.chapters.length, 2);
  assert.deepEqual(outline.chapters[0]?.fields.map((field) => [field.label, field.value]), [
    ["Name", "Ada Lovelace"],
    ["Email", "Hidden"],
    ["Password", "Hidden"],
    ["Note", "old note"],
    ["Note", "Cleared"],
  ]);
  assert.equal(outline.chapters[0]?.clicks[0]?.label, "Click Submit");
  assert.equal(outline.chapters[0]?.clicks[0]?.status, "passed");
  const html = receipt({ id: "synthetic-form", status: "passed", steps });
  assert.match(html, /<p class="receipt-recorded">Last recorded page: Thank you\. Your order could not be submitted\.<\/p>/);
  assert.doesNotMatch(html, /submitted\.\./);
  assert.match(stepList(html), /old note[\s\S]*Cleared/);
  assert.doesNotMatch(stepList(html), /ada@fixture\.test|other@bad\.test|s3cret-value|Thank you for your help/);
  assert.match(html, /<details><summary>Evidence<\/summary>[\s\S]*fill @email Hidden/);
  assert.match(html, /<details><summary>Evidence<\/summary>[\s\S]*fill @password Hidden/);
  assert.doesNotMatch(html, /ada@fixture\.test|s3cret-value/);
  assert.doesNotMatch(html, /<h3>Submitted<\/h3>|Saved draft|Confirmation was not captured|Submission was not observed/);
});

test("a ten-place run reads as the page's clicks", () => {
  const steps: OutlineStep[] = [];
  for (let n = 1; n <= 10; n++) {
    const name = `Place ${n} Example Street`;
    steps.push(step({ label: "Type", command: "fill", args: ["@search", name], title: "Google Maps", url: "https://www.google.com/maps" }));
    steps.push(step({ label: `Click ${name}`, target: name, command: "click", args: [`@e${n}`], title: "Google Maps", url: "https://www.google.com/maps", shot: n === 10 ? "last.png" : undefined }));
  }
  steps.splice(2, 0, step({ label: "Type", command: "fill", args: ["@search", "Missing Place Road"], title: "Google Maps", url: "https://www.google.com/maps" }));
  const outline = receiptOutline({ status: "passed", steps });
  assert.equal(outline.chapters.length, 1);
  assert.equal(outline.chapters[0]?.fields.at(-1)?.value, "Place 10 Example Street");
  assert.equal(outline.chapters[0]?.clicks.length, 10);
  assert.equal(outline.chapters[0]?.clicks[0]?.label, "Click Place 1 Example Street");
  assert.equal(outline.chapters[0]?.clicks[9]?.status, "passed");
  const html = receipt({ status: "passed", steps });
  assert.equal(stepList(html).match(/Clicked &quot;Place \d+ Example Street&quot;/g)?.length, 10);
  assert.doesNotMatch(html, /not confirmed|selected|entries were|Submitted/);
  const noPage = stepList(receipt({
    status: "passed",
    steps: [step({ label: "Read fixture", command: "snapshot" }), step({ label: "Read fixture", command: "snapshot" })],
  }));
  assert.equal(noPage.match(/<li data-step="\d+"/g)?.length, 2, "steps with no recorded page are still listed");
  assert.doesNotMatch(noPage, /receipt-chapter-title/, "and get no chapter heading");
});

test("passed fills stay in order, including css targets and a repeated email", () => {
  const html = receipt({
    status: "passed",
    steps: [
      step({ label: "Type", command: "fill", args: ["#name", "Ada"], title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type", command: "fill", args: ["#city", "London"], title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type into \"Email\"", command: "fill", args: ["@email", "ada@fixture.test"], title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type into \"Email\"", command: "fill", args: ["@email", "grace@fixture.test"], title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type into \"Email\"", command: "fill", args: ["@email", "other@bad.test"], status: "failed", title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type into \"Email\"", command: "fill", args: ["@email", "pending@fixture.test"], status: "pending", title: "Order", url: "https://fixture.test/order" }),
    ],
  });
  const listed = stepList(html);
  assert.match(listed, /Ada[\s\S]*London/);
  assert.equal(listed.match(/Typed a hidden value into Email/g)?.length, 4);
  assert.match(listed, /class="failed"/);
  assert.doesNotMatch(listed, /Cleared Email/);
  assert.doesNotMatch(listed, /other@bad\.test|pending@fixture\.test|ada@fixture\.test|grace@fixture\.test/);
  const evidence = html.match(/<details><summary>Evidence<\/summary>[\s\S]*?<\/details>/g)?.join("\n") || "";
  assert.equal(evidence.match(/fill @email Hidden/g)?.length, 4);
  assert.doesNotMatch(evidence, /ada@fixture\.test|grace@fixture\.test|other@bad\.test|pending@fixture\.test/);
  assert.doesNotMatch(listed, /other@bad\.test/);
});

test("a fill with a trailing option uses the positional value", () => {
  const html = receipt({
    status: "passed",
    steps: [
      step({ label: "Type into \"Name\"", command: "fill", args: ["@name", "Ada", "--json"], title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type into \"City\"", command: "fill", args: ["@city", "", "--json"], title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type into \"Password\"", command: "fill", args: ["@password", "s3cret-value", "--json"], title: "Order", url: "https://fixture.test/order" }),
    ],
  });
  const listed = stepList(html);
  assert.match(listed, /Ada/);
  assert.match(listed, /Cleared/);
  assert.doesNotMatch(listed, /--json|s3cret-value/);
  const preview = (html.match(/<li id="receipt-step-[\s\S]*?<\/li>/g) || []).map((row) => row.split("<details>")[0]).join("\n");
  assert.match(preview, /fill · @name · Ada · --json/);
  assert.match(preview, /fill · @password · Hidden · --json/);
  assert.doesNotMatch(preview, /s3cret-value/);
  const search = preview.match(/data-search="[^"]*"/g)?.join("\n") || "";
  assert.match(search, /Ada/);
  assert.match(search, /Hidden/);
  assert.doesNotMatch(search, /s3cret-value/);
  assert.match(html, /<details><summary>Evidence<\/summary>[\s\S]*fill @password Hidden --json/);
  assert.doesNotMatch(html, /s3cret-value/);
});

test("the same control on two query pages stays two fields", () => {
  const outline = receiptOutline({
    status: "passed",
    steps: [
      step({ label: "Type into \"Name\"", command: "fill", args: ["@e3", "Ada Lovelace"], title: "Application", url: "https://fixture.test/apply?person=applicant" }),
      step({ label: "Type into \"Email\"", command: "fill", args: ["@email", "ada@fixture.test"], title: "Application", url: "https://fixture.test/apply?person=applicant" }),
      step({ label: "Type into \"Name\"", command: "fill", args: ["@e3", "Grace Hopper"], title: "Application", url: "https://fixture.test/apply?person=reference#end" }),
    ],
  });
  assert.equal(outline.chapters.length, 2);
  assert.equal(outline.chapters[0]?.url, "https://fixture.test/apply?person=applicant");
  assert.equal(outline.chapters[1]?.url, "https://fixture.test/apply?person=reference#end");
  assert.deepEqual(outline.chapters.map((chapter) => chapter.fields.find((field) => field.label === "Name")?.value), ["Ada Lovelace", "Grace Hopper"]);
});

test("a long ten-place report appears once under Agent said", async () => {
  const places = Array.from({ length: 10 }, (_, index) => `Place ${index + 1} at ${100 + index} Example Street, Springfield, Massachusetts`);
  const report = `Added these 10 places: ${places.join("; ")}.`;
  assert.ok(report.length > 500);
  const root = await mkdtemp(path.join(tmpdir(), "bao-receipt-report-"));
  try {
    const library = new Library(root);
    library.saveRun({
      id: "ten-places",
      workflowId: "agent-browser",
      kind: "capture",
      pageEngine: "agent-browser",
      status: "passed",
      at: 1_000,
      heals: [],
      steps: places.map((place, index) => ({
        id: `command-${index + 1}`,
        status: "passed",
        label: `Click ${place}`,
        native: { command: "click", args: [`@e${index + 1}`] },
      })),
      envelope: { status: "passed", reason: report },
    } as never);
    const html = runReceipt(inspectRunView(library, { run_id: "ten-places" }), "Ten places", library.readRun("ten-places") as never);
    const said = html.match(/<p class="receipt-claim">[\s\S]*?<\/p>/)?.[0] || "";
    const head = report.slice(0, 80);
    assert.equal(said.includes(`<span class="receipt-label">Agent said</span> ${report}`), true);
    assert.equal(html.split(head).length - 1, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a replay read-back is shown as a read-back", () => {
  const run: OutlineRun = {
    id: "replay-read",
    status: "passed",
    at: 1_000,
    steps: [{ id: "step-1", status: "passed", startedAt: 1_000, endedAt: 1_200 }],
    receipts: [{ stepId: "step-1", source: "heading", expected: "Thank you. Order submitted", actual: "Thank you. Order submitted", pass: true }],
  };
  const outline = receiptOutline(run);
  assert.deepEqual(outline.readBack, ["Read back from the page, heading: \"Thank you. Order submitted\""]);
  const outcome = receipt(run).match(/<section class="receipt-done"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(outcome, /Read back from the page, heading: &quot;Thank you\. Order submitted&quot;/);
  assert.doesNotMatch(outcome, /No page title or confirmation was recorded|Submitted/);
});

test("a task-tab fallback is captioned as the other tab", () => {
  const note = "The active tab could not be pictured, so Bao kept a picture of its task tab.";
  const run: OutlineRun = {
    status: "passed",
    steps: [
      step({ label: "Click Amore Pizza", command: "click", args: ["@amore"], title: "Amore Pizza - Google Maps", url: "https://www.google.com/maps/place/amore", shot: "fallback.png", shotNote: note }),
    ],
  };
  const outline = receiptOutline(run);
  assert.equal(outline.pageTitle, "Amore Pizza - Google Maps");
  assert.equal(outline.shot?.file, "fallback.png");
  assert.equal(outline.shot?.label, note);
  const html = receipt(run);
  assert.match(html, /Last recorded page: Amore Pizza - Google Maps\./);
  assert.match(html, /alt="The active tab could not be pictured, so Bao kept a picture of another tab\."><figcaption>The active tab could not be pictured, so Bao kept a picture of another tab\.<\/figcaption>/);
  assert.doesNotMatch(html, /task tab/);
  assert.doesNotMatch(html, /alt="Amore Pizza - Google Maps"|alt="Click Amore Pizza"/);
  const titled = receipt({
    status: "passed",
    steps: [step({
      label: "Click Save",
      command: "click",
      args: ["@save"],
      title: "Review a task tab",
      url: "https://fixture.test/task",
      shot: "title.png",
      shotNote: "Kept the picture titled Review a task tab.",
    })],
  });
  assert.match(titled, /alt="Kept the picture titled Review a task tab\."/);
  assert.match(titled, /Last recorded page: Review a task tab\./);
});

test("an inspector keeps the label and read-back past the first page", () => {
  const steps = Array.from({ length: 21 }, (_, index) => ({
    id: `step-${index + 1}`,
    label: index === 20 ? "Open the last report" : `Open report ${index + 1}`,
    status: "passed" as const,
    startedAt: 1_000 + index,
    endedAt: 1_200 + index,
  }));
  const html = runReceipt({
    view: "receipt",
    run: {
      id: "replay-long",
      workflowId: "bill",
      name: "Bill",
      status: "passed",
      at: 1_000,
      kind: "replay",
      stepCount: 21,
      modelCalls: null,
    },
    steps: steps.slice(0, 20).map((item) => ({ id: item.id, index: Number(item.id.slice(5)), label: "Step", status: "passed", durationMs: 200, picturesAllowed: true })),
    stepOffset: 0,
    nextStepOffset: 20,
  } as unknown as ReturnType<typeof inspectRunView>, "Bill", {
    id: "replay-long",
    workflowId: "bill",
    kind: "replay",
    status: "passed",
    at: 1_000,
    steps,
    receipts: [{ stepId: "step-21", source: "heading", expected: "Done", actual: "Done", pass: true }],
  });
  assert.match(html, /<strong>Open the last report<\/strong>/);
  assert.match(html, /Read back from the page, heading: expected &quot;Done&quot;, saw &quot;Done&quot;\. It matches\./);
  assert.doesNotMatch(html, /submitted\. matches\./);
  assert.match(html, /data-search="[^"]*Open the last report/);
  assert.doesNotMatch(html, /Next steps|Previous steps/);
  assert.match(stepList(html), /<li data-step="21"><div class="receipt-step"><span class="receipt-step-number">21<\/span><span class="receipt-step-line">Open the last report<\/span>/, "the step list names a step by its recorded label");
  assert.doesNotMatch(stepList(html), /Recorded step|receipt-chapter-title/);
});

test("a replay with a recorded page shows that page as a chapter", () => {
  const html = receipt({
    id: "replay-page",
    status: "passed",
    steps: [
      step({ label: "Open the confirmation", command: "click", args: ["@confirm"], title: "Thank you - Order", url: "https://fixture.test/thanks", at: 1_000 }),
    ],
  });
  assert.match(html, /class="receipt-chapter-title">Thank you - Order<\/span><span class="receipt-range">Step 1</);
  assert.match(html, /Clicked Open the confirmation/);
  assert.doesNotMatch(html, /Clicked a button|Clicked &quot;Open the confirmation&quot;/);
  assert.match(html, /Step 1/);
});

test("ten distinct place pages drop the repeated site suffix and name the step", () => {
  const steps = Array.from({ length: 10 }, (_, index) => {
    const name = `Place ${index + 1} Example Street`;
    return [
      step({ label: "Type", command: "fill", args: ["@search", name], title: "Google Maps", url: "https://www.google.com/maps" }),
      step({ label: `Click ${name}`, target: name, command: "click", args: [`@e${index + 1}`], title: `${name} - Google Maps`, url: `https://www.google.com/maps/place/${index + 1}` }),
    ];
  }).flat();
  const html = receipt({ status: "passed", steps });
  const listed = stepList(html);
  assert.equal(listed.match(/Steps \d+-\d+|Step \d+/g)?.length, 20);
  assert.match(listed, /Step 1/);
  assert.doesNotMatch(listed, /\d+-\d+|\d+–\d+/);
  assert.doesNotMatch(listed, /- Google Maps/);
  assert.match(listed, /Place 10 Example Street/);
  assert.match(listed, /Typed &quot;Place 1 Example Street&quot; into a text field/);
  assert.match(listed, /Clicked &quot;Place 1 Example Street&quot;/);
  assert.doesNotMatch(listed, /@search|@e1/);
});

test("a short replay does not say it took 0 s, and agent words are labeled", () => {
  const html = runsList([
    {
      id: "replay-short",
      workflowId: "bill",
      status: "passed",
      kind: "replay",
      at: 1_000,
      steps: [
        { id: "step-1", status: "passed", startedAt: 1_000, endedAt: 1_200 },
        { id: "step-2", status: "failed", startedAt: 1_200, endedAt: 1_400 },
      ],
    },
    {
      id: "agent-long",
      workflowId: "agent-browser",
      kind: "capture",
      pageEngine: "agent-browser",
      status: "passed",
      at: 2_000,
      task: "Add ten places",
      envelope: { status: "passed", reason: "Added these 10 places: " + "Place Example Street, Springfield. ".repeat(12) },
      steps: [{ id: "step-1", status: "passed", startedAt: 2_000, endedAt: 3_000 }],
    },
    {
      id: "agent-field",
      workflowId: "agent-browser",
      kind: "capture",
      pageEngine: "agent-browser",
      status: "passed",
      at: 3_000,
      envelope: { status: "passed", reason: "Set first_name on the form." },
      steps: [{ id: "step-1", status: "passed", startedAt: 3_000, endedAt: 4_000 }],
    },
  ]);
  assert.match(html, /under 1 s/);
  assert.doesNotMatch(html, /0 s/);
  assert.match(html, /class="run-state recorded">Recorded as passed<\/span> <span class="run-state failed">1 failed<\/span>/);
  assert.doesNotMatch(html, /class="run-state passed"|class="run-glyph passed"/);
  assert.match(html, /class="run-agent">Agent said: Added these 10 places/);
  assert.match(html, /data-open-run="agent-field"[\s\S]*?class="run-agent">Agent said: Set first_name on the form\./);
  assert.doesNotMatch(html, /Agent said: Set Bao stopped/);
});

test("step rows follow the recorded command, including a failed fill and a typed Cleared", () => {
  const sequence = receipt({
    status: "passed",
    steps: [
      step({ label: "Open example.com", command: "open", args: ["https://example.com"], title: "Example", url: "https://example.com" }),
      step({ label: "Read the page", command: "snapshot", title: "Example", url: "https://example.com" }),
      step({ label: "Type into \"Name\"", command: "fill", args: ["@name", "Ada"], title: "Example", url: "https://example.com" }),
      step({ label: "Press Enter", command: "press", args: ["Enter"], title: "Example", url: "https://example.com" }),
      step({ label: "Click \"Save\"", target: "Save", command: "click", args: ["@save"], title: "Example", url: "https://example.com" }),
      step({ label: "Click \"Save [draft]\"", target: "Save [draft]", command: "click", args: ["@draft"], title: "Example", url: "https://example.com" }),
      step({ label: "Click the checkbox", command: "click", args: ["@box"], title: "Example", url: "https://example.com" }),
      step({ label: "", command: "click", args: [".copy-link-button"], title: "Example", url: "https://example.com" }),
    ],
  });
  const listed = stepList(sequence);
  assert.match(listed, /Opened https:\/\/example\.com/);
  assert.match(listed, /Typed &quot;Ada&quot; into Name/);
  assert.match(listed, /Pressed &quot;Enter&quot;/);
  assert.match(listed, /Clicked &quot;Save&quot;/);
  assert.match(listed, /Clicked &quot;Save \[draft\]&quot;/);
  assert.doesNotMatch(listed, /Clicked &quot;&quot;Save&quot;&quot;/);
  assert.match(listed, /<span class="receipt-step-line">Clicked the checkbox<\/span>/);
  assert.match(listed, /<span class="receipt-step-line">Clicked<\/span>/);
  assert.doesNotMatch(listed, /Clicked &quot;the checkbox&quot;/);
  assert.doesNotMatch(listed, /Clicked a button|Clicked a link/);
  assert.match(listed, /<li data-step="2"><div class="receipt-step"><span class="receipt-step-number">2<\/span><span class="receipt-step-line">Read the page<\/span>/, "a step that changed nothing is listed too");
  assert.doesNotMatch(listed, /Opened Example/);

  const failed = receipt({
    status: "failed",
    steps: [
      step({ label: "Type into \"Name\"", command: "fill", args: ["@name", "Ada"], status: "failed", title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type into \"Status\"", command: "fill", args: ["@status", "Cleared"], title: "Order", url: "https://fixture.test/order" }),
      step({ label: "Type into \"Note\"", command: "fill", args: ["@note", ""], title: "Order", url: "https://fixture.test/order" }),
    ],
  });
  const form = stepList(failed);
  assert.match(failed, /class="receipt-recorded-status run-state failed">Recorded as failed/);
  assert.match(form, /<li data-step="1" class="failed"><div class="receipt-step"><span class="receipt-step-number">1<\/span><span class="receipt-step-line">Typed &quot;Ada&quot; into Name<\/span><span class="receipt-status run-state failed">Failed<\/span>/);
  assert.match(form, /Typed &quot;Cleared&quot; into Status/);
  assert.match(form, /Cleared Note/);
  assert.doesNotMatch(form, /Cleared Status/);
  assert.doesNotMatch(form, /Opened /);

  const read = receipt({
    status: "passed",
    steps: [step({ label: "Read the page", command: "snapshot", title: "Example", url: "https://example.com" })],
  });
  assert.match(stepList(read), /Read the page/);
  assert.doesNotMatch(stepList(read), /Opened /);
  const waited = receipt({
    status: "passed",
    steps: [step({ label: "Wait for you to sign in", command: "wait_for_owner", title: "Example", url: "https://example.com" })],
  });
  assert.match(stepList(waited), /Waited/);
  assert.doesNotMatch(stepList(waited), /Opened /);
});

test("a step list words eval, get and wait as sentences, not the bare command an older run stored as its label", () => {
  const lines = stepList(receipt({
    status: "passed",
    steps: [
      step({ label: "eval", command: "eval", args: ["document.title"], title: "Hacker News", url: "https://news.ycombinator.com/" }),
      step({ label: "get", command: "get", args: ["title"], title: "Hacker News", url: "https://news.ycombinator.com/" }),
      step({ label: "wait", command: "wait", args: ["--text", "Saved"], title: "Hacker News", url: "https://news.ycombinator.com/" }),
    ],
  })).match(/receipt-step-line">[^<]*/g)?.map((line) => line.replace('receipt-step-line">', ""));
  assert.deepEqual(lines, ["Ran a script on the page", "Read from the page", "Waited"]);
});

test("the step list words an unfinished step as the inspector does", () => {
  const listed = stepList(receipt({
    id: "stopped",
    status: "failed",
    steps: [
      { id: "a", status: "passed", label: "Open example.com", startedAt: 1_000, endedAt: 1_200 },
      { id: "b", status: "pending", label: "Click Save", startedAt: 1_300 },
      { id: "c", status: "pending", label: "Read the page" },
    ],
  }));
  assert.match(listed, /Clicked Save<\/span><span class="receipt-status">did not finish</);
  assert.match(listed, /Read the page<\/span><span class="receipt-status">not reached</);
  assert.doesNotMatch(listed, /pending/);
});

test("steps before the first recorded page are listed under no chapter", () => {
  const outline = receiptOutline({
    status: "passed",
    steps: [
      step({ label: "Listed tabs", command: "tab", args: ["list"] }),
      step({ label: "Open example.com", command: "open", args: ["https://example.com"], title: "Example", url: "https://example.com" }),
      step({ label: "Read the page", command: "snapshot" }),
    ],
  });
  assert.deepEqual(outline.chapters.map((chapter) => [chapter.title, chapter.start, chapter.end, chapter.rows.map((row) => row.step)]), [
    ["", 1, 1, [1]],
    ["Example", 2, 3, [2, 3]],
  ]);
});

test("a run with one step, or with no picture, has no player and plain rows", () => {
  const one = receipt({ id: "one", status: "passed", steps: [step({ label: "Open example.com", command: "open", args: ["https://example.com"], title: "Example", url: "https://example.com", shot: "one.png" })] });
  const blind = receipt({
    id: "blind",
    status: "passed",
    steps: [
      step({ label: "Open example.com", command: "open", args: ["https://example.com"], title: "Example", url: "https://example.com" }),
      step({ label: "Read the page", command: "snapshot", title: "Example", url: "https://example.com" }),
    ],
  });
  for (const html of [one, blind]) {
    assert.doesNotMatch(html, /receipt-player|data-receipt-step|data-picture/);
    assert.match(stepList(html), /<div class="receipt-chapter-head"><span class="receipt-chapter-title">Example<\/span>/);
  }
  assert.match(one, /class="receipt-proof"/, "the one picture is still the proof shot");
});

test("a row carries the note kept with its picture, in plain words", () => {
  const html = receipt({
    id: "noted",
    status: "passed",
    steps: [
      step({ label: "Open example.com", command: "open", args: ["https://example.com"], title: "Example", url: "https://example.com", shot: "a.png" }),
      step({ label: "Click Save", command: "click", args: ["@save"], title: "Example", url: "https://example.com", shot: "b.png", shotNote: "The active tab could not be pictured, so Bao kept a picture of its task tab." }),
    ],
  });
  assert.match(stepList(html), /<li data-step="2" data-picture="\/api\/runs\/noted\/shots\/b\.png" data-picture-note="The active tab could not be pictured, so Bao kept a picture of another tab\.">/);
});

test("a run with a video plays its step pictures, and with no picture it has no player", () => {
  const steps = [
    step({ label: "Open example.com", command: "open", args: ["https://example.com"], title: "Example", url: "https://example.com", at: 9_800, shot: "a.png" }),
    step({ label: "Click Save", command: "click", args: ["@save"], title: "Example", url: "https://example.com", at: 11_000, shot: "b.png" }),
    step({ label: "Read the page", command: "snapshot", title: "Saved", url: "https://example.com/saved", at: 23_200 }),
  ];
  const html = receipt({ id: "filmed", status: "passed", steps, video: "filmed.mp4", videoStartedAt: 10_000 } as OutlineRun);
  const player = html.match(/<section class="receipt-player"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(player, /<img id="player-picture"/);
  assert.doesNotMatch(html, /<video|\/api\/runs\/filmed\/video/, "the player never loads the run's video");
  assert.deepEqual([...stepList(html).matchAll(/<li data-step="(\d)"( data-picture="[^"]+")?>/g)].map((found) => [found[1], Boolean(found[2])]), [["1", true], ["2", true], ["3", false]]);

  const blind = receipt({ id: "blind", status: "passed", video: "blind.mp4", videoStartedAt: 10_000, steps: steps.map((item) => ({ ...item, afterShot: undefined })) } as OutlineRun);
  assert.doesNotMatch(blind, /receipt-player/, "a video with no step picture is no player");
});

test("what got done lists each file the record holds once, apart from the agent's list", () => {
  const shot = (at: number, args: string[], saved: { path: string; file?: string }[]): OutlineStep => ({
    ...step({ label: "Capture the page", command: "screenshot", args, title: "Receipt", url: "https://fixture.test/receipt", at }),
    native: { command: "screenshot", args, screenshots: saved },
  });
  const run: OutlineRun = {
    id: "files-run",
    status: "passed",
    done: ["October receipt PDF"],
    envelope: { status: "passed", reason: "Saved the October receipt." },
    files: [
      { path: "/Users/owner/Downloads/Receipts/october.pdf", bytes: 18_400, sha256: "a".repeat(64) },
      { path: "/Users/owner/Downloads/Receipts/missing.zip", unread: "ENOENT: no such file or directory" },
    ],
    steps: [
      shot(1_000, ["--full", "/Users/owner/Downloads/Receipts/page.png"], [{ path: "/Users/owner/Downloads/Receipts/page.png", file: "command-1-requested.png" }]),
      shot(2_000, [], [{ path: "/tmp/bao-proxy-x/.agent-browser/tmp/screenshots/screenshot-1.png", file: "command-2-requested.png" }]),
      { ...step({ label: "Download statement.pdf", command: "download", args: ["@e5", "/Users/owner/Downloads/statement.pdf"], at: 3_000 }), transfer: { command: "download", files: [{ path: "/Users/owner/Downloads/statement.pdf", bytes: 2_000_000, sha256: "b".repeat(64) }] } },
      shot(4_000, ["/Users/owner/Downloads/Receipts/page.png"], [{ path: "/Users/owner/Downloads/Receipts/page.png", file: "command-4-requested.png" }]),
      { ...step({ label: "Download failed.pdf", command: "download", args: ["@e6", "/Users/owner/Downloads/failed.pdf"], status: "failed", at: 5_000 }) },
    ],
  };
  assert.deepEqual(receiptOutline(run).files.map((file) => [file.path, file.how, file.step]), [
    ["/Users/owner/Downloads/Receipts/page.png", "screenshot", 4],
    ["/Users/owner/Downloads/statement.pdf", "download", 3],
    ["/Users/owner/Downloads/Receipts/october.pdf", "finish", undefined],
    ["/Users/owner/Downloads/Receipts/missing.zip", "finish", undefined],
  ], "a screenshot with no path of the agent's own, and a failed download, are not files the run made");

  const html = runReceipt(
    { view: "receipt", run: { id: "files-run", workflowId: "agent-browser", name: "Receipt", status: "passed", at: 1_000, kind: "capture", stepCount: 5, modelCalls: null }, reason: undefined, steps: [], stepOffset: 0, nextStepOffset: null } as unknown as ReturnType<typeof inspectRunView>,
    "Receipt", run as never, undefined, { onDisk: [true, true, true, false] },
  );
  const done = html.match(/<section class="receipt-done"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(done, /4 files in the record/);
  assert.deepEqual([...done.matchAll(/class="receipt-output-name" id="receipt-file-(\d)">([^<]*)</g)].map((found) => `${found[1]} ${found[2]}`), ["0 page.png", "1 statement.pdf", "2 october.pdf", "3 missing.zip"]);
  assert.match(done, /~\/Downloads\/Receipts · Page screenshot, step 4/, "the folder reads with the home folder as ~");
  assert.match(done, /Downloaded, step 3 · 2\.0 MB/);
  assert.match(done, /Listed by the agent when it finished · 18 KB/);
  assert.match(done, /Listed by the agent when it finished\. No file was there then/);
  assert.match(done, /<button type="button" class="receipt-thumb has-picture" data-full-picture="\/api\/runs\/files-run\/shots\/command-4-requested\.png"[^>]*aria-label="Open Bao&#39;s copy of page\.png">/, "Bao's copy of a screenshot opens full size");
  assert.match(done, /<button type="button" class="receipt-reveal" data-reveal-file="0" aria-describedby="receipt-file-0">Reveal in Finder<\/button>/, "the button's name is its visible words; the file name describes it");
  assert.equal(done.match(/Reveal in Finder/g)?.length, 3, "only files on this Mac now can be revealed");
  assert.match(done, /missing\.zip[\s\S]*Not on this Mac now/);
  assert.ok(done.indexOf("4 files in the record") < done.indexOf("Agent listed"), "files the record proves come before the agent's list");
  assert.match(done, /Agent listed<\/h4><p class="receipt-quiet">The agent's own list\. Bao did not check it\.<\/p>/);

  const none = receipt({ ...run, files: undefined, steps: [] });
  const empty = none.match(/<section class="receipt-done"[\s\S]*?<\/section>/)?.[0] || "";
  assert.ok(empty.indexOf("Agent listed") < empty.indexOf("The record holds no files from this run."), "with no files, the agent's list leads");
  assert.doesNotMatch(empty, /files in the record|<h4>Files<\/h4>/);
});

test("what you asked shows the user's own messages word for word, closed, and only when the run has them", () => {
  const steps = [step({ label: "Open fixture.test", command: "open", args: ["https://fixture.test"], title: "Fixture", url: "https://fixture.test" })];
  const asked = receipt({ steps, prompts: ["  grab my October statement\nand save it  ", "   "] } as OutlineRun);
  const row = asked.match(/<details class="receipt-asked">[\s\S]*?<\/details>/)?.[0] || "";
  assert.match(row, /^<details class="receipt-asked"><summary>What you asked<\/summary>/, "one closed row");
  assert.deepEqual([...row.matchAll(/<blockquote>([\s\S]*?)<\/blockquote>/g)].map((found) => found[1]), ["  grab my October statement\nand save it  "], "kept as recorded; a blank message shows nothing");
  assert.ok(asked.indexOf("receipt-asked") < asked.indexOf("What got done"), "it sits under the goal");
  assert.doesNotMatch(receipt({ steps }), /What you asked/);
});
