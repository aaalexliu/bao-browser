import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { cleanup } from "../support/cleanup";

test("a home made before its browser is deleted after that browser has gone, and stays deleted", async (t) => {
  let home = "";
  let running: boolean | undefined;
  await t.test("a test that makes a home, then starts a browser there", async (inner) => {
    home = await mkdtemp(path.join(tmpdir(), "bao-cleanup-"));
    const browser = spawn(process.execPath, ["-e", `
      const fs = require("node:fs");
      setInterval(() => { fs.mkdirSync("nssdb", { recursive: true }); fs.writeFileSync("nssdb/" + process.hrtime.bigint(), ""); }, 1);
      console.log("writing");
    `], { cwd: home, stdio: ["ignore", "pipe", "inherit"] });
    cleanup(inner).defer(async () => {
      running = browser.exitCode === null && browser.signalCode === null;
      await rm(home, { recursive: true, force: true });
    });
    cleanup(inner).defer(async () => {
      const gone = once(browser, "close");
      browser.kill("SIGKILL");
      await gone;
    });
    await once(browser.stdout, "data");
  });
  assert.equal(running, false);
  assert.equal(existsSync(home), false);
});
