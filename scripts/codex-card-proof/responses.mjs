// A stand-in OpenAI Responses API for Codex (the Codex app and the Codex CLI) with a custom model provider.
// It plays a scripted Bao task instead of a model, as ../claude-card-proof/gateway.mjs does for Claude Desktop,
// so the proof needs no Codex sign-in, no API key and no model.
//
// Usage: node responses.mjs <port> <plan.json> <state dir>
// plan.json: one entry per chat turn, the same format gateway.mjs reads: { "tool": "start_task" | "agent_browser" | ..., "input": { ... } },
// or { "turn": [call, call, ...] }.
//
// The person's message "... card k" asks for plan entry k; any other message gets a short text, which lets the caller
// open the chat, and so start Bao, before the first card. Codex lists Bao's tools as functions, alone or inside a
// namespace such as mcp__bao. With code mode on, as in the Codex app, it lists only a custom `exec` tool, so the stand-in
// calls Bao from a script, as a model would. After Codex sends back the result of turn k's last call, the stand-in
// writes <state dir>/held-k and waits for <state dir>/release-k before it ends the turn, so the caller can screenshot
// what that turn drew while it is the last thing in the chat. It logs each reply to <state dir>/responses.log and each
// request body to <state dir>/requests.jsonl. Every call after the first names the run the last result named.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const [port, planFile, stateDir] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planFile, "utf8"));

const log = (line) => appendFileSync(path.join(stateDir, "responses.log"), `${new Date().toISOString()} ${line}\n`);
const CALL_TYPES = new Set(["function_call", "custom_tool_call"]);
const OUTPUT_TYPES = new Set(["function_call_output", "custom_tool_call_output"]);
const outputText = (item) => typeof item.output === "string" ? item.output
  : Array.isArray(item.output) ? item.output.map((part) => part.text ?? "").join("\n") : JSON.stringify(item.output ?? "");

// Every tool the request offers. The Codex app sends its tools in an `additional_tools` input item, not in `tools`.
const offered = (body) => [...(body.tools ?? []), ...(body.input ?? []).filter((item) => item.type === "additional_tools").flatMap((item) => item.tools ?? [])]
  .flatMap((tool) => tool.type === "namespace" && !/bao/.test(tool.name) ? tool.tools ?? [] : [tool]);

// Where Bao's tool sits in the request: a function, maybe inside a namespace, or only the code-mode exec tool, whose
// script reaches Bao's tools as tools.mcp__bao__<name>.
function baoTool(tools, name) {
  for (const tool of tools) {
    if (tool.type === "namespace" && Array.isArray(tool.tools)) {
      const inner = tool.tools.find((candidate) => candidate.name === name || String(candidate.name).endsWith(`__${name}`));
      if (inner && /bao/.test(tool.name)) return { kind: "function", name: inner.name, namespace: tool.name };
    }
    if (tool.type === "function" && /bao/.test(tool.name) && String(tool.name).endsWith(name)) return { kind: "function", name: tool.name };
  }
  if (tools.some((tool) => tool.type === "custom" && tool.name === "exec")) return { kind: "exec" };
  return undefined;
}

function reply(body) {
  const input = Array.isArray(body.input) ? body.input : [];
  const tools = offered(body);
  // Side requests, such as the chat title, ask for JSON or offer no tools.
  if (body.text?.format?.type === "json_schema") return { step: -1, text: JSON.stringify({ title: "Bao card proof", description: "A scripted Bao task" }) };
  // Codex adds its own messages, such as the environment, so the person's prompt is the last user message that names a card.
  const asked = input.findLastIndex((item) => item.type === "message" && item.role === "user");
  const prompt = (input[asked]?.content ?? []).map((part) => part.text ?? "").join(" ");
  const turn = Number(/\bcard (\d+)/.exec(prompt)?.[1]);
  const entry = plan[turn - 1];
  if (!entry || !baoTool(tools, "agent_browser")) return { step: -1, text: "Bao card proof" };
  const turnCalls = entry.turn ?? [entry];
  const made = input.slice(asked).filter((item) => CALL_TYPES.has(item.type)).length;
  if (made >= turnCalls.length) return { step: turn, held: true, text: `Card ${turn} is drawn.` };
  const results = input.filter((item) => OUTPUT_TYPES.has(item.type)).map(outputText);
  const runId = results.map((text) => /"run_id\\?":\\?"(run-[^"\\]+)/.exec(text)?.[1] ?? /\bRun (run-[\w-]+)/.exec(text)?.[1]).filter(Boolean).at(-1);
  const next = turnCalls[made];
  const args = { ...next.input };
  if (runId && next.tool !== "start_task") args.run_id ??= runId;
  return { step: turn, tool: next.tool, args, target: baoTool(tools, next.tool) };
}

const usage = { input_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens: 0, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 0 };

function events(next, n) {
  const created = ["response.created", { response: { id: `resp_${n}`, object: "response", status: "in_progress", output: [] } }];
  const completed = (item) => ["response.completed", { response: { id: `resp_${n}`, object: "response", status: "completed", output: [item], usage } }];
  if (!next.tool) {
    const id = `msg_${n}`;
    const item = { type: "message", id, role: "assistant", status: "completed", content: [{ type: "output_text", text: next.text, annotations: [] }] };
    return [created,
      ["response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } }],
      ["response.content_part.added", { item_id: id, output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }],
      ["response.output_text.delta", { item_id: id, output_index: 0, content_index: 0, delta: next.text }],
      ["response.output_text.done", { item_id: id, output_index: 0, content_index: 0, text: next.text }],
      ["response.output_item.done", { output_index: 0, item }], completed(item)];
  }
  if (next.target.kind === "exec") {
    const id = `ct_${n}`;
    // Codex defers MCP tools in code mode: they are on `tools` and in ALL_TOOLS but not in exec's description. The pragma
    // keeps exec from handing back a running cell after its default 30 seconds, as a first Chrome start can take that long.
    const script = [
      `// @exec: {"yield_time_ms": 180000}`,
      `const name = ALL_TOOLS.map((tool) => tool.name).find((name) => /bao/.test(name) && name.endsWith(${JSON.stringify(next.tool)}));`,
      `if (!name) { text("No Bao ${next.tool} among " + JSON.stringify(ALL_TOOLS.map((tool) => tool.name))); exit(); }`,
      `text(JSON.stringify(await tools[name](${JSON.stringify(next.args)})));`,
    ].join("\n");
    const item = { type: "custom_tool_call", id, call_id: `call_${n}`, name: "exec", input: script, status: "completed" };
    return [created,
      ["response.output_item.added", { output_index: 0, item: { ...item, input: "", status: "in_progress" } }],
      ["response.custom_tool_call_input.delta", { item_id: id, output_index: 0, delta: script }],
      ["response.custom_tool_call_input.done", { item_id: id, output_index: 0, input: script }],
      ["response.output_item.done", { output_index: 0, item }], completed(item)];
  }
  const id = `fc_${n}`;
  const args = JSON.stringify(next.args);
  const item = { type: "function_call", id, call_id: `call_${n}`, name: next.target.name, arguments: args, status: "completed",
    ...(next.target.namespace ? { namespace: next.target.namespace } : {}) };
  return [created,
    ["response.output_item.added", { output_index: 0, item: { ...item, arguments: "", status: "in_progress" } }],
    ["response.function_call_arguments.delta", { item_id: id, output_index: 0, delta: args }],
    ["response.function_call_arguments.done", { item_id: id, output_index: 0, arguments: args }],
    ["response.output_item.done", { output_index: 0, item }], completed(item)];
}

let counter = 0;
async function respond(res, body) {
  const n = ++counter;
  const next = reply(body);
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  if (next.held) {
    writeFileSync(path.join(stateDir, `held-${next.step}`), "");
    log(`held ${next.step}`);
    while (!existsSync(path.join(stateDir, `release-${next.step}`))) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  log(next.tool ? `call ${next.step} ${next.tool} ${next.target.kind} ${JSON.stringify(next.args)}` : `text ${JSON.stringify(next.text)}`);
  for (const [type, data] of events(next, n)) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.end();
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    const { pathname } = new URL(req.url, "http://responses");
    if (raw) appendFileSync(path.join(stateDir, "requests.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), method: req.method, pathname, body: safeJson(raw) })}\n`);
    if (req.method === "GET" && pathname.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [] }));
    } else if (req.method === "POST" && pathname.endsWith("/responses")) {
      respond(res, safeJson(raw)).catch((error) => { log(`error ${error.stack}`); res.end(); });
    } else {
      log(`unknown ${req.method} ${pathname}`);
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `no route for ${req.method} ${pathname}` } }));
    }
  });
}).listen(Number(port), "127.0.0.1", () => log(`listening on ${port}`));

function safeJson(text) { try { return JSON.parse(text); } catch { return {}; } }
