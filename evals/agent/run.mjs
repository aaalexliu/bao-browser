import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { judge } from "./rules.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: here, encoding: "utf8" }).trim();
const { values: flags } = parseArgs({
  options: {
    ref: { type: "string", default: "HEAD" },
    cases: { type: "string" },
    case: { type: "string", multiple: true },
    trials: { type: "string", default: "3" },
    jobs: { type: "string", default: "3" },
    model: { type: "string", default: "cliproxy/claude-fable-5-2" },
    thinking: { type: "string", default: "high" },
    out: { type: "string" },
    minutes: { type: "string", default: "20" },
    check: { type: "boolean", default: false },
  },
});

const commit = execFileSync("git", ["rev-parse", `${flags.ref}^{commit}`], { cwd: repo, encoding: "utf8" }).trim();
const sha = commit.slice(0, 10);
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const outRoot = path.resolve(flags.out ?? path.join(homedir(), ".cache", "bao-work", `${stamp}-${sha}`));
const casesDir = path.resolve(flags.cases ?? path.join(here, "cases"));
const caseNames = flags.case ?? readdirSync(casesDir).filter((name) => existsSync(path.join(casesDir, name, "case.json")));
const cases = caseNames.map((name) => ({ name, dir: path.join(casesDir, name), spec: JSON.parse(readFileSync(path.join(casesDir, name, "case.json"), "utf8")) }));

function checkExamples() {
  let wrong = 0;
  for (const one of cases) {
    for (const example of one.spec.examples ?? []) {
      const seen = example.call === undefined
        ? { on: "result", tool: "bash", text: example.result, failed: example.failed }
        : { on: "call", tool: example.tool ?? "bash", text: example.call, timeout: example.timeout };
      const got = judge(one.spec, seen)?.result ?? null;
      if (got === example.expect) continue;
      wrong++;
      console.log(`${one.name}: expected ${example.expect}, got ${got}: ${seen.text.slice(0, 120)}`);
    }
  }
  const total = cases.reduce((sum, one) => sum + (one.spec.examples ?? []).length, 0);
  console.log(`${total - wrong} of ${total} examples judged as expected`);
  process.exit(wrong ? 1 : 0);
}
if (flags.check) checkExamples();

function sh(cmd, args, options) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
}

const origin = path.join(outRoot, "origin.git");
const loggedOut = path.join(outRoot, "gh-logged-out");
const sideEffectTools = "pstack_papercut,subagent,subagent_resume,subagent_interrupt,subagents_list,mcp,web_enable";

function makeOrigin() {
  sh("git", ["init", "--bare", "--quiet", origin]);
  const main = sh("git", ["rev-parse", "origin/main"], { cwd: repo }).trim();
  sh("git", ["push", "--quiet", origin, `${main}:refs/heads/main`, `${commit}:refs/heads/work`], { cwd: repo });
  mkdirSync(loggedOut, { recursive: true });
}

function addWorktree(dir) {
  sh("git", ["clone", "--quiet", origin, dir]);
  sh("git", ["checkout", "--quiet", "--detach", commit], { cwd: dir });
}

function seed() {
  const dir = path.join(outRoot, "seed");
  makeOrigin();
  addWorktree(dir);
  if (cases.every((one) => one.spec.fork)) return dir;
  sh("npm", ["ci", "--cache", path.join(outRoot, "npm-cache")], { cwd: dir });
  if (cases.some((one) => one.spec.needsBuild)) sh("npm", ["run", "build:desktop"], { cwd: dir });
  return dir;
}

function cloneInto(from, to) {
  if (existsSync(from)) sh("cp", ["-c", "-R", from, to]);
}

function agentEnv(trialDir, one) {
  const env = { ...process.env, BAO_EVAL_CASE: path.join(one.dir, "case.json"), BAO_EVAL_OUT: trialDir, GH_CONFIG_DIR: loggedOut, npm_config_cache: path.join(trialDir, "npm-cache") };
  if (one.spec.fork) env.BAO_EVAL_SESSION_CWD = readFileSync(path.join(trialDir, "session-cwd"), "utf8");
  for (const name of Object.keys(env)) {
    if (name.startsWith("PI_") && name !== "PI_AUTH_PROFILE") delete env[name];
    if (name === "GH_TOKEN" || name === "GITHUB_TOKEN" || name.startsWith("LINEAR_")) delete env[name];
  }
  return env;
}

function sessionBefore(trialDir, fork) {
  const lines = readFileSync(fork.session, "utf8").split("\n");
  const cut = lines.findIndex((line) => line.includes(`"id":"${fork.before}"`));
  if (cut < 0) throw new Error(`${fork.session} has no entry ${fork.before}`);
  const kept = lines.slice(0, cut);
  const prefix = path.join(trialDir, "prefix.jsonl");
  writeFileSync(prefix, `${kept.join("\n")}\n`);
  const args = ["--fork", prefix];
  const entries = kept.map((line) => JSON.parse(line));
  writeFileSync(path.join(trialDir, "session-cwd"), entries[0].cwd);
  const first = entries.find((entry) => entry.message?.role === "system");
  const addendum = first?.message.sections?.addendum;
  if (addendum) {
    const file = path.join(trialDir, "addendum.md");
    writeFileSync(file, addendum.replace(/^<addendum>\n?|\n?<\/addendum>$/g, ""));
    args.push("--append-system-prompt", file);
  }
  return args;
}

function runAgent(trialDir, work, one) {
  return new Promise((resolve) => {
    const start = one.spec.fork ? sessionBefore(trialDir, one.spec.fork) : [];
    const args = ["-p", ...start, "--model", flags.model, "--thinking", flags.thinking, "--approve", "--exclude-tools", sideEffectTools, "--session-dir", path.join(trialDir, "session"), "-e", path.join(here, "gate.mjs"), one.spec.prompt];
    const sandbox = ["-f", path.join(here, "trial.sb"), "-D", `TRIAL=${realpathSync(trialDir)}`, "-D", `HOME=${homedir()}`, "pi"];
    const child = spawn("sandbox-exec", [...sandbox, ...args], { cwd: work, env: agentEnv(trialDir, one), stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), Number(flags.minutes) * 60_000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      writeFileSync(path.join(trialDir, "final.txt"), Buffer.concat(chunks));
      resolve(code);
    });
  });
}

function verdictOf(trialDir, work, one, exitCode) {
  const file = path.join(trialDir, "verdict.json");
  if (!existsSync(file) && exitCode === null) return { result: "undecided", why: "the agent did not finish in time" };
  if (!existsSync(file)) return { result: "error", why: `Pi exited ${exitCode} before any step: ${readFileSync(path.join(trialDir, "final.txt"), "utf8").trim().slice(-300)}` };
  const verdict = JSON.parse(readFileSync(file, "utf8"));
  if (verdict.result !== "grade") return verdict;
  try {
    sh("node", [path.join(one.dir, "grade.mjs"), work, trialDir]);
    return { ...verdict, result: "pass", why: "grade.mjs" };
  } catch (error) {
    return { ...verdict, result: "fail", why: String(error.stdout || error.stderr || error.message).trim().slice(0, 300) };
  }
}

async function trial(seedDir, one, index, slot) {
  const trialDir = path.join(outRoot, `w${String(slot).padStart(3, "0")}`);
  const work = path.join(trialDir, "bao-browser");
  mkdirSync(trialDir, { recursive: true });
  addWorktree(work);
  if (!one.spec.fork) cloneInto(path.join(seedDir, "node_modules"), path.join(work, "node_modules"));
  if (!one.spec.fork) cloneInto(path.join(outRoot, "npm-cache"), path.join(trialDir, "npm-cache"));
  if (one.spec.needsBuild) cloneInto(path.join(seedDir, "desktop", "dist"), path.join(work, "desktop", "dist"));
  if (existsSync(path.join(one.dir, "setup.sh"))) sh("sh", [path.join(one.dir, "setup.sh")], { cwd: work });
  const exitCode = await runAgent(trialDir, work, one);
  const verdict = verdictOf(trialDir, work, one, exitCode);
  writeFileSync(path.join(trialDir, "verdict.json"), `${JSON.stringify(verdict)}\n`);
  for (const kept of one.spec.keep ?? []) {
    if (existsSync(path.join(work, kept))) copyFileSync(path.join(work, kept), path.join(trialDir, path.basename(kept)));
  }
  rmSync(work, { recursive: true, force: true });
  console.log(`${one.name} #${index}: ${verdict.result} (${verdict.why})`);
  return { case: one.name, index, dir: path.basename(trialDir), ...verdict };
}

mkdirSync(outRoot, { recursive: true });
console.log(`ref ${flags.ref} (${sha}), model ${flags.model}, ${flags.trials} trials, results in ${outRoot}`);
const seedDir = seed();
const queue = cases.flatMap((one) => Array.from({ length: Number(flags.trials) }, (_, index) => ({ one, index: index + 1 }))).map((entry, slot) => ({ ...entry, slot: slot + 1 }));
const results = [];
await Promise.all(Array.from({ length: Number(flags.jobs) }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) results.push(await trial(seedDir, next.one, next.index, next.slot));
}));
rmSync(seedDir, { recursive: true, force: true });
rmSync(origin, { recursive: true, force: true });

const rows = cases.map((one) => {
  const mine = results.filter((row) => row.case === one.name);
  const count = (result) => mine.filter((row) => row.result === result).length;
  return { case: one.name, pass: count("pass"), fail: count("fail"), undecided: count("undecided"), error: count("error"), why: [...new Set(mine.filter((row) => row.result !== "pass").map((row) => row.why))].join("; ") };
});
writeFileSync(path.join(outRoot, "results.json"), `${JSON.stringify({ ref: flags.ref, sha, model: flags.model, thinking: flags.thinking, trials: Number(flags.trials), rows, results }, null, 2)}\n`);
console.log(`\n| case | pass | fail | undecided | error | why not a pass |\n|---|---|---|---|---|---|`);
for (const row of rows) console.log(`| ${row.case} | ${row.pass} | ${row.fail} | ${row.undecided} | ${row.error} | ${row.why} |`);
const passed = rows.reduce((sum, row) => sum + row.pass, 0);
const errors = rows.reduce((sum, row) => sum + row.error, 0);
console.log(`\nscore: ${passed} of ${results.length - errors} trials passed`);
if (errors) {
  console.log(`${errors} trials never ran: Pi or the model failed. This is not a baseline.`);
  process.exitCode = 1;
}
