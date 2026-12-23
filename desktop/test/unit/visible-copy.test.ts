// Product pages never show this machine's listen address.

import assert from "node:assert/strict";
import test from "node:test";
import { emptyLogin, loginsScreen } from "../../src/app/browser/logins-view";
import { networkPane, runViewer } from "../../src/app/browser/views";
import { controlKey, expandControlKey, loopbackPlace, visibleCopy } from "../../src/v1/visible-copy";

const LISTEN = "http://127.0.0.1:4787/fixture";

function assertNoListen(html: string, where: string): void {
  assert.equal(html.includes("127.0.0.1"), false, where);
  assert.equal(html.includes("localhost"), false, where);
  assert.equal(html.includes("[::1]"), false, where);
}

test("loopback copy reads as Fixture, a path, or the fixture, and an open step says where it went", () => {
  assert.equal(visibleCopy(`Open ${LISTEN}`), "Open the fixture");
  assert.equal(visibleCopy("Open http://127.0.0.1:4787/"), "Open the fixture");
  assert.equal(visibleCopy("Open http://127.0.0.1:4787/fixture/room"), "Open the fixture");
  assert.equal(visibleCopy("Open 127.0.0.1:61984/fixture"), "Open the fixture");
  assert.equal(visibleCopy("Open localhost:61984/fixture/room"), "Open the fixture");
  assert.equal(visibleCopy("Open [::1]:9/fixture"), "Open the fixture");
  assert.equal(visibleCopy("Open 127.0.0.1:9/secure"), "Open /secure");
  assert.equal(visibleCopy("Open http://127.0.0.1:9/secure"), "Open /secure");
  assert.equal(visibleCopy("Open http://localhost:4787/account"), "Open /account");
  assert.equal(visibleCopy("Sign in to 127.0.0.1 in the Bao window"), "Sign in to the fixture in the Bao window");
  assert.equal(visibleCopy("Opened http://127.0.0.1:4787/fixture then clicked"), "Opened Fixture then clicked");
  assert.equal(visibleCopy("Saved Open 127.0.0.1:61984/fixture"), "Saved Open the fixture");
  assert.equal(visibleCopy("Saved Open 127.0.0.1:9/secure"), "Saved Open /secure");
  assert.equal(visibleCopy("Open https://example.com/fixture"), "Open https://example.com/fixture");
  assert.equal(
    visibleCopy(JSON.stringify({ caption: { text: "Open 127.0.0.1:61984/fixture" } }, null, 2)),
    JSON.stringify({ caption: { text: "Open the fixture" } }, null, 2),
  );
  assert.equal(visibleCopy("'Open 127.0.0.1:4787/'"), "'Open the fixture'");
  assert.equal(loopbackPlace("http://[::1]:4787/fixture"), "Fixture");
  assert.equal(controlKey("http://127.0.0.1:4787"), "fixture4:4787");
  assert.equal(expandControlKey("fixture4:4787"), "http://127.0.0.1:4787");
  assert.equal(expandControlKey("fixture4:80"), "http://127.0.0.1");
  assert.equal(expandControlKey("fixturel:9"), "http://localhost:9");
  assert.equal(expandControlKey("https://example.com"), "https://example.com");
  assert.equal(controlKey("https://example.com").includes("127.0.0.1"), false);
});

test("rendered product pages never contain the listen address", () => {
  const login = emptyLogin();
  login.saved = [{
    origin: "http://127.0.0.1:4787",
    probeUrl: LISTEN,
    signedInSelector: "",
    signedInText: "",
    botCookies: "skip",
    origins: [],
  }];
  const pages: [string, string][] = [
    ["run", runViewer({
      id: "run-1",
      workflowId: "wf",
      status: "paused",
      steps: [{ id: "open", status: "paused", label: `Open ${LISTEN}` }, { id: "bare", status: "passed", label: "Open 127.0.0.1:61984/fixture" }],
      envelope: {
        status: "needs_signin",
        ask: "Sign in to 127.0.0.1 in the Bao window",
        reason: "Sign in to localhost in the Bao window",
      },
    }, { name: "Fixture", steps: [{ id: "open", label: `Open ${LISTEN}` }] })],
    ["network", networkPane([{ stepId: "open", method: "GET", url: LISTEN, status: 200 }], "open")],
    ["logins", loginsScreen(login)],
  ];
  for (const [where, html] of pages) assertNoListen(html, where);
  assert.equal(pages[0]![1].includes("the fixture/fixture"), false);
  assert.match(pages[0]![1], /step-label">Open the fixture</);
  assert.match(pages[1]![1], /Fixture</);
  assert.match(pages[2]![1], /<strong>Fixture<\/strong>/);
  assert.match(pages[2]![1], /data-recheck="fixture4:4787"/);
  assert.equal(visibleCopy(`Open ${LISTEN} — keep the note`), `Open the fixture — keep the note`);
});
