import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { baoAgentProfileDir } from "../../src/engines/bao-profile";
import { closeRetainedChrome } from "../../src/launch";
import { McpClient } from "../../src/eval/mcp-client";
import { laneChildEnv, scaledMs } from "../runtime";

const binary = process.env.AGENT_BROWSER_PROXY_BINARY;

// The body fills the window and cannot scroll. The list shows 300 px of its 4,000. A preview panel lies exactly under it,
// with the same box, and follows the list at twice its distance, so only the element the scroll names may count.
const rows = Array.from({ length: 100 }, (_, index) => `<li>Place ${index + 1}</li>`).join("");
const PAGE = `<!doctype html><title>Best restaurants</title>
<style>html, body { margin: 0; height: 100%; overflow: hidden; } #panels { position: relative; height: 300px; }
ul { position: absolute; inset: 0; overflow: auto; margin: 0; } li { height: 40px; }</style>
<h1>Best restaurants</h1>
<div id="panels"><ul id="preview" aria-label="Preview">${rows}${rows}</ul><ul id="places" aria-label="Places">${rows}</ul></div>
<script>places.onscroll = () => { preview.scrollTop = places.scrollTop * 2; };</script>`;

test("a scroll result says how far the page or the named element moved, and says when nothing moved", { skip: !binary, timeout: scaledMs(90_000) }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bao-scroll-"));
  const source = path.join(root, "source");
  const home = path.join(root, "library");
  await mkdir(path.join(source, "Default"), { recursive: true });
  await writeFile(path.join(source, "Local State"), JSON.stringify({ profile: { info_cache: { Default: { name: "Synthetic" } } } }));
  await writeFile(path.join(source, "Default", "Preferences"), "{}");
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const env = { ...laneChildEnv("hermetic", process.env), HOME: root, BAO_HOME: home, BAO_AGENT_BROWSER: binary, BAO_AGENT_BROWSER_PROFILE_ROOT: source };
  const client = McpClient.start(env);
  let run: string | undefined;
  const command = async (name: string, args: string[] = []) => {
    const result = await client.call("agent_browser", { command: name, args, ...(name === "open" ? { browser: "bao", task: "Check every place" } : {}), ...(run ? { run_id: run } : {}) });
    const named = result.structuredContent?.run_id;
    run = (typeof named === "string" ? named : /^Run (\S+)/m.exec(result.text)?.[1]) ?? run;
    assert.equal(result.isError, false, result.text);
    return result;
  };
  // The sentence leads; agent-browser's own output follows as it printed it; Bao's measured line comes after that.
  const scroll = async (args: string[]) => {
    const text = (await command("scroll", args)).text;
    const native = text.indexOf("\n\u2713 Done\n\n");
    assert.ok(native > 0, text);
    return [text.split("\n")[0], text.slice(native + "\n\u2713 Done\n\n".length).split("\n")[0]];
  };
  try {
    await client.handshake();
    await command("open", [site]);
    assert.deepEqual(await scroll(["down", "500"]), ["Nothing moved: scrolling down left the page where it was.", "Bao measured the scroll: nothing moved."]);
    assert.deepEqual(await scroll(["down", "500", "--selector", "#places"]), ["Scrolled down 500 px on \"Best restaurants\".", "Bao measured the scroll: 500 px down."],
      "the preview under the list moved 1,000 px, and only the list counts");
    // 4,000 px of places, 300 shown, 500 already scrolled: 3,200 px are left of the 5,000 asked.
    assert.deepEqual(await scroll(["down", "5000", "--selector", "#places"]), ["Scrolled down 3,200 px of the 5,000 asked on \"Best restaurants\"; it can go no further.",
      "Bao measured the scroll: 3,200 px down of the 5,000 asked; it can go no further."]);
    assert.deepEqual(await scroll(["down", "500", "--selector", "#places"]), ["Nothing moved: scrolling down left \"#places\" where it was.", "Bao measured the scroll: nothing moved."]);
    // A ref names the element from the latest snapshot. The heading cannot scroll.
    assert.match((await command("snapshot")).text, /heading "Best restaurants" \[level=1, ref=e1\]/);
    assert.deepEqual(await scroll(["down", "500", "--selector", "@e1"]), ["Nothing moved: scrolling down left \"Best restaurants\" (heading) where it was.", "Bao measured the scroll: nothing moved."]);
    await command("close");
  } finally {
    await client.close();
    await closeRetainedChrome(baoAgentProfileDir(home));
    server.close();
    await rm(root, { recursive: true, force: true });
    t.diagnostic(`bao mcp stderr: ${client.stderr.join("").slice(-2000)}`);
  }
});
