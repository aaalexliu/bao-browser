import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { BROWSER_CHOICES, BROWSER_OPTIONS, DEFAULT_BROWSER, browserChoice } from "../../src/browser-choice";
import { TOOLS } from "../../src/mcp/server";
import * as profiles from "../../src/profiles/chrome-profile-copy";

test("agent_browser offers the named browser choices and its schema sets no default", () => {
  assert.equal(browserChoice(undefined), "current");
  assert.equal(DEFAULT_BROWSER, "current");
  for (const choice of BROWSER_CHOICES) assert.equal(browserChoice(choice), choice);
  assert.throws(() => browserChoice("other"), /browser=current \(default\).*browser=bao.*browser=copy/);
  {
    const tool = TOOLS.find((entry) => entry.name === "agent_browser")!;
    const schema = tool.inputSchema as { properties: { browser: { enum: readonly string[]; default?: string; description: string } } };
    assert.deepEqual(schema.properties.browser.enum, BROWSER_CHOICES);
    // A host fills a schema default into every call, and agent_browser takes browser only on open, so it has none.
    assert.equal(schema.properties.browser.default, undefined);
    for (const value of Object.values(BROWSER_OPTIONS)) {
      assert.ok(tool.description.includes(value.description));
      assert.ok(schema.properties.browser.description.includes(value.description));
    }
  }
});

test("agent copies keep the selected profile's saved tabs", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-choice-copy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const directory of ["Default", "Profile 1"]) {
    const sourceRoot = path.join(root, directory);
    const profile = path.join(sourceRoot, directory);
    const home = path.join(root, `home-${directory}`);
    await mkdir(path.join(profile, "Sessions"), { recursive: true });
    await mkdir(path.join(profile, "Local Storage"), { recursive: true });
    await mkdir(path.join(profile, "Session Storage"), { recursive: true });
    await writeFile(path.join(sourceRoot, "Local State"), JSON.stringify({ profile: { info_cache: { [directory]: { name: "Fixture" } } } }));
    await writeFile(path.join(profile, "Preferences"), JSON.stringify({ session: { restore_on_startup: 5 } }));
    const saved = ["Sessions/Session_1", "Current Session", "Current Tabs", "Last Session", "Last Tabs"];
    const kept = ["Cookies", "Local Storage/account", "Session Storage/token"];
    for (const file of [...saved, ...kept]) await writeFile(path.join(profile, file), file);
    const agent = await profiles.copyChromeProfile({ sourceRoot, directory, home });
    try {
      for (const file of [...saved, ...kept]) assert.equal(await readFile(path.join(agent.userDataDir, directory, file), "utf8"), file);
      for (const file of saved) assert.equal(await readFile(path.join(profile, file), "utf8"), file, "the owner's source stays unchanged");
    } finally { await agent.close(); }
  }
});
