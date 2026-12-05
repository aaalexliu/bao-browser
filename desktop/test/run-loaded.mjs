// Runs focused unit test files again and again while CPU burners hold the Mac's 1-minute load at or above a floor.
// Usage: node desktop/test/run-loaded.mjs [--runs=20] [--min-load=80] <file> ...
// Exits 1 when any run fails, or when it needs the runner's retry, so a flaky first attempt counts as a failure.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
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

const burners = [];
const burn = (count) => { for (let i = 0; i < count; i++) burners.push(spawn("yes", { stdio: "ignore" })); };
const stopBurners = () => { for (const child of burners.splice(0)) child.kill(); };
process.on("exit", stopBurners);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

// The load average trails new burners by a minute, so add a few at a time and drop some when it runs far over.
const holder = setInterval(() => {
  const load = loadavg()[0];
  if (load < minLoad) burn(5);
  else if (load > minLoad * 2) for (const child of burners.splice(0, 5)) child.kill();
}, 15_000);
burn(30);

const logs = mkdtempSync(path.join(tmpdir(), "bao-loaded-runs-"));
let failures = 0;
for (let run = 1; run <= runs; run++) {
  while (loadavg()[0] < minLoad) await new Promise((resolve) => setTimeout(resolve, 5000));
  const load = loadavg()[0].toFixed(1);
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
  console.log(`run ${run}/${runs} load1=${load} ${ok ? "pass" : "FAIL"} ${Math.round((Date.now() - started) / 1000)}s${firstFailures.length ? ` first attempt: ${firstFailures.join("; ")}` : ""} log=${log}`);
}
clearInterval(holder);
console.log(`${runs - failures} of ${runs} runs passed on the first attempt at 1-minute load ${minLoad} or more`);
process.exit(failures ? 1 : 0);
