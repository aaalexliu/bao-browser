import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestContext } from "node:test";
import type { CurrentChrome } from "../../src/cdp-live/chrome-hold";
import * as currentChrome from "../../src/cdp-live/current-chrome";
import type { CdpSocket } from "../../src/cdp-live/socket";
import { until } from "./wait";

export type ProfileNames = Record<string, { name: string; user_name?: string }>;

export async function chromeProfiles(root: string, profiles: ProfileNames = { Default: { name: "Owner" } }): Promise<string> {
  for (const directory of Object.keys(profiles)) await mkdir(path.join(root, directory), { recursive: true });
  await writeFile(path.join(root, "Local State"), JSON.stringify({ profile: { info_cache: profiles } }));
  return root;
}

export function boundSessions(profileDir: string, keys: string[]): void {
  const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (file: string) => {
    exec(sql: string): void; prepare(sql: string): { run(...args: unknown[]): void }; close(): void;
  } };
  const db = new DatabaseSync(path.join(profileDir, "Device Bound Sessions"));
  db.exec("CREATE TABLE dbsc_session_tbl (key TEXT NOT NULL, proto BLOB NOT NULL, PRIMARY KEY(key))");
  const insert = db.prepare("INSERT INTO dbsc_session_tbl (key, proto) VALUES (?, ?)");
  for (const key of keys) insert.run(key, Buffer.from("session"));
  db.close();
}

export async function profileOfTab(cdp: CdpSocket, targetId: string): Promise<string> {
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  try {
    await cdp.send("Page.navigate", { url: "chrome://version" }, sessionId);
    return await until("chrome://version to name the profile", async () => (await cdp.send<{ result: { value?: string } }>("Runtime.evaluate",
      { expression: "document.getElementById('profile_path')?.textContent || ''", returnByValue: true }, sessionId)).result.value);
  } finally { await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => undefined); }
}

export function fakeTaskTab(t: TestContext): void {
  t.mock.method(currentChrome, "openTaskTab", async (chrome: Pick<CurrentChrome, "cdp">) => {
    const { targetId } = await chrome.cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true, newWindow: true }, undefined, 5000);
    return { targetId, background: true };
  });
}
