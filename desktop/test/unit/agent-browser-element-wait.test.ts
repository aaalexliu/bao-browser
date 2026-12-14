import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { baoAgentProfileDir } from "../../src/profiles/bao-profile";
import { closeRetainedChrome } from "../../src/launch";
import { McpClient } from "../support/mcp-client";
import { laneChildEnv, scaledMs } from "../runtime";

const binary = process.env.AGENT_BROWSER_PROXY_BINARY;

// The ThrivePass-shaped claim form from ALE-1070: its Next button appears 1.5 s after load. The page notes the click in its title.
const CLAIM_FORM = path.join(process.cwd(), "desktop/test/fixtures/claim-form.html");
const NOTE_CLICK = `<script>document.addEventListener('click', (e) => { if (e.target.textContent === 'Next') document.title = 'Clicked Next'; });</script>`;
// A file input that appears 1.5 s after load, as the claim dialog's upload step did.
const LATE_UPLOAD = `<!doctype html><title>Upload</title><div id="late"></div><script>
setTimeout(() => {
  document.getElementById('late').innerHTML = '<input type="file" id="receipt">';
  document.getElementById('receipt').onchange = (e) => { document.title = 'Got ' + e.target.files[0].name; };
}, 1500);
</script>`;

test("find and upload sent before their element appears wait for it, and say how long they waited when it never does", { skip: !binary, timeout: scaledMs(120_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-element-wait-"));
  const source = path.join(root, "source");
  const home = path.join(root, "library");
  const receipt = path.join(root, "receipt.pdf");
  await mkdir(path.join(source, "Default"), { recursive: true });
  await writeFile(path.join(source, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Synthetic" } } } }));
  await writeFile(path.join(source, "Default", "Preferences"), "{}");
  await writeFile(receipt, "%PDF-1.4\n");
  const claimForm = (await readFile(CLAIM_FORM, "utf8")).replace("</body>", `${NOTE_CLICK}</body>`);
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(request.url === "/upload" ? LATE_UPLOAD : claimForm);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const env = { ...laneChildEnv("hermetic", process.env), HOME: root, BAO_HOME: home, BAO_AGENT_BROWSER: binary, BAO_AGENT_BROWSER_PROFILE_ROOT: source };
  const client = McpClient.start(env);
  let run: string | undefined;
  const command = async (name: string, args: string[] = []) => {
    const result = await client.call("agent_browser", { command: name, args, ...(name === "open" && !run ? { browser: "bao", task: "File a claim" } : {}), ...(run ? { run_id: run } : {}) });
    const named = result.structuredContent?.run_id;
    run = (typeof named === "string" ? named : /^Run (\S+)/m.exec(result.text)?.[1]) ?? run;
    return result;
  };
  const passes = async (name: string, args: string[]) => {
    const result = await command(name, args);
    assert.equal(result.isError, false, result.text);
    return result.text;
  };
  try {
    await client.handshake();
    await passes("open", [site]);
    await passes("find", ["role", "button", "click", "--name", "Next"]);
    assert.match(await passes("eval", ["document.title"]), /Clicked Next/);

    const missing = await command("find", ["role", "button", "click", "--name", "Submit claim"]);
    assert.equal(missing.isError, true, missing.text);
    assert.match(missing.text, /Bao waited 10 s for it/);

    await passes("open", [`${site}upload`]);
    await passes("upload", ["#receipt", receipt]);
    assert.match(await passes("eval", ["document.title"]), /Got receipt\.pdf/);

    const noInput = await command("upload", ["#statement", receipt]);
    assert.equal(noInput.isError, true, noInput.text);
    assert.match(noInput.text, /Bao waited 10 s for it/);
    await command("close");
  } finally {
    await client.close();
    await closeRetainedChrome(baoAgentProfileDir(home));
    server.close();
    await rm(root, { recursive: true, force: true });
    t.diagnostic(`bao mcp stderr: ${client.stderr.join("").slice(-2000)}`);
  }
});
