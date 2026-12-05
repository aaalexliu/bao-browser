import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import * as currentChrome from "../../src/cdp-live/current-chrome";
import { readDevToolsActivePort } from "../../src/cdp-live/endpoint";
import { pageWall } from "../../src/cdp-live/page-wall";
import { connectCdp, type CdpSocket } from "../../src/cdp-live/socket";
import * as sockets from "../../src/cdp-live/socket";
import { AgentBrowserProxy } from "../../src/engines/agent-browser-proxy";
import { readStepRecord, type StepNetworkRecord } from "../../src/recording/step-har";
import type { PageState } from "../../src/recording/step-page";
import { AgentBrowserRun, type RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import type { BrowserPick } from "../../src/profiles/browser-pick";
import * as bao from "../../src/profiles/bao-profile";
import * as launches from "../../src/launch";
import { closeRetainedChrome, pidsForDataDir, pinTestBrowser } from "../../src/launch";
import { Library } from "../../src/v1/store";
import { boundSessions, chromeProfiles } from "../support/chrome-profiles";
import { LIST_TARGETS } from "../support/fake-agent-browser";
import { scaledMs } from "../runtime";
import { replyOf } from "../support/command-reply";

pinTestBrowser();

/** The snapshot of run-ff8d955a, where Bao's own browser met the Times account check (the email is a placeholder). */
const TIMES_CHECK = `- generic
  - generic
    - generic
      - banner
        - generic
          - generic
            - link "SKIP TO CONTENT" [ref=e5]
            - button "Section Navigation" [expanded=false, ref=e6]
              - StaticText "Section Navigation"
            - button "Search" [expanded=false, ref=e9]
              - StaticText "Search"
          - link "The New York Times homepage" [ref=e4]
          - generic
            - link "GIVE THE TIMES" [ref=e7]
            - button "Account Information" [expanded=false, ref=e8]
              - StaticText "Account"
- dialog "Continue reading"
  - paragraph
    - StaticText "To leave, use your browser's Back button."
  - paragraph
    - StaticText "Confirm your account"
  - paragraph
    - StaticText "We noticed multiple devices using this subscription. To continue, please request a verification code for owner@example.test."
  - link "Email me a one-time code" [ref=e1]
    - paragraph
      - StaticText "Email me a one-time code"
  - link "Create a new account" [ref=e2]
    - paragraph
      - StaticText "Create a new account"
  - link "Help Center" [ref=e3]
    - StaticText "Help Center"
`;
const TIMES_ARTICLE = `- banner
  - link "The New York Times homepage" [ref=e1]
  - button "Log in" [ref=e2]
- main
  - heading "The Best Pizza in New York City" [level=1, ref=e3]
  - link "Joe's Pizza" [ref=e4]
`;
const SIGN_IN_FORM = `- main
  - heading "Sign in to Example" [level=1, ref=e1]
  - textbox "Email" [ref=e2]
  - textbox "Password" [ref=e3]
  - button "Sign in" [ref=e4]
`;
const ACCOUNT = `- main
  - heading "Your account" [level=1, ref=e1]
  - link "Sign out" [ref=e2]
`;
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=";
const NO_WALL = `- banner
  - link "Sign in" [ref=e1]
  - searchbox "Search" [ref=e2]
- dialog "We use cookies"
  - StaticText "We and our partners use cookies."
  - button "Accept" [ref=e3]
- main
  - heading "How to sign in with a passkey" [level=1, ref=e4]
  - link "Get Claude Code" [ref=e5]
  - textbox "ZIP code" [ref=e6]
`;

test("an in-page wall is a sign-in dialog or main heading beside a password field, a code field, or a send-a-code control", () => {
  assert.equal(pageWall(TIMES_CHECK), true, "the Times account check");
  assert.equal(pageWall(SIGN_IN_FORM), true, "a plain sign-in form");
  assert.equal(pageWall(`- dialog "Verify it's you"\n  - StaticText "Enter the verification code we sent"\n  - textbox "Enter code" [ref=e1]\n`), true, "a code field in a dialog");
  for (const snapshot of [TIMES_ARTICLE, ACCOUNT, NO_WALL, "",
    `- dialog "Newsletter"\n  - StaticText "Sign up for our newsletter"\n  - textbox "Email" [ref=e1]\n`,
    `- dialog "Sign in"\n  - button "Continue with Google" [ref=e1]\n- textbox "Password" [ref=e2]\n`,
  ]) assert.equal(pageWall(snapshot), false, snapshot);
});

/**
 * A site that knows the owner's running Chrome by a device cookie and checks every other browser, a fake native agent-browser
 * that reads each page's snapshot from the page, Bao's own headless profile, and a fake owner's running Chrome.
 */
async function harness(t: TestContext, initial: "works" | "refused") {
  let attach = initial;
  let delay = 0;
  const root = await mkdtemp(path.join(tmpdir(), "bao-move-"));
  const server = createServer((request, response) => {
    const known = request.headers.cookie?.includes("device=known") ?? false;
    if (request.url === "/gate" && !known || request.url === "/trap" && known) { response.writeHead(302, { location: "/login" }).end(); return; }
    const [title, snapshot] = request.url === "/times" ? ["The Best Pizza in New York City - The New York Times", known ? TIMES_ARTICLE : TIMES_CHECK]
      : request.url === "/account" ? ["Example", known ? ACCOUNT : SIGN_IN_FORM]
        : request.url === "/login" ? ["Sign in", SIGN_IN_FORM]
        : request.url === "/moment" ? ["Just a moment...", NO_WALL]
        : request.url === "/story" ? ["Sign in - Example", NO_WALL]
        : request.url === "/authorize" ? ["Sign in to your account", NO_WALL]
        : ["Article", NO_WALL];
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><title>${title}</title><script type="text/plain" id="snapshot">${snapshot}</script>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sourceRoot = await chromeProfiles(path.join(root, "source"));
  await writeFile(path.join(sourceRoot, "Default", "Preferences"), "{}");
  const home = path.join(root, "home");
  const baoDir = bao.baoAgentProfileDir(home);
  const launch = launches.launchOwnedChromeEndpoint;
  const launched: string[] = [];
  t.mock.method(launches, "launchOwnedChromeEndpoint", (options: Parameters<typeof launch>[0]) => {
    launched.push(path.basename(options.userDataDir).startsWith("bao-login-source-") ? "import" : options.userDataDir === baoDir ? "bao" : options.userDataDir);
    return launch({ ...options, headless: true });
  });

  // The fake owner's Chrome cannot reach Google or the Times; their pages open as Chrome's error page.
  const owner = await launch({ userDataDir: path.join(root, "owner"), headless: true,
    appendArgs: ["--host-resolver-rules=MAP *google.com ~NOTFOUND, MAP *nytimes.com ~NOTFOUND"] });
  const endpoint = await readDevToolsActivePort(owner.portFile);
  const probe = await connectCdp(endpoint.port, endpoint.browserPath);
  await probe.send("Storage.setCookies", { cookies: [{ name: "device", value: "known", url: site }] });
  await probe.send("Target.createTarget", { url: `${site}/article` });
  // Bao's task tab opens the way fakeTaskTab opens it, once its renderer answers, so a loaded test machine does not time out the attach.
  t.mock.method(currentChrome, "openTaskTab", async (chrome: Pick<currentChrome.CurrentChrome, "cdp">) => {
    const { targetId } = await chrome.cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true }, undefined, 5000);
    const { sessionId } = await chrome.cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, 30_000);
    await chrome.cdp.send("Runtime.evaluate", { expression: "1" }, sessionId, 30_000);
    await chrome.cdp.send("Target.detachFromTarget", { sessionId }, undefined, 30_000);
    return { targetId, background: true };
  });
  const raises: { port: number; method: string }[] = [];
  const order: string[] = [];
  let misses = 0;
  let ownerMisses = 0;
  let missed = 0;
  let slowOwnerRead = 0;
  let duringRaise: (() => Promise<void>) | undefined;
  const realConnect = sockets.connectCdp;
  t.mock.method(sockets, "connectCdp", async (port: number, browserPath: string, opts?: Parameters<typeof connectCdp>[2]) => {
    const cdp = await realConnect(port, browserPath, opts);
    const send = cdp.send.bind(cdp);
    const progress = cdp.sendUntilProgress.bind(cdp);
    t.mock.method(cdp, "send", async (method: string, ...args: unknown[]) => {
      if (method === "Target.activateTarget" || method === "Browser.setWindowBounds") {
        raises.push({ port, method });
        order.push(method);
        if (method === "Target.activateTarget" && duringRaise) {
          const run = duringRaise;
          duringRaise = undefined;
          await run();
        }
      }
      if (method === "DOMSnapshot.captureSnapshot" && port === endpoint.port && slowOwnerRead > 0) {
        const ms = slowOwnerRead;
        slowOwnerRead = 0;
        await new Promise((resolve) => setTimeout(resolve, ms));
      }
      return send(method, ...(args as []));
    });
    t.mock.method(cdp, "sendUntilProgress", async (method: string, ...args: unknown[]) => {
      if (method === "Target.getTargetInfo" && port === endpoint.port && ownerMisses > 0) {
        ownerMisses -= 1;
        throw new Error("page metadata is not ready");
      }
      if (method === "Target.getTargetInfo" && misses > 0) {
        misses -= 1;
        missed += 1;
        throw new Error("page metadata is not ready");
      }
      return progress(method, ...(args as []));
    });
    return cdp;
  });
  let attaches = 0;
  t.mock.method(currentChrome, "openCurrentChrome", async () => {
    attaches++;
    order.push("attach");
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (attach === "refused") throw new Error("Chrome is not open. Open Google Chrome, then try again.");
    const cdp: CdpSocket = await connectCdp(endpoint.port, endpoint.browserPath);
    return { pid: 7, executable: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", root: sourceRoot, endpoint, cdp, closed: cdp.disconnected,
      isClosed: () => !cdp.isOpen, detach: () => cdp.close() };
  });

  const log = path.join(root, "native.jsonl");
  const ownerOpenFail = path.join(root, "owner-open-fail");
  const ownerPidBroken = path.join(root, "owner-pid-broken");
  const tabListFail = path.join(root, "tab-list-fail");
  const executable = path.join(root, "native");
  await writeFile(executable, `#!${process.execPath}
const fs=require('node:fs'), path=require('node:path');
const {connectCdp}=require(${JSON.stringify(path.resolve(__dirname, "../../src/cdp-live/socket.js"))});
const args=process.argv.slice(2), at=args.indexOf('--idle-timeout')+2, command=args[at], rest=args.slice(at+1);
const endpoint=new URL(args[args.indexOf('--cdp')+1]);
${LIST_TARGETS}
const pageLog=path.join(process.env.AGENT_BROWSER_SOCKET_DIR,'console.jsonl');
const logLine=(text)=>fs.appendFileSync(pageLog,JSON.stringify({args:[],text,type:'log'})+'\\n');
(async()=>{
 if(command==='close'){console.log('closed');return;}
 if(command==='batch'){
  const messages=fs.existsSync(pageLog)?fs.readFileSync(pageLog,'utf8').trim().split('\\n').filter(Boolean).map(line=>JSON.parse(line)):[];
  fs.rmSync(pageLog,{force:true});
  const item=(words,result)=>({command:words,error:null,result,success:true});
  console.log(JSON.stringify([item(['console'],{messages}),item(['console','--clear'],{cleared:true}),item(['errors'],{errors:[]}),item(['errors','--clear'],{cleared:true})]));
  return;
 }
 let bound; try{bound=JSON.parse(fs.readFileSync(path.join(process.env.AGENT_BROWSER_SOCKET_DIR,'bao.target'),'utf8')).targetId;}catch{}
 const tabs=(await listTargets(endpoint.href)).filter(t=>t.type==='page');
 const tab=tabs.find(t=>t.id===bound)??tabs.find(t=>!t.url.startsWith('chrome'))??tabs[0];
 fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({command,port:endpoint.port,url:tab.url})+'\\n');
 if(String(endpoint.port)==='${endpoint.port}' && fs.existsSync(${JSON.stringify(ownerPidBroken)})) fs.mkdirSync(path.join(process.env.AGENT_BROWSER_SOCKET_DIR,'bao.pid'),{recursive:true});
 if(command==='tab' && !rest.includes('--json') && fs.existsSync(${JSON.stringify(tabListFail)})){console.error('tab list failed');process.exitCode=1;return;}
 if(command==='tab'){console.log(rest.includes('--json')?JSON.stringify({data:{tabs:[{tabId:'t1',targetId:tab.id,url:tab.url,title:tab.title,active:true}]}}):'→ [t1] '+tab.title);return;}
 const cdp=await connectCdp(Number(endpoint.port),endpoint.pathname);
 try{
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:tab.id,flatten:true});
  const read=async(expression)=>(await cdp.send('Runtime.evaluate',{expression,returnByValue:true},sessionId)).result.value;
  if(command==='open' && String(endpoint.port)==='${endpoint.port}' && fs.existsSync(${JSON.stringify(ownerOpenFail)})){
   logLine('open failed on '+endpoint.port);
   console.error(fs.readFileSync(${JSON.stringify(ownerOpenFail)},'utf8'));
   process.exitCode=1;
   return;
  }
  if(command==='open'){
   await cdp.send('Page.enable',{},sessionId);
   const loaded=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('fixture navigation timed out')),20000);cdp.on('Page.loadEventFired',sessionId,()=>{clearTimeout(timer);resolve();});});
   await cdp.send('Page.navigate',{url:rest.at(-1)},sessionId); await loaded;
   logLine('opened '+rest.at(-1)+' on '+endpoint.port);
   console.log('✓ '+await read('document.title')+'\\n  '+await read('location.href'));
  } else if(command==='snapshot') process.stdout.write(await read("document.getElementById('snapshot')?.textContent ?? ''"));
  else if(command==='press'){
   await cdp.send('Page.enable',{},sessionId);
   const loaded=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('fixture navigation timed out')),20000);cdp.on('Page.loadEventFired',sessionId,()=>{clearTimeout(timer);resolve();});});
   await cdp.send('Page.navigate',{url:new URL('/login', tab.url).href},sessionId); await loaded;
   console.log('press native output');
  } else if(command==='screenshot'){
   const png=Buffer.from(${JSON.stringify(PNG_B64)},'base64');
   fs.writeFileSync(path.join(process.env.AGENT_BROWSER_SOCKET_DIR,'shot.png'), png);
   await cdp.send('Page.enable',{},sessionId);
   const loaded=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('fixture navigation timed out')),20000);cdp.on('Page.loadEventFired',sessionId,()=>{clearTimeout(timer);resolve();});});
   await cdp.send('Page.navigate',{url:new URL('/login', tab.url).href},sessionId); await loaded;
   console.log('Screenshot saved to shot.png');
  } else console.log(command+' native output');
 } finally{cdp.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
`, { mode: 0o700 });

  const proxy = new AgentBrowserProxy({ home, sourceRoot, executable });
  t.after(async () => {
    try { await proxy.close(); }
    finally {
      probe.close();
      await owner.close();
      await closeRetainedChrome(baoDir);
      assert.deepEqual(pidsForDataDir(baoDir), [], "no process owns Bao's test profile");
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  const calls = async () => (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as { command: string; port: string; url: string });
  const pages = async () => (await probe.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets")).targetInfos.filter((target) => target.type === "page");
  const ownerTabs = (await pages()).map((target) => target.targetId).sort();
  return { proxy, site, home, sourceRoot, baoDir, endpoint, ownerTabs, calls, pages, attaches: () => attaches, launched: () => [...launched],
    raises: () => raises, order: () => [...order],
    allow: () => { attach = "works"; }, slow: (ms: number) => { delay = ms; },
    missNextRead: () => { misses += 1; }, slowNextOwnerPageRead: (ms: number) => { slowOwnerRead = ms; }, missNextOwnerRead: () => { ownerMisses += 1; }, metadataMisses: () => missed,
    failOwnerOpen: (message: string) => writeFile(ownerOpenFail, message),
    breakOwnerDaemonPid: () => writeFile(ownerPidBroken, ""),
    failTabList: () => writeFile(tabListFail, ""),
    duringRaise: (run: () => Promise<void>) => { duringRaise = run; } };
}

const MOVED = `Bao's own browser hit a sign-in or verification prompt on 127.0.0.1; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting.`;
const REFUSED = "Bao's own browser hit a sign-in or verification prompt on 127.0.0.1. Bao could not continue in your running Chrome over remote debugging: Chrome is not open. Open Google Chrome, then try again. The session stays in Bao's window; Bao tries again on the next wait_for_owner.";
const savedSteps = (home: string) => new Library(home).listRuns()[0]!.steps as RecordedAgentBrowserCommand[];
const savedRoutes = (home: string) => new Library(home).listRuns()[0]!.routes?.map((item) => ({
  fromStep: item.fromStep,
  route: item.browser.route,
  why: item.browser.why,
  userDataDir: item.browser.route === "extension" ? undefined : item.browser.userDataDir,
  profile: item.browser.route === "extension" ? undefined : item.browser.profile?.directory,
}));

test("a run keeps every route it used, with the step that route started at", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "bao-routes-"));
  const profile = { root: "/chrome", directory: "Default", name: "Alex", email: "", why: "named by the agent" as const };
  const bao: BrowserPick = { route: "bao", why: "named by the agent", chrome: "fixture", userDataDir: "/bao", profile };
  const current: BrowserPick = { route: "current", why: "fallback after a sign-in wall", chrome: "fixture", userDataDir: "/chrome", profile: { ...profile, why: "the only profile" } };
  try {
    const recording = new AgentBrowserRun(home);
    recording.pickBrowser(bao);
    const open = recording.begin("open", ["https://example.test"]);
    open.status = "passed";
    recording.pickBrowser(current);
    const run = new Library(home).readRun(recording.id);
    assert.equal(run.browser && run.browser.route !== "extension" ? run.browser.userDataDir : undefined, "/chrome");
    assert.deepEqual(savedRoutes(home), [
      { fromStep: 1, route: "bao", why: "named by the agent", userDataDir: "/bao", profile: "Default" },
      { fromStep: 2, route: "current", why: "fallback after a sign-in wall", userDataDir: "/chrome", profile: "Default" },
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

/** Moves Bao's own tab from one page to another, the way a delayed redirect or the owner would. */
async function navigateBao(baoDir: string, from: string, to: string): Promise<void> {
  const endpoint = await readDevToolsActivePort(path.join(baoDir, "DevToolsActivePort"));
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  try {
    const tab = (await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets")).targetInfos
      .find((target) => target.type === "page" && target.url.endsWith(from))!;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    const loaded = new Promise<void>((resolve) => cdp.on("Page.loadEventFired", sessionId, () => resolve()));
    await cdp.send("Page.navigate", { url: to }, sessionId);
    await loaded;
  } finally { cdp.close(); }
}

const baoClosed = async (dir: string) => {
  for (const deadline = Date.now() + scaledMs(5000); Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 50))) {
    if (!pidsForDataDir(dir).length) return true;
  }
  return false;
};

for (const { wall, page, before, after } of [
  { wall: "the Times account check", page: "/times", before: /Email me a one-time code/, after: TIMES_ARTICLE },
  { wall: "a plain sign-in form", page: "/account", before: /textbox "Password"/, after: ACCOUNT },
]) test(`a Bao profile whose snapshot shows ${wall} continues in the owner's running Chrome on the same profile`, { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}${page}`], { browser: "bao" }));
  const [opened] = reply.results;
  assert.equal(opened!.exitCode, 0, opened!.stderr);
  assert.match(reply.pick[0]!, /^Browser: Bao profile, named by the agent\./);
  assert.equal(h.attaches(), 0, "an open whose URL and title look normal stays in Bao's profile");
  const baoPort = (await h.calls()).find((call) => call.command === "open")!.port;

  const reply2 = await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }));
  const [snapshot] = reply2.results;
  assert.equal(snapshot!.stdout, after, `the snapshot is the owner's Chrome tab, past the wall: ${reply2.pick.join(" | ")}`);
  assert.equal(h.raises().length, 0, "a successful move does not select or Dock-raise Bao's window");
  assert.doesNotMatch(snapshot!.stdout, before);
  assert.ok(reply2.evidence!.step.summary!.text.startsWith(`${MOVED} Read the page`), reply2.evidence!.step.summary!.text);
  assert.ok(savedSteps(h.home).at(-1)!.summary!.text.startsWith(MOVED), "the run keeps the move on the step where it happened");
  assert.ok(!savedSteps(h.home)[0]!.summary!.text.includes("running Chrome"), "the open before it ran in Bao's own browser");
  assert.deepEqual(reply2.pick, [
    `Browser: Running Chrome over remote debugging, fallback after a sign-in wall. Chrome app: /Applications/Google Chrome.app/Contents/MacOS/Google Chrome. User data: ${h.sourceRoot}. `
      + `Profile: "Default" (Owner) in ${h.sourceRoot}, the only profile. Bao's task tab opened in a background window.`,
  ]);
  await assert.rejects(replyOf(h.proxy.execute("open", [`${h.site}${page}`], { browser: "bao", runId: h.proxy.activeRunId })), /close the current session before choosing a different browser/);
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}${page}`], { browser: "current", runId: h.proxy.activeRunId }))).results[0]!.exitCode, 0);
  assert.equal(h.attaches(), 1);
  assert.ok(await baoClosed(h.baoDir), "Bao closes its own window");

  const reply3 = await replyOf(h.proxy.execute("click", ["@e2"], { runId: h.proxy.activeRunId }));
  const [clicked] = reply3.results;
  assert.equal(clicked!.stdout, "click native output\n");
  assert.deepEqual(reply3.pick, ['Browser: Running Chrome over remote debugging, Chrome profile "Default".']);
  const calls = await h.calls();
  const moved = calls.findIndex((call) => call.port !== baoPort);
  assert.ok(moved > 0);
  assert.deepEqual(calls.slice(moved).map((call) => call.port), calls.slice(moved).map(() => String(h.endpoint.port)), "every later command acts in the owner's Chrome");
  const pageCalls = calls.slice(moved).filter((call) => call.command !== "network");
  assert.equal(pageCalls[0]?.command, "open", "Bao opens the page in its task tab first");
  assert.ok(pageCalls.slice(1).every((call) => call.url === `${h.site}${page}`), "on the same page, in Bao's task tab");

  const runs = new Library(h.home).listRuns();
  assert.equal(runs.length, 1, "the session and its run continue");
  assert.equal(runs[0]!.status, "recording");
  assert.deepEqual(runs[0]!.browser && { route: runs[0]!.browser.route, why: runs[0]!.browser.why }, { route: "current", why: "fallback after a sign-in wall" });
  assert.deepEqual(savedRoutes(h.home), [
    { fromStep: 1, route: "bao", why: "named by the agent", userDataDir: h.baoDir, profile: "Default" },
    { fromStep: 3, route: "current", why: "fallback after a sign-in wall", userDataDir: h.sourceRoot, profile: "Default" },
  ]);

  assert.ok((await h.proxy.finishTask({ outcome: "passed", reason: "fixture" }, h.proxy.activeRunId)).runId);
  // Target.closeTarget answers before Chrome destroys the tab.
  let left: string[] = [];
  for (const deadline = Date.now() + scaledMs(3000); Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 50))) {
    left = (await h.pages()).map((target) => target.targetId).sort();
    if (left.length === h.ownerTabs.length) break;
  }
  assert.deepEqual(left, h.ownerTabs, "only Bao's task tab closes; the owner's tabs stay");
});

test("an open that lands on a sign-in URL in a Bao profile continues in the owner's running Chrome", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao" }));
  const [opened, tabs] = reply.results;
  assert.equal(opened!.stdout, `✓ Article\n  ${h.site}/gate\n`, "the requested page, opened in the owner's Chrome");
  assert.equal(tabs!.stdout, "→ [t1] (Bao task tab) Article\n");
  assert.ok(savedSteps(h.home)[0]!.summary!.text.startsWith(`Bao's own browser hit a sign-in page on 127.0.0.1; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting. Went to `));
  assert.equal(h.raises().length, 0, "a successful move does not select or Dock-raise Bao's window");
  assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, fallback after a sign-in wall\./);
  assert.equal(new Library(h.home).listRuns()[0]!.status, "recording", "the owner wait in Bao's window ended with the move");
  assert.deepEqual(savedRoutes(h.home), [
    { fromStep: 1, route: "bao", why: "named by the agent", userDataDir: h.baoDir, profile: "Default" },
    { fromStep: 1, route: "current", why: "fallback after a sign-in wall", userDataDir: h.sourceRoot, profile: "Default" },
  ]);
  assert.ok(await baoClosed(h.baoDir));
});

test("an open of a sign-in wall records the running Chrome timeout and still returns the halted fallback", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  await h.failOwnerOpen("navigation timed out");
  const { results: [result] } = await replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao" }));
  const reply = JSON.parse(result!.stdout) as { outcome: string; instruction: string };
  assert.equal(result!.exitCode, 0);
  assert.equal(reply.outcome, "halted");
  assert.match(reply.instruction, /owner's running Chrome/);
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const open = (run.steps as RecordedAgentBrowserCommand[])[0]!;
  assert.equal(open.id, "command-1");
  assert.equal(open.native.command, "open");
  assert.equal(open.status, "failed");
  assert.match(open.reason ?? "", /navigation timed out/);
  assert.match((await readStepRecord(h.home, run.id, open.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("a later open of a bound site records the running Chrome timeout and still returns Bao's open", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  boundSessions(path.join(h.sourceRoot, "Default"), ["http://127.0.0.1 3f9a"]);
  await h.failOwnerOpen("navigation timed out");
  const { results: [opened, tabs] } = await replyOf(h.proxy.execute("open", [`${h.site}/plain`], { runId: h.proxy.activeRunId }));
  assert.equal(opened!.exitCode, 0);
  assert.equal(tabs!.exitCode, 0);
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const opens = (run.steps as RecordedAgentBrowserCommand[]).filter((step) => step.native.command === "open");
  assert.equal(opens.length, 2);
  assert.equal(opens[1]!.status, "failed");
  assert.equal(opens[1]!.native.args[0], `${h.site}/plain`);
  assert.match(opens[1]!.reason ?? "", /navigation timed out/);
  assert.match((await readStepRecord(h.home, run.id, opens[1]!.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("a pending open still records the running Chrome timeout when move cleanup throws", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  await h.failOwnerOpen("navigation timed out");
  await h.breakOwnerDaemonPid();
  await assert.rejects(replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao" })), /EISDIR/);
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const open = (run.steps as RecordedAgentBrowserCommand[]).find((step) => step.id === "command-1")!;
  assert.equal(open.native.command, "open");
  assert.equal(open.status, "failed");
  assert.match(open.reason ?? "", /EISDIR/);
  assert.ok(open.native.results.some((result) => /navigation timed out/.test(result.stderr)));
  assert.match((await readStepRecord(h.home, run.id, open.id)).error ?? "", /EISDIR/);
  assert.notEqual(run.status, "passed");
});

test("a route move whose native open times out leaves a failed open and the run is not passed", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  await h.failOwnerOpen("navigation timed out");
  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  const reply = JSON.parse(result!.stdout) as { outcome: string; instruction: string };
  assert.equal(reply.outcome, "halted", "the agent still sees the move fallback, not the native timeout");
  assert.match(reply.instruction, /owner's running Chrome/);
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const open = (run.steps as RecordedAgentBrowserCommand[]).find((step) => step.status === "failed" && step.native.command === "open");
  assert.equal(open?.status, "failed");
  assert.match(open?.reason ?? "", /navigation timed out/);
  assert.match((await readStepRecord(h.home, run.id, open!.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("an open whose tab list fails after a route move stays failed, and the run is not passed", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  await h.failTabList();
  const { results: [opened, tabs] } = await replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao" }));
  assert.equal(opened!.exitCode, 0);
  assert.equal(tabs!.exitCode, 1);
  const runId = h.proxy.activeRunId!;
  await h.proxy.close();
  const run = new Library(h.home).readRun(runId);
  const open = (run.steps as RecordedAgentBrowserCommand[])[0]!;
  assert.equal(open.status, "failed");
  assert.deepEqual(open.native.results.map((result) => result.exitCode), [0, 1]);
  assert.ok(open.summary!.text.startsWith("Bao's own browser hit a sign-in page on 127.0.0.1; continued in your running Chrome"), open.summary!.text);
  assert.notEqual(open.afterShotError, "Page screenshot unavailable: page closed.");
  assert.equal((await readStepRecord(h.home, run.id, open.id)).status, "failed");
  assert.notEqual(run.status, "passed");
});

test("a route open whose page read fails after the move still ends in the record", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  h.missNextOwnerRead();
  const runId = h.proxy.activeRunId!;
  await assert.rejects(replyOf(h.proxy.execute("click", ["@e5"], { runId })));
  await h.proxy.close();
  const run = new Library(h.home).readRun(runId);
  const route = (run.steps as RecordedAgentBrowserCommand[]).filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  assert.equal(route.status, "failed");
  const record = await readStepRecord(h.home, run.id, route.id);
  assert.equal(record.status, "failed");
  assert.ok(record.endedAt);
  assert.notEqual(run.status, "passed");
});

test("a route open whose cleanup fails after a failed move still ends failed in the record", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  await h.failOwnerOpen("navigation timed out");
  await h.breakOwnerDaemonPid();
  const runId = h.proxy.activeRunId!;
  await assert.rejects(replyOf(h.proxy.execute("click", ["@e5"], { runId })), /EISDIR/);
  await h.proxy.close();
  const run = new Library(h.home).readRun(runId);
  const route = (run.steps as RecordedAgentBrowserCommand[]).filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  assert.equal(route.status, "failed");
  assert.match(route.reason ?? "", /navigation timed out/);
  assert.match((await readStepRecord(h.home, run.id, route.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

const consoleTexts = (record: StepNetworkRecord) => ((record.console as { result?: { messages?: { text: string }[] } } | undefined)?.result?.messages ?? []).map((message) => message.text);

async function pageRead(home: string, runId: string, record: StepNetworkRecord, phase: "before" | "after"): Promise<PageState> {
  const entry = record.page?.[phase];
  assert.ok(entry && "file" in entry, `${phase} page read: ${entry && "error" in entry ? entry.error : "missing"}`);
  return JSON.parse(gunzipSync(await readFile(path.join(home, "runs", runId, entry.file))).toString("utf8")) as PageState;
}

test("a route open made during a move keeps its own console, page state and picture", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  const runId = h.proxy.activeRunId!;
  assert.equal((await replyOf(h.proxy.execute("click", ["@e5"], { runId }))).results[0]!.exitCode, 0);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId }))).results[0]!.exitCode, 0);
  const steps = savedSteps(h.home);
  const route = steps.filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  const record = await readStepRecord(h.home, runId, route.id);
  assert.equal(record.status, "passed");
  assert.deepEqual(consoleTexts(record), [`opened ${h.site}/article on ${h.endpoint.port}`]);
  assert.equal((await pageRead(h.home, runId, record, "before")).url, "about:blank");
  assert.equal((await pageRead(h.home, runId, record, "after")).url, `${h.site}/article`);
  assert.ok(route.afterShot, route.afterShotError);
  for (const step of steps.filter((item) => item.id !== route.id)) {
    const texts = consoleTexts(await readStepRecord(h.home, runId, step.id));
    assert.ok(!texts.some((text) => text.endsWith(` on ${h.endpoint.port}`)), `${step.id} ${step.native.command}: ${texts.join(" | ")}`);
  }
});

test("a route open made during a move waits only for the open, not for its before read", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  const slow = scaledMs(5000);
  h.slowNextOwnerPageRead(slow);
  const runId = h.proxy.activeRunId!;
  assert.equal((await replyOf(h.proxy.execute("click", ["@e5"], { runId }))).results[0]!.exitCode, 0);
  const route = savedSteps(h.home).filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  const record = await readStepRecord(h.home, runId, route.id);
  const before = record.page?.before;
  assert.ok(before && "file" in before, JSON.stringify(before));
  assert.ok(before.ms >= slow, `the before read took ${before.ms} ms`);
  assert.equal(record.waits.length, 1);
  assert.ok(record.waits[0]!.ms < slow, `the open waited ${record.waits[0]!.ms} ms`);
});

test("a failed route open during a move keeps its error, the destination's console and its page state", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);
  await h.failOwnerOpen("navigation timed out");
  const runId = h.proxy.activeRunId!;
  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId }));
  assert.equal((JSON.parse(result!.stdout) as { outcome: string }).outcome, "halted");
  await h.proxy.close();
  const route = savedSteps(h.home).filter((step) => step.native.command === "open").at(-1)!;
  assert.notEqual(route.id, "command-1");
  const record = await readStepRecord(h.home, runId, route.id);
  assert.equal(record.status, "failed");
  assert.match(record.error ?? "", /navigation timed out/);
  assert.deepEqual(consoleTexts(record), [`open failed on ${h.endpoint.port}`]);
  assert.equal((await pageRead(h.home, runId, record, "before")).url, "about:blank");
  assert.equal((await pageRead(h.home, runId, record, "after")).url, "about:blank");
});

test("a wait retry keeps the wait and records a passed route open", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  h.missNextRead();
  const why = "Wait for the sign-in to clear.";
  const { results: [moved] } = await replyOf(h.proxy.execute("wait_for_owner", ["5000"], { runId: h.proxy.activeRunId, why }));
  assert.equal(moved!.stdout, `\u2713 Article\n  ${h.site}/article\n`);
  const run = new Library(h.home).listRuns()[0]!;
  const steps = run.steps as RecordedAgentBrowserCommand[];
  const wait = steps.find((step) => step.native.command === "wait_for_owner");
  const route = steps.filter((step) => step.native.command === "open").at(-1)!;
  assert.equal(wait?.why, why);
  assert.notEqual(route.id, wait?.id);
  assert.equal(route.status, "passed");
  assert.equal((await readStepRecord(h.home, run.id, wait!.id)).why, why);
  assert.equal((await readStepRecord(h.home, run.id, route.id)).status, "passed");
  assert.ok(route.afterShot, route.afterShotError);
});

test("a snapshot route move that times out keeps the snapshot and a failed open", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/account`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await h.failOwnerOpen("navigation timed out");
  const { results: [shot] } = await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }));
  assert.equal(shot!.exitCode, 0);
  const snapshot = savedSteps(h.home).find((step) => step.native.command === "snapshot");
  assert.equal(snapshot?.native.command, "snapshot");
  await h.proxy.close();
  const run = new Library(h.home).listRuns()[0]!;
  const open = (run.steps as RecordedAgentBrowserCommand[]).find((step) => step.status === "failed" && step.native.command === "open");
  assert.match(open?.reason ?? "", /navigation timed out/);
  assert.equal((await readStepRecord(h.home, run.id, snapshot!.id)).command, "snapshot");
  assert.match((await readStepRecord(h.home, run.id, open!.id)).error ?? "", /navigation timed out/);
  assert.notEqual(run.status, "passed");
});

test("a route move that keeps an open keeps the agent's why", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  const why = "Fetch the statement.";
  await replyOf(h.proxy.execute("open", [`${h.site}/gate`], { browser: "bao", why }));
  const run = new Library(h.home).listRuns()[0]!;
  const step = (run.steps as RecordedAgentBrowserCommand[])[0]!;
  assert.equal(step.native.command, "open");
  assert.equal(step.why, why);
  assert.equal((await readStepRecord(h.home, run.id, step.id)).why, why);
});

test("a page with no wall stays in Bao's profile", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const reply = await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }));
  assert.equal(reply.results[0]!.stdout, NO_WALL);
  assert.deepEqual(reply.pick, ['Browser: Bao profile, Chrome profile "Default".']);
  assert.equal(h.attaches(), 0);
  assert.deepEqual((await h.pages()).map((target) => target.targetId).sort(), h.ownerTabs, "Bao opened nothing in the owner's Chrome");
});

test("wait_for_owner on a Bao profile moves to the owner's running Chrome before it waits", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const reply2 = await replyOf(h.proxy.execute("wait_for_owner", ["1000"], { runId: h.proxy.activeRunId }));
  const [moved] = reply2.results;
  assert.equal(moved!.stdout, `✓ The Best Pizza in New York City - The New York Times\n  ${h.site}/times\n`);
  assert.ok(reply2.evidence!.step.summary!.text.startsWith(`Bao's own browser hit a step that needs the owner on 127.0.0.1; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting.`));
  assert.match(reply2.pick[0]!, /^Browser: Running Chrome over remote debugging, fallback after a sign-in wall\./);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, TIMES_ARTICLE);
  assert.ok(await baoClosed(h.baoDir));
  const begin = Date.now();
  const { results: [waiting] } = await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }));
  assert.ok(Date.now() - begin >= 250, "a wait in Running Chrome is a real wait");
  const reply = JSON.parse(waiting!.stdout) as { outcome: string; instruction: string };
  assert.equal(reply.outcome, "recording");
  assert.match(reply.instruction, /The wait is over and the run is recording/);
  assert.equal(h.attaches(), 1);
});

test("when the owner's running Chrome does not attach, the wait stays in Bao's window with the fallback calls, and every wait_for_owner tries again", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const reply2 = await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }));
  assert.equal(reply2.results[0]!.stdout, TIMES_CHECK, "the snapshot of Bao's window stands");
  const raised = h.order().findIndex((item) => item === "Target.activateTarget" || item === "Browser.setWindowBounds");
  assert.ok(h.order().indexOf("attach") < raised, "the raise follows the failed open, and does not come first");
  const raises = h.order().filter((item) => item === "Target.activateTarget" || item === "Browser.setWindowBounds").length;
  assert.ok(raises > 0, "a declined move raises once");
  assert.deepEqual(reply2.pick, ['Browser: Bao profile, Chrome profile "Default".', REFUSED]);
  const fallback = `To take it, call agent_browser with {"command":"close","run_id":"${h.proxy.activeRunId}"}, then with {"command":"open","args":["${h.site}/times"],"browser":"current","profile":"Default"}.`;
  const reply3 = await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }));
  const [waiting] = reply3.results;
  const reply = JSON.parse(waiting!.stdout) as { outcome: string; instruction: string };
  assert.equal(reply.outcome, "waiting");
  assert.match(reply.instruction, /in this Bao window/);
  assert.ok(reply.instruction.includes(fallback), reply.instruction);
  assert.deepEqual(reply3.pick, ['Browser: Bao profile, Chrome profile "Default".', REFUSED.replace("a sign-in or verification prompt", "a step that needs the owner")]);
  assert.equal(h.attaches(), 2, "the explicit wait tried the owner's running Chrome again");
  assert.equal(h.order().filter((item) => item === "Target.activateTarget" || item === "Browser.setWindowBounds").length, raises, "a second command does not raise again");
  assert.equal(pidsForDataDir(h.baoDir).length > 0, true, "Bao's window stays open for the owner");

  const { results: [halted] } = await replyOf(h.proxy.execute("click", ["@e1"], { runId: h.proxy.activeRunId }));
  assert.equal((JSON.parse(halted!.stdout) as { outcome: string }).outcome, "halted");
  assert.ok((JSON.parse(halted!.stdout) as { instruction: string }).instruction.includes(fallback));
  assert.equal(h.attaches(), 2, "only an explicit wait_for_owner tries again");

  h.allow();
  const reply4 = await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }));
  const [moved] = reply4.results;
  assert.equal(moved!.stdout, `✓ The Best Pizza in New York City - The New York Times\n  ${h.site}/times\n`);
  assert.equal(h.attaches(), 3);
  assert.match(reply4.pick[0]!, /^Browser: Running Chrome over remote debugging, fallback after a sign-in wall\./);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, TIMES_ARTICLE);
  assert.ok(await baoClosed(h.baoDir));
});

test("a URL wall reopens the page before the wall, not the latest open, and the line names the wall's host", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const wall = `http://localhost:${new URL(h.site).port}/login`;
  await navigateBao(h.baoDir, "/restaurant", wall);

  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(result!.stdout, `\u2713 Article\n  ${h.site}/restaurant\n`, "Running Chrome opens the restaurant page, not the latest open and not the sign-in URL");
  const step = savedSteps(h.home).at(-1)!;
  assert.deepEqual(step.native.args, [`${h.site}/restaurant`]);
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a sign-in page on localhost; continued in your running Chrome"), step.summary!.text);
  const sentence = step.summary!.text.slice(0, step.summary!.text.indexOf("Take a fresh snapshot"));
  assert.ok(!sentence.includes("127.0.0.1"), step.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a later wait on a dialog an earlier wait_for_owner started does not call it a sign-in page", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal((JSON.parse((await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }))).results[0]!.stdout) as { outcome: string }).outcome, "waiting");
  h.allow();
  const { results: [moved] } = await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }));
  assert.equal(moved!.stdout, `\u2713 The Best Pizza in New York City - The New York Times\n  ${h.site}/times\n`);
  const step = savedSteps(h.home).at(-1)!;
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a step that needs the owner on 127.0.0.1; continued in your running Chrome"), step.summary!.text);
  assert.ok(!step.summary!.text.includes("a sign-in page"), step.summary!.text);
  assert.ok(!step.summary!.text.includes("a sign-in or verification prompt"), step.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a title-only human check reopens its own URL", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const moment = `http://localhost:${new URL(h.site).port}/moment`;
  await navigateBao(h.baoDir, "/restaurant", moment);
  const { results: [check] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  const checkReply = JSON.parse(check!.stdout) as { outcome: string; instruction: string };
  assert.equal(checkReply.outcome, "halted", "the check page is still a wall in Running Chrome, so the owner clears it there");
  assert.match(checkReply.instruction, /clear the check on localhost/);
  const checkStep = savedSteps(h.home).at(-1)!;
  assert.deepEqual(checkStep.native.args, [moment], "Running Chrome opens the check page, not the restaurant page");
  assert.ok(checkStep.summary!.text.startsWith("Bao's own browser hit a human check on localhost"), checkStep.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a sign-in title on the same host reopens its own URL", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const story = `${h.site}/story`;
  await navigateBao(h.baoDir, "/restaurant", story);
  const { results: [titleMove] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  const titleReply = JSON.parse(titleMove!.stdout) as { outcome: string; instruction: string };
  assert.equal(titleReply.outcome, "halted", "a Sign in title is still a wall on that URL");
  assert.match(titleReply.instruction, /sign in to 127\.0\.0\.1/);
  const titleStep = savedSteps(h.home).at(-1)!;
  assert.deepEqual(titleStep.native.args, [story], "Running Chrome opens that URL, not the page before it");
  assert.ok(titleStep.summary!.text.startsWith("Bao's own browser hit a sign-in page on 127.0.0.1"), titleStep.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("an open that lands on a same-host sign-in title reopens that open, not the page before it", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const story = `http://localhost:${new URL(h.site).port}/story`;
  const { results: [opened] } = await replyOf(h.proxy.execute("open", [story], { runId: h.proxy.activeRunId }));
  const reply = JSON.parse(opened!.stdout) as { outcome: string; instruction: string };
  assert.equal(reply.outcome, "halted", "the sign-in title is still a wall on the page the open asked for");
  assert.match(reply.instruction, /sign in to localhost/);
  const step = savedSteps(h.home).at(-1)!;
  assert.deepEqual(step.native.args, [story], "Running Chrome opens the page this open asked for, not the earlier site");
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a sign-in page on localhost"), step.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a sign-in title on another host reopens the page the agent was on", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const authorize = `http://localhost:${new URL(h.site).port}/authorize`;
  await navigateBao(h.baoDir, "/restaurant", authorize);
  const { results: [moved] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(moved!.stdout, `✓ Article
  ${h.site}/restaurant
`, "not the authorize URL");
  const step = savedSteps(h.home).at(-1)!;
  assert.deepEqual(step.native.args, [`${h.site}/restaurant`], "Running Chrome opens the page the agent was on");
  assert.ok(!JSON.stringify(step.native.args).includes("localhost"), JSON.stringify(step.native.args));
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a sign-in page on localhost"), step.summary!.text);
  assert.ok(await baoClosed(h.baoDir));
});

test("wait_for_owner that reads a fresh sign-in URL reopens the page before it, not the sign-in URL", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", `${h.site}/restaurant`);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const login = `http://localhost:${new URL(h.site).port}/login`;
  await navigateBao(h.baoDir, "/restaurant", login);
  const { results: [moved] } = await replyOf(h.proxy.execute("wait_for_owner", ["1000"], { runId: h.proxy.activeRunId }));
  assert.equal(moved!.stdout, `\u2713 Article\n  ${h.site}/restaurant\n`, "not the sign-in URL");
  const text = savedSteps(h.home).at(-1)!.summary!.text;
  assert.ok(text.startsWith("Bao's own browser hit a sign-in page on localhost"), text);
  assert.ok(!text.includes("a step that needs the owner"), text);
  assert.ok(await baoClosed(h.baoDir));
});

test("a blank page does not become the page Running Chrome opens", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "/article", "about:blank");
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.exitCode, 0);
  await navigateBao(h.baoDir, "about:blank", `${h.site}/login`);
  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(result!.stdout, `\u2713 Article\n  ${h.site}/article\n`, "the page before the blank popup, not about:blank and not the sign-in URL");
  assert.ok(!result!.stdout.includes("about:blank"));
  assert.ok(await baoClosed(h.baoDir));
});

test("a command that meets a sign-in page between commands does not run; Bao records the open it ran in the owner's Chrome", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  await navigateBao(h.baoDir, "/article", `${h.site}/login`);

  const { results: [result] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(result!.stdout, `✓ Article\n  ${h.site}/article\n`, "the open in the owner's Chrome, not a click");
  assert.ok(!(await h.calls()).some((call) => call.command === "click"), "the click never ran");
  const step = savedSteps(h.home).at(-1)!;
  assert.deepEqual({ command: step.native.command, args: step.native.args }, { command: "open", args: [`${h.site}/article`] });
  assert.ok(step.summary!.text.startsWith("Bao's own browser hit a sign-in page on 127.0.0.1; continued in your running Chrome"), step.summary!.text);
  assert.doesNotMatch(step.summary!.text, /Clicked/);
  assert.equal(h.raises().length, 0, "the move closes Bao's window without selecting it or cycling the Dock");
  assert.ok(await baoClosed(h.baoDir));
});

test("a press that lands on a sign-in page keeps its own output, and the next command moves", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const { results: [pressed] } = await replyOf(h.proxy.execute("press", ["Enter"], { runId: h.proxy.activeRunId }));
  assert.equal(pressed!.stdout, "press native output\n", "the press result is the press, not the later open and not a halted reply");
  assert.equal(h.attaches(), 0, "the press only notes the wall");
  assert.equal(h.raises().length, 0, "a wall noted after the press is not raised in that command");
  const pressStep = savedSteps(h.home).at(-1)!;
  assert.equal(pressStep.native.command, "press");
  assert.equal(pressStep.native.results[0]?.stdout, "press native output\n");
  assert.equal(pressStep.summary!.text.includes("running Chrome"), false);
  const { results: [next] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(next!.stdout, `\u2713 Article\n  ${h.site}/article\n`, "the next command moves; it does not click");
  assert.equal(h.attaches(), 1);
  assert.equal((await h.calls()).some((call) => call.command === "click"), false);
  const steps = savedSteps(h.home);
  assert.equal(steps.at(-2)!.native.command, "press");
  assert.equal(steps.at(-2)!.native.results[0]?.stdout, "press native output\n");
  assert.equal(steps.at(-1)!.native.command, "open");
  assert.ok(await baoClosed(h.baoDir));
});

test("a transient first page read on wait_for_owner still moves a normal page and records the open", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  h.missNextRead();
  const { results: [moved] } = await replyOf(h.proxy.execute("wait_for_owner", ["5000"], { runId: h.proxy.activeRunId }));
  assert.equal(h.metadataMisses(), 1, "the first page-metadata read failed");
  assert.equal(moved!.stdout, `\u2713 Article\n  ${h.site}/article\n`);
  assert.equal(savedSteps(h.home).at(-1)!.native.command, "open", "a recovered move is an open step, not wait_for_owner");
  assert.equal(h.attaches(), 1, "a normal page still tries Running Chrome");
  assert.equal(h.raises().length, 0, "a successful move does not raise Bao");
  assert.ok(await baoClosed(h.baoDir));
});

test("a recovered page still leaves time to see the owner leave after a slow refused move", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  h.missNextRead();
  h.slow(3000);
  const waiting = replyOf(h.proxy.execute("wait_for_owner", ["2000"], { runId: h.proxy.activeRunId }));
  for (const deadline = Date.now() + scaledMs(30_000); h.attaches() === 0 && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.attaches(), 1, "the recovered move began");
  await navigateBao(h.baoDir, "/article", `${h.site}/account`);
  const [ready] = (await waiting).results;
  assert.equal(h.metadataMisses(), 1, "the first page-metadata read failed");
  assert.equal((JSON.parse(ready!.stdout) as { outcome: string }).outcome, "ready", "the refused move still left time to see the owner leave");
  const step = savedSteps(h.home).at(-1)!;
  assert.equal(step.native.command, "wait_for_owner", "a declined recovered move is not recorded as open");
  assert.ok((step.endedAt ?? 0) - step.startedAt >= 750, "the recorded wait includes the time spent watching the page");
});

test("a screenshot that lands on a sign-in page keeps its file after the move", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const { results: [shot] } = await replyOf(h.proxy.execute("screenshot", [], { runId: h.proxy.activeRunId }));
  assert.match(shot!.stdout, /Screenshot saved to shot\.png/);
  assert.equal(h.attaches(), 0, "the screenshot only notes the wall");
  assert.equal(h.raises().length, 0, "a wall noted after the screenshot is not raised in that command");
  const { results: [next] } = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  assert.equal(next!.stdout, `\u2713 Article\n  ${h.site}/article\n`, "the next command moves");
  const run = new Library(h.home).listRuns()[0]!;
  const step = (run.steps as RecordedAgentBrowserCommand[]).find((item) => item.native.command === "screenshot")!;
  assert.equal(step.afterShot, undefined, "an owner wait takes no new page picture");
  assert.equal(step.afterShotError, "Owner input is private; no page screenshot or snapshot was taken.");
  const artifact = step.native.screenshots[0]!;
  assert.deepEqual(await readFile(path.join(h.home, "shots", "runs", run.id, artifact.file)), Buffer.from(PNG_B64, "base64"));
  assert.ok(await baoClosed(h.baoDir));
});

test("an owner who reaches the account page during the raise ends the wait", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const endpoint = await readDevToolsActivePort(path.join(h.baoDir, "DevToolsActivePort"));
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  try {
    const tab = (await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets")).targetInfos
      .find((target) => target.type === "page" && target.url.endsWith("/article"))!;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await cdp.send("Runtime.evaluate", { expression: `document.getElementById('snapshot').textContent = ${JSON.stringify(SIGN_IN_FORM)}`, returnByValue: true }, sessionId);
    await cdp.send("Target.detachFromTarget", { sessionId });
  } finally { cdp.close(); }
  h.duringRaise(() => navigateBao(h.baoDir, "/article", `${h.site}/account`));
  const { results: [shot] } = await replyOf(h.proxy.execute("snapshot", [], { visual: true, runId: h.proxy.activeRunId }));
  assert.equal(shot!.stdout, SIGN_IN_FORM, "the declined in-page move keeps the snapshot stdout");
  assert.ok(h.raises().length > 0, "the declined move still raises once");
  const { results: [done] } = await replyOf(h.proxy.execute("wait_for_owner", ["5000"], { runId: h.proxy.activeRunId }));
  assert.equal((JSON.parse(done!.stdout) as { outcome: string }).outcome, "ready", "the page the owner reached during the raise is not the wall");
});

test("an owner wait does not measure a new heading with a native box read", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { visual: true, runId: h.proxy.activeRunId }))).results[0]!.stdout, NO_WALL);
  const endpoint = await readDevToolsActivePort(path.join(h.baoDir, "DevToolsActivePort"));
  const cdp = await connectCdp(endpoint.port, endpoint.browserPath);
  try {
    const tab = (await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets")).targetInfos
      .find((target) => target.type === "page" && target.url.endsWith("/article"))!;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
    await cdp.send("Runtime.evaluate", { expression: `document.getElementById('snapshot').textContent = ${JSON.stringify(SIGN_IN_FORM)}`, returnByValue: true }, sessionId);
    await cdp.send("Target.detachFromTarget", { sessionId });
  } finally { cdp.close(); }
  const before = await h.calls();
  const { results: [shot] } = await replyOf(h.proxy.execute("snapshot", [], { visual: true, runId: h.proxy.activeRunId }));
  assert.equal(shot!.stdout, SIGN_IN_FORM, "the declined in-page move keeps the snapshot stdout");
  assert.equal((await h.calls()).slice(before.length).some((call) => call.command === "get"), false, "an owner wait does not run get box");
  assert.ok(h.raises().length > 0, "the declined move still raises once");
});

test("a command whose move lands on a sign-in page in the owner's Chrome halts there, and the run keeps the move on its step", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/trap`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal(h.attaches(), 0, "the page has no wall in Bao's own browser");
  await navigateBao(h.baoDir, "/trap", `${h.site}/login`);

  const reply = await replyOf(h.proxy.execute("click", ["@e5"], { runId: h.proxy.activeRunId }));
  const [result] = reply.results;
  assert.equal((JSON.parse(result!.stdout) as { outcome: string }).outcome, "halted");
  assert.equal(h.attaches(), 1);
  assert.ok(!(await h.calls()).some((call) => call.command === "click"), "the click never ran");
  const steps = savedSteps(h.home);
  const step = steps.at(-1)!;
  assert.deepEqual({ command: step.native.command, args: step.native.args }, { command: "open", args: [`${h.site}/trap`] });
  assert.ok(step.summary!.text.startsWith(`Bao's own browser hit a sign-in page on 127.0.0.1; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting. Went to `), step.summary!.text);
  const click = steps.find((item) => item.native.command === "click");
  assert.match(click?.summary?.text ?? "", /Your turn: sign in/, click?.summary?.text);
  assert.ok(!steps[0]!.summary!.text.includes("running Chrome"), "the first open ran in Bao's own browser");
  assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, fallback after a sign-in wall\./);
  assert.ok(await baoClosed(h.baoDir));
});

test("a slow failed move on wait_for_owner still leaves time to see the owner clear the wall in Bao's window", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal((await replyOf(h.proxy.execute("snapshot", [], { runId: h.proxy.activeRunId }))).results[0]!.stdout, TIMES_CHECK);
  assert.equal((JSON.parse((await replyOf(h.proxy.execute("wait_for_owner", ["300"], { runId: h.proxy.activeRunId }))).results[0]!.stdout) as { outcome: string }).outcome, "waiting");
  await navigateBao(h.baoDir, "/times", `${h.site}/article`);
  h.slow(2500);
  const { results: [ready] } = await replyOf(h.proxy.execute("wait_for_owner", ["2000"], { runId: h.proxy.activeRunId }));
  assert.equal((JSON.parse(ready!.stdout) as { outcome: string }).outcome, "ready", "the retry took longer than the timeout, yet Bao still read the page");
  assert.equal(h.attaches(), 3);
});

test("a sign-in the owner finishes during a slow failed move still ends the wait_for_owner that started before it", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  assert.equal(h.attaches(), 0);
  h.slow(3000);
  const waiting = replyOf(h.proxy.execute("wait_for_owner", ["2000"], { runId: h.proxy.activeRunId }));
  for (const deadline = Date.now() + scaledMs(30_000); h.attaches() === 0 && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.attaches(), 1, "the move began");
  await navigateBao(h.baoDir, "/article", `${h.site}/account`);
  const [ready] = (await waiting).results;
  assert.equal((JSON.parse(ready!.stdout) as { outcome: string }).outcome, "ready", "the page changed after the wait began, during the move");
});

const OWNER_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

test("an open that names no browser runs in the owner's running Chrome, and Bao starts no Chrome of its own", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}/article`]));
  const [opened] = reply.results;
  assert.equal(opened!.stdout, `✓ Article\n  ${h.site}/article\n`);
  assert.deepEqual(reply.pick, [`Browser: Running Chrome over remote debugging, the default. Chrome app: ${OWNER_CHROME}. User data: ${h.sourceRoot}. `
    + `Profile: "Default" (Owner) in ${h.sourceRoot}, the only profile. Bao's task tab opened in a background window.`]);
  assert.deepEqual(h.launched(), [], "no Bao profile and no sign-in import");
});

test("when running Chrome cannot be used, a named Bao profile on a bound site says why on its own line", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  const why = "Bao could not use your running Chrome: Chrome is not open. Open Google Chrome, then try again.";
  const reply = await replyOf(h.proxy.execute("open", ["https://www.nytimes.com/"], { browser: "bao" }));
  assert.equal(reply.results[0]!.exitCode, 0);
  assert.match(reply.pick[0]!, /^Browser: Bao profile, fallback when running Chrome could not be used\./);
  assert.equal(reply.pick[1], why);
  const saved = new Library(h.home).listRuns()[0]!.browser;
  assert.equal(saved && "unread" in saved ? saved.unread : undefined, undefined);
  assert.deepEqual(h.launched(), ["bao"]);
});

test("when running Chrome cannot be used, a named copy on a bound site says why on its own line", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  const reply = await replyOf(h.proxy.execute("open", ["https://www.nytimes.com/"], { browser: "copy" }));
  assert.equal(reply.results[0]!.exitCode, 0);
  assert.match(reply.pick[0]!, /^Browser: Chrome copy, fallback when running Chrome could not be used\./);
  assert.equal(reply.pick[1], "Bao could not use your running Chrome: Chrome is not open. Open Google Chrome, then try again.");
});

test("when running Chrome cannot be used, an open that names no browser runs in Bao's profile without a sign-in import and says why in one line", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "refused");
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}/article`]));
  assert.equal(reply.results[0]!.exitCode, 0);
  assert.equal(reply.pick.length, 1, reply.pick.join(" | "));
  assert.match(reply.pick[0]!, /^Browser: Bao profile, fallback when running Chrome could not be used\. Chrome app: .+\. User data: .+agent-browser-profile\. /);
  assert.ok(reply.pick[0]!.endsWith("Bao imports no sign-ins: Bao could not use your running Chrome: Chrome is not open. Open Google Chrome, then try again."), reply.pick[0]);
  assert.deepEqual(h.launched(), ["bao"], "Bao's own profile, and no import Chrome");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/times`], { runId: h.proxy.activeRunId }))).results[0]!.exitCode, 0);
  assert.deepEqual(h.launched(), ["bao"], "a later open imports nothing either");
});

for (const url of ["https://www.google.com/maps/@40.73,-73.99,14z", "https://www.nytimes.com/2026/11/09/dining/best-pizza.html"]) {
  test(`browser=bao on ${new URL(url).hostname} opens in the owner's running Chrome and imports nothing`, { timeout: scaledMs(60_000) }, async (t) => {
    const h = await harness(t, "works");
    const reply = await replyOf(h.proxy.execute("open", [url], { browser: "bao" }));
    assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, this site ties its sign-in to your Chrome\. .+ Profile: "Default" \(Owner\)/);
    assert.equal(h.attaches(), 1);
    assert.deepEqual(h.launched(), [], "no Bao profile and no sign-in import");
    assert.equal(new Library(h.home).listRuns()[0]!.browser?.why, "this site ties its sign-in to your Chrome");
  });
}

test("a site in the Chrome profile's device-bound session table opens in running Chrome, even on browser=copy", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  boundSessions(path.join(h.sourceRoot, "Default"), ["http://127.0.0.1 3f9a"]);
  const reply = await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "copy" }));
  assert.equal(reply.results[0]!.stdout, `✓ Article\n  ${h.site}/article\n`);
  assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, this site ties its sign-in to your Chrome\./);
  assert.deepEqual(h.launched(), []);
});

test("a later open of a site that ties its sign-in to Chrome moves the Bao-profile session there before any import", { timeout: scaledMs(60_000) }, async (t) => {
  const h = await harness(t, "works");
  assert.equal((await replyOf(h.proxy.execute("open", [`${h.site}/article`], { browser: "bao" }))).results[0]!.exitCode, 0);
  const reply = await replyOf(h.proxy.execute("open", ["https://www.nytimes.com/"], { runId: h.proxy.activeRunId }));
  const line = `Bao did not open www.nytimes.com in its own browser because this site ties its sign-in to your Chrome; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting.`;
  assert.ok(savedSteps(h.home).at(-1)!.summary!.text.startsWith(line), savedSteps(h.home).at(-1)!.summary!.text);
  assert.match(reply.pick[0]!, /^Browser: Running Chrome over remote debugging, this site ties its sign-in to your Chrome\./);
  assert.ok(!(new Library(h.home).listRuns()[0]!.signInImports ?? []).some((report) => report.origin.includes("nytimes")), "no import for the Times");
  assert.deepEqual(h.launched(), ["bao"], "no import Chrome");
  assert.ok(await baoClosed(h.baoDir));
});
