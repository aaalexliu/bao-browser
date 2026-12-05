// Runs focused unit test files again and again while CPU burners push the Mac's 1-minute load toward a floor.
// Usage: heavy-slot run KEY -- node desktop/test/run-loaded.mjs [--runs=20] [--min-load=80] <file> ...
// It starts burners only inside the runner's heavy slot, which sets HEAVY_SLOT, and at most one per core. Others' load
// counts toward the floor, so a run starts once the load meets the floor or every core has a burner.
// Exits 1 when any run fails, or when it needs the runner's retry, so a flaky first attempt counts as a failure.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const flag = (name, fallback) => Number(argv.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
const runs = flag("runs", 20);
const minLoad = flag("min-load", 80);
const files = argv.filter((arg) => !arg.startsWith("--"));
if (!files.length || !(runs > 0) || !(minLoad > 0)) {
  console.error("usage: node desktop/test/run-loaded.mjs [--runs=20] [--min-load=80] <file> ...");
  process.exit(1);
}
if (!process.env.HEAVY_SLOT) {
  console.error(`run-loaded: CPU burners slow every other run on this Mac, so start it inside the heavy slot: heavy-slot run KEY -- npm run test:loaded -- ${argv.join(" ")}`);
  process.exit(1);
}

const cores = cpus().length;
const burners = [];
const burn = (count) => { for (let i = 0; i < count; i++) burners.push(spawn("yes", { stdio: "ignore" })); };
const stopBurners = () => { for (const child of burners.splice(0)) child.kill(); };
process.on("exit", stopBurners);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

// Add burners for the gap between the load and the floor, never past one per core, and drop some when the load runs far
// over. The load average trails new burners by a minute, so check again every 15 seconds.
const hold = () => {
  const load = loadavg()[0];
  if (load < minLoad) burn(Math.min(cores - burners.length, Math.ceil(minLoad - load)));
  else if (load > minLoad * 2) for (const child of burners.splice(0, 5)) child.kill();
};
const holder = setInterval(hold, 15_000);
hold();

const logs = mkdtempSync(path.join(tmpdir(), "bao-loaded-runs-"));
let failures = 0;
let lowest = Infinity;
for (let run = 1; run <= runs; run++) {
  while (loadavg()[0] < minLoad && burners.length < cores) await new Promise((resolve) => setTimeout(resolve, 5000));
  const load = loadavg()[0];
  lowest = Math.min(lowest, load);
  const started = Date.now();
  const { code, output } = await new Promise((resolve) => {
    let output = "";
    const child = spawn(process.execPath, ["desktop/test/run-v1.mjs", "--focused", ...files], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("exit", (code) => resolve({ code: code ?? 1, output }));
  });
  const log = path.join(logs, `run-${run}.log`);
  writeFileSync(log, output);
  // Before the retry, the first attempt reports its failing tests with a leading ✖.
  const retried = /^(flaky|failed): /m.test(output);
  const firstFailures = [...new Set(output.split(/^ℹ duration_ms/m)[0].match(/^✖ .+$/gm) ?? [])].map((line) => line.replace(/ \([\d.]+ms\)$/, ""));
  const ok = code === 0 && !retried;
  if (!ok) failures++;
  console.log(`run ${run}/${runs} load1=${load.toFixed(1)} ${ok ? "pass" : "FAIL"} ${Math.round((Date.now() - started) / 1000)}s${firstFailures.length ? ` first attempt: ${firstFailures.join("; ")}` : ""} log=${log}`);
}
clearInterval(holder);
console.log(`${runs - failures} of ${runs} runs passed on the first attempt; the lowest 1-minute load at a run's start was ${lowest.toFixed(1)} (floor ${minLoad}, at most ${cores} burners)`);
process.exit(failures ? 1 : 0);
