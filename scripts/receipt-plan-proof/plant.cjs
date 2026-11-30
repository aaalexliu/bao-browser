// Writes a throwaway Bao Library with two planted runs of one task: a 255-step past run and a 120-step run whose plan names it.
// Usage: node plant.cjs <library dir> [pictures dir]. Run `npm run build:desktop` first.
// A pictures dir holding command-<n>-after.jpg files, such as a real run's shots/runs/<id>, gives the past steps pictures.
const path = require("node:path"); const fs = require("node:fs");
const [lib, src = ""] = process.argv.slice(2);
const { Library } = require(path.join(__dirname, "../../desktop/dist/desktop/src/v1/store.js"));
const library = new Library(lib);
const shots = path.join(lib, "shots", "runs", "run-past"); fs.mkdirSync(shots, { recursive: true });
function recorded(id, task, at, steps, extra = {}) {
  return { id, workflowId: "agent-browser", kind: "capture", pageEngine: "agent-browser", status: "passed", at, heals: [], task,
    envelope: { status: "passed", run_id: id, reason: "Added every restaurant to the list." },
    steps: steps.map((step, index) => ({ id: `command-${index + 1}`, status: step.status || "passed", label: step.label,
      startedAt: at + index * step.ms, endedAt: at + (index + 1) * step.ms, ...(step.picture ? { afterShot: step.picture } : {}), outputTokens: step.tokens,
      native: { command: step.command, args: step.command === "fill" ? ["@e3", step.value] : ["@e1"] },
      caption: step.command === "click" ? { text: step.label, citation: { text: "Add a place" } } : { text: step.label },
      summary: { text: step.label, page: { title: "nytimes best 2026 - Google Maps", url: "https://www.google.com/maps/list" } } })), ...extra };
}
const past = [];
for (let i = 0; i < 255; i++) {
  const n = i + 1;
  const file = `command-${n}-after.jpg`;
  const picture = src && fs.existsSync(path.join(src, file)) ? (fs.copyFileSync(path.join(src, file), path.join(shots, file)), file) : undefined;
  const kind = i % 3;
  past.push(kind === 0 ? { command: "snapshot", label: "Read the page", tokens: 2200, ms: 2500, picture }
    : kind === 1 ? { command: "fill", label: 'Type into "Search for a place to add"', value: "20 Blocks 215 East 4th Street", tokens: 60, ms: 2500, picture }
    : { command: "click", label: 'Click "Add a place"', tokens: 60, ms: 2459, picture });
}
// Both ran within the last day, when the run list also gives each one's age.
library.saveRun(recorded("run-past", "Add NYT Where to Eat NYC restaurants to Google Maps list", Date.now() - 1_200_000, past));
const now = Array.from({ length: 120 }, (_, i) => i % 2 ? { command: "fill", label: 'Type into "Search for a place to add"', value: "Lungi 1136 First Avenue", tokens: 400, ms: 2083 } : { command: "click", label: 'Click "Add a place"', tokens: 420, ms: 2083 });
library.saveRun(recorded("run-now", "Add NYT Where to Eat NYC restaurants to Google Maps list", Date.now() - 600_000, now, { done: ["Added 60 restaurants to nytimes best 2026"], plan: { pastRunId: "run-past", changes: [
  { summary: "Skip the 85 page reads; go straight to Add a place", detail: "The past run read the whole list page before each place, 85 times, about 2,200 tokens each. This run clicks Add a place by its name and waits for the suggestion text instead.", steps: [1, 4, 7, 10] },
  { summary: "Batch three places per call", detail: "The past run sent one command per call. This run sends search, pick and note for three places in one batch with --bail.", steps: [2, 3, 5, 6] },
  { summary: "Name the list once at the start", detail: "Steps 7 and 8 typed the list name and description separately after the first place.", steps: [8] },
] } }));
console.log("planted", fs.readdirSync(path.join(lib, "runs")));
