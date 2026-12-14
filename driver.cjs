// Runs inside the Tart VM with Bao's bundled node. Drives one build's own dist code (laid over a copy of Bao.app's
// Resources at <dir>) against the VM's own Google Chrome on its default profile root, the root real Bao uses.
//
// usage: node driver.cjs <dir> open-kill   Run 1: open a session (spawns the real chrome-hold), then SIGKILL the holder.
//        node driver.cjs <dir> open-detach Run 2: open a session, detach it (the run ends), wait, report.
//        node driver.cjs <dir> state       Print claim, listening ports, holder.
// Every line it prints starts with a tag the host script greps: CLAIM, LISTEN, HOLDER, CHROME, STEP, ERROR.
const { execFileSync } = require("node:child_process");
const { readFileSync, existsSync } = require("node:fs");
const { userInfo } = require("node:os");
const path = require("node:path");

const [dir, phase] = process.argv.slice(2);
const src = (p) => require(path.join(dir, "bao/src", p));
const hold = src("cdp-live/chrome-hold.js");
const { openCurrentChrome } = src("cdp-live/current-chrome.js");
const { chromeDataPath } = src("chrome-access.js");
const { dailyChromePids } = src("cdp-live/remote-debugging.js");

const home = userInfo().homedir;
const root = chromeDataPath(path.join(home, "Library/Application Support/Google/Chrome"));
// main keeps the claim beside the hold in /tmp; the branch has switchDir() in Application Support.
const claimDir = hold.switchDir ? hold.switchDir(root) : hold.holdDir(root);
const claimFile = path.join(claimDir, "switch.json");
const holdJson = path.join(hold.holdDir(root), "hold.json");
const axLog = path.join(home, "proof", "ax.jsonl");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (tag, text) => console.log(`${tag} ${text}`);

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const claim = () => (existsSync(claimFile) ? readFileSync(claimFile, "utf8").trim() : "MISSING");
const holderPid = () => { try { return JSON.parse(readFileSync(holdJson, "utf8")).holderPid; } catch { return undefined; } };
const holders = () => {
  try { return execFileSync("pgrep", ["-f", "chrome-hold --root"], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number); }
  catch { return []; }
};
const listening = (pid) => {
  try {
    return execFileSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" })
      .trim().split("\n").slice(1).map((l) => l.split(/\s+/).at(-2)).join(",") || "none";
  } catch { return "none"; }
};

async function chromePid() {
  const pids = await dailyChromePids(root);
  return pids.length === 1 ? pids[0] : undefined;
}

async function report() {
  const pid = await chromePid();
  say("CLAIM", `${claimFile} = ${claim()}`);
  say("LISTEN", pid ? `chrome pid ${pid} listens on ${listening(pid)}` : "chrome not running");
  const running = holders();
  say("HOLDER", running.length ? `alive: pids ${running.join(",")}` : "gone: no chrome-hold process");
}

(async () => {
  say("STEP", `build ${dir}, Chrome root ${root}, claim dir ${claimDir}`);
  if (phase === "state") return report();
  const t0 = Date.now();
  const chrome = await openCurrentChrome({ root, axLog });
  say("STEP", `session open in ${Date.now() - t0} ms: chrome pid ${chrome.pid}, endpoint 127.0.0.1:${chrome.endpoint.port}`);
  const version = await chrome.cdp.send("Browser.getVersion", {}, undefined, 5000);
  say("STEP", `Browser.getVersion through the session: ${version.product}`);
  const holder = holderPid();
  say("STEP", `holder pid ${holder} (from ${holdJson})`);
  if (phase === "open-kill") {
    await report();
    process.kill(holder, "SIGKILL");
    for (let i = 0; i < 50 && alive(holder); i++) await sleep(100);
    say("STEP", `SIGKILLed holder ${holder}; alive now: ${alive(holder)}`);
    await sleep(1000);
    await report();
    process.exit(0);
  }
  if (phase === "open-detach") {
    chrome.detach();
    say("STEP", "detached: the run ended. Waiting 10 s");
    await sleep(10_000);
    await report();
    process.exit(0);
  }
  throw new Error(`unknown phase ${phase}`);
})().catch((error) => { say("ERROR", error instanceof Error ? error.stack : String(error)); process.exit(1); });
