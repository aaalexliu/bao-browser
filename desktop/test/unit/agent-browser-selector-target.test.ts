import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentBrowserProxy } from "../../src/engines/agent-browser-proxy";
import * as profiles from "../../src/profiles/chrome-profile-copy";
import { readStepRecord } from "../../src/recording/step-har";
import { launchOwnedChromeEndpoint, pinTestBrowser } from "../../src/chrome/launch";
import { readDevToolsActivePort } from "../../src/cdp/endpoint";
import { testChromium } from "../../src/chrome/test-browser";
import { chromeProfiles } from "../support/chrome-profiles";
import { firstPage } from "../support/first-page";
import { LIST_TARGETS } from "../support/fake-agent-browser";
import { scaledMs } from "../runtime";
import { replyOf } from "../support/command-reply";

test("a click or fill on a CSS selector names the element the page matched, not the selector", { timeout: scaledMs(30000) }, async (t) => {
  pinTestBrowser();
  const home = await mkdtemp(path.join(tmpdir(), "bao-selector-target-"));
  let chrome: Awaited<ReturnType<typeof launchOwnedChromeEndpoint>> | undefined;
  let observer: Awaited<ReturnType<typeof testChromium.connectOverCDP>> | undefined;
  let proxy: AgentBrowserProxy | undefined;
  t.after(async () => {
    try { await proxy?.close(); }
    finally {
      try { await observer?.close(); }
      finally {
        try { await chrome?.close(); }
        finally { await rm(home, { recursive: true, force: true }); }
      }
    }
  });
  chrome = await launchOwnedChromeEndpoint({ userDataDir: path.join(home, "profile"), childHome: path.join(home, "user"), headless: true });
  const { portFile, closed, isClosed, close } = chrome;
  const endpoint = await readDevToolsActivePort(portFile);
  observer = await testChromium.connectOverCDP(`http://127.0.0.1:${endpoint.port}`);
  const page = await firstPage(observer.contexts()[0]!);
  await page.goto("about:blank");
  await page.setContent('<!doctype html><title>List</title><button id="add">Add note</button><textarea aria-label="Note"></textarea><div class="plain"></div>');
  await page.focus("textarea");
  t.mock.method(profiles, "openCopiedChromeForProxy", () => Promise.resolve({
    target: { kind: "bao" as const, portFile }, closed, bytes: 0, copyMs: 0, isClosed, keepOpen: async () => {}, close,
  }));
  const executable = path.join(home, "native");
  await writeFile(executable, `#!${process.execPath}
${LIST_TARGETS}
const args=process.argv.slice(2), command=args[args.indexOf('--idle-timeout')+2];
const endpoint=new URL(args[args.indexOf('--cdp')+1]);
(async()=>{
 if(command==='tab') {
  const tabs=(await listTargets(endpoint.href)).filter(t=>t.type==='page');
  console.log(JSON.stringify({data:{tabs:tabs.map((t,i)=>({targetId:t.id,url:t.url,title:t.title,active:i===0}))}}));
 } else if(command==='get') console.log(JSON.stringify({data:{x:10,y:10,width:40,height:20}}));
 else console.log('\\u2713 Done');
})().catch(e=>{console.error(e);process.exitCode=1;});
`, { mode: 0o700 });
  proxy = new AgentBrowserProxy({ home, sourceRoot: await chromeProfiles(path.join(home, "source")), executable });
  await replyOf(proxy.execute("open", ["about:blank"], { browser: "copy", visual: true }));
  const runId = proxy.activeRunId!;
  const sentence = async (command: string, args: string[]) => {
    return (await replyOf(proxy.execute(command, args, { visual: true, runId }))).evidence!.step;
  };

  const filled = await sentence("fill", [":focus", "Lungi is part of a vanguard"]);
  assert.equal(filled.summary?.text, 'Typed "Lungi is part of a vanguard" into "Note" (text field).');
  assert.deepEqual((await readStepRecord(home, runId, filled.id)).target, { ref: ":focus", role: "textbox", name: "Note", box: filled.target?.rect });
  assert.equal((await sentence("click", ["#add"])).summary?.text, 'Clicked "Add note" (button).');
  assert.equal((await sentence("click", [".plain"])).summary?.text, 'Clicked ".plain".', "an unnamed element keeps the selector");
  assert.equal((await sentence("click", ["#missing"])).summary?.text, 'Clicked "#missing".', "a selector that matches nothing keeps the selector");
});
