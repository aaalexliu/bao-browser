import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import type { CurrentChrome } from "../../src/cdp-live/chrome-hold";
import * as currentChrome from "../../src/cdp-live/current-chrome";
import { readDevToolsActivePort } from "../../src/cdp/endpoint";
import { connectCdp, type CdpSocket } from "../../src/cdp/socket";
import * as sockets from "../../src/cdp/socket";
import { AgentBrowserProxy } from "../../src/engines/agent-browser-proxy";
import type { StepNetworkRecord } from "../../src/recording/step-har";
import type { PageState } from "../../src/recording/step-page";
import type { RecordedAgentBrowserCommand } from "../../src/engines/agent-browser-record";
import * as bao from "../../src/profiles/bao-profile";
import * as launches from "../../src/chrome/launch";
import { closeRetainedChrome, pidsForDataDir } from "../../src/chrome/launch";
import { Library } from "../../src/v1/store";
import { chromeProfiles } from "./chrome-profiles";
import { LIST_TARGETS } from "./fake-agent-browser";
import { holds, until } from "./wait";
import { replyOf } from "./command-reply";

export const TIMES_CHECK = `- generic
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
export const TIMES_ARTICLE = `- banner
  - link "The New York Times homepage" [ref=e1]
  - button "Log in" [ref=e2]
- main
  - heading "The Best Pizza in New York City" [level=1, ref=e3]
  - link "Joe's Pizza" [ref=e4]
`;
export const SIGN_IN_FORM = `- main
  - heading "Sign in to Example" [level=1, ref=e1]
  - textbox "Email" [ref=e2]
  - textbox "Password" [ref=e3]
  - button "Sign in" [ref=e4]
`;
export const ACCOUNT = `- main
  - heading "Your account" [level=1, ref=e1]
  - link "Sign out" [ref=e2]
`;
export const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=";
export const NO_WALL = `- banner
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

export async function harness(t: TestContext, initial: "works" | "refused") {
  let attach = initial;
  let attachHeld: Promise<void> | undefined;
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

  const owner = await launch({ userDataDir: path.join(root, "owner"), headless: true,
    appendArgs: ["--host-resolver-rules=MAP *google.com ~NOTFOUND, MAP *nytimes.com ~NOTFOUND"] });
  const endpoint = await readDevToolsActivePort(owner.portFile);
  const probe = await connectCdp(endpoint.port, endpoint.browserPath);
  await probe.send("Storage.setCookies", { cookies: [{ name: "device", value: "known", url: site }] });
  await probe.send("Target.createTarget", { url: `${site}/article` });
  t.mock.method(currentChrome, "openTaskTab", async (chrome: Pick<CurrentChrome, "cdp">) => {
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
  let duringOwnerRead: (() => void) | undefined;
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
      if (method === "DOMSnapshot.captureSnapshot" && port === endpoint.port) {
        const run = duringOwnerRead;
        duringOwnerRead = undefined;
        run?.();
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
    await attachHeld;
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
const {connectCdp}=require(${JSON.stringify(path.resolve(__dirname, "../../src/cdp/socket.js"))});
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
    allow: () => { attach = "works"; }, holdAttach: () => { let release!: () => void; attachHeld = new Promise((resolve) => { release = resolve; }); return release; },
    missNextRead: () => { misses += 1; }, duringNextOwnerPageRead: (run: () => void) => { duringOwnerRead = run; }, missNextOwnerRead: () => { ownerMisses += 1; }, metadataMisses: () => missed,
    failOwnerOpen: (message: string) => writeFile(ownerOpenFail, message),
    breakOwnerDaemonPid: () => writeFile(ownerPidBroken, ""),
    failTabList: () => writeFile(tabListFail, ""),
    duringRaise: (run: () => Promise<void>) => { duringRaise = run; } };
}

export const MOVED = `Bao's own browser hit a sign-in or verification prompt on 127.0.0.1; continued in your running Chrome (Chrome profile "Default", Owner) over remote debugging. Take a fresh snapshot before acting.`;
export const REFUSED = "Bao's own browser hit a sign-in or verification prompt on 127.0.0.1. Bao could not continue in your running Chrome over remote debugging: Chrome is not open. Open Google Chrome, then try again. The session stays in Bao's window; Bao tries again on the next wait_for_owner.";
export const savedSteps = (home: string) => new Library(home).listRuns()[0]!.steps as RecordedAgentBrowserCommand[];
export const savedRoutes = (home: string) => new Library(home).listRuns()[0]!.routes?.map((item) => ({
  fromStep: item.fromStep,
  route: item.browser.route,
  why: item.browser.why,
  userDataDir: item.browser.route === "extension" ? undefined : item.browser.userDataDir,
  profile: item.browser.route === "extension" ? undefined : item.browser.profile?.directory,
}));

export async function navigateBao(baoDir: string, from: string, to: string): Promise<void> {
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

export const baoClosed = (dir: string) => until("Bao to close its own window", () => pidsForDataDir(dir).length === 0, 5000);

export async function waitWhileMoveIsSlow(h: Awaited<ReturnType<typeof harness>>, whileMoving?: () => Promise<void>) {
  const attached = h.attaches();
  const finishMove = h.holdAttach();
  let ended = false;
  const waiting = replyOf(h.proxy.execute("wait_for_owner", ["2000"], { runId: h.proxy.activeRunId })).finally(() => { ended = true; });
  await until("the move to begin", () => h.attaches() > attached, 30_000);
  await whileMoving?.();
  await holds("the wait goes on past its own 2 s while the move runs", () => !ended, 2500);
  finishMove();
  return waiting;
}

export const consoleTexts = (record: StepNetworkRecord) => ((record.console as { result?: { messages?: { text: string }[] } } | undefined)?.result?.messages ?? []).map((message) => message.text);

export async function pageRead(home: string, runId: string, record: StepNetworkRecord, phase: "before" | "after"): Promise<PageState> {
  const entry = record.page?.[phase];
  assert.ok(entry && "file" in entry, `${phase} page read: ${entry && "error" in entry ? entry.error : "missing"}`);
  return JSON.parse(gunzipSync(await readFile(path.join(home, "runs", runId, entry.file))).toString("utf8")) as PageState;
}

export const OWNER_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
