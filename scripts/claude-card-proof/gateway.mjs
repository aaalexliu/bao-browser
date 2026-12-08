// A stand-in Anthropic Messages API for Claude Desktop in third-party (gateway) mode.
// It plays a scripted Bao task instead of a model: each reply is the next tool call in the plan,
// so the proof needs no Claude account, no API key and no model.
//
// Usage: node gateway.mjs <port> <plan.json> <state dir>
// plan.json: one entry per chat turn. An entry is one tool call, { "tool": "agent_browser" | "finish_task" | ..., "input": { ... } },
// or { "turn": [call, call, ...] }, several calls Claude makes one after another in the same turn.
//
// After Claude sends back the result of turn k's last call, the gateway writes <state dir>/held-k and waits for
// <state dir>/release-k before it answers, so the caller can screenshot what that turn drew while it is the
// last thing in the chat. It logs each reply to <state dir>/gateway.log: `call k <tool> <input>` for each tool
// call of turn k, and `text "..."` for the rest. Before the reply to a person's message it logs `person ["..."]`, that
// message's text blocks, and appends to <state dir>/tools.jsonl what the model reads from Bao: Claude's copy of Bao's
// tools and of Bao's MCP instructions, each as Claude sent it, cut or whole. Every call after the first names the run
// the last result named. A new chat picks up the plan where the chats before it stopped.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const [port, planFile, stateDir] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planFile, "utf8"));
// Every tool call in order, with the turn it belongs to and whether it ends that turn.
const calls = plan.flatMap((entry, index) => (entry.turn ?? [entry]).map((call, at, all) => ({ ...call, turn: index + 1, last: at === all.length - 1 })));
const MODEL = "claude-sonnet-4-5";

const log = (line) => appendFileSync(path.join(stateDir, "gateway.log"), `${new Date().toISOString()} ${line}\n`);
const blocks = (message) => typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content ?? [];
const textOf = (block) => typeof block.content === "string" ? block.content : (block.content ?? []).map((part) => part.text ?? "").join("\n");
// Where each chat, known by its first message, starts in calls, and how many calls all chats have made.
const starts = new Map();
let played = 0;

// The next scripted reply. The plan runs one tool call per turn: a message from the person gets the next call,
// and a tool result gets a short text that ends the turn, so each card draws under its own message.
// Requests without Bao's tools are Claude's side requests, such as a chat title, and get a short text.
function reply(body) {
  const tools = (body.tools ?? []).map((tool) => tool.name);
  const toolName = (name) => tools.find((tool) => tool === name || tool.endsWith(`__${name}`));
  if (!toolName("agent_browser")) return { step: -1, text: "Bao card proof" };
  const messages = body.messages ?? [];
  const chat = JSON.stringify(blocks(messages[0] ?? { content: [] }).filter((b) => b.type === "text").map((b) => b.text));
  if (!starts.has(chat)) starts.set(chat, played);
  const made = starts.get(chat) + messages.filter((m) => m.role === "assistant").flatMap(blocks).filter((b) => b.type === "tool_use").length;
  const last = blocks(messages.at(-1) ?? { content: [] });
  const done = calls[made - 1];
  if (last.some((b) => b.type === "tool_result") && (!done || done.last)) return { step: done?.turn ?? made, held: true, text: `Card ${done?.turn ?? made} is drawn.` };
  const results = messages.flatMap(blocks).filter((b) => b.type === "tool_result").map(textOf);
  const runId = results.map((text) => /"run_id":"([^"]+)"/.exec(text)?.[1]).filter(Boolean).at(-1);
  const next = calls[made];
  if (!next?.tool) return { step: made, text: next?.text ?? "The plan is done." };
  const input = { ...next.input };
  if (runId && next.tool !== "start_task") input.run_id ??= runId;
  played = Math.max(played, made + 1);
  return { step: next.turn - 1, tool: toolName(next.tool), input };
}

function events(body, next) {
  const id = `msg_${Date.now()}`;
  const usage = { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const block = next.tool ? { type: "tool_use", id: `toolu_${Date.now()}`, name: next.tool, input: next.input } : { type: "text", text: next.text };
  const stop = next.tool ? "tool_use" : "end_turn";
  const message = { id, type: "message", role: "assistant", model: body.model ?? MODEL, content: [block], stop_reason: stop, stop_sequence: null, usage };
  const start = next.tool ? { ...block, input: {} } : { type: "text", text: "" };
  const delta = next.tool ? { type: "input_json_delta", partial_json: JSON.stringify(next.input) } : { type: "text_delta", text: next.text };
  return { message, stream: [
    ["message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: start }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } }],
    ["message_stop", { type: "message_stop" }],
  ] };
}

async function respond(res, body) {
  // What the person sent, so a proof can check Claude got the message it typed.
  const said = blocks(body.messages?.at(-1) ?? {}).filter((block) => block.type === "text").map((block) => block.text);
  if (body.tools?.length && said.length) {
    log(`person ${JSON.stringify(said)}`);
    const tools = body.tools.filter((tool) => tool.name.startsWith("mcp__bao__"));
    const instructions = said.find((text) => text.includes("# MCP Server Instructions"))?.split("\n## bao\n")[1]?.split("\n## ")[0].replace(/\s*<\/system-reminder>\s*$/, "");
    appendFileSync(path.join(stateDir, "tools.jsonl"), `${JSON.stringify({ tools, instructions })}\n`);
  }
  const next = reply(body);
  const send = (name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  if (body.stream) res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  if (next.held) {
    writeFileSync(path.join(stateDir, `held-${next.step}`), "");
    log(`held ${next.step}`);
    while (!existsSync(path.join(stateDir, `release-${next.step}`))) {
      if (body.stream) send("ping", { type: "ping" });
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  log(next.tool ? `call ${next.step + 1} ${next.tool} ${JSON.stringify(next.input)}` : `text ${JSON.stringify(next.text)}`);
  const { message, stream } = events(body, next);
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(message));
    return;
  }
  for (const [name, data] of stream) send(name, data);
  res.end();
}

function json(res, status, data) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    const { pathname } = new URL(req.url, "http://gateway");
    if (req.method === "GET" && pathname === "/v1/models") {
      json(res, 200, { data: [{ type: "model", id: MODEL, display_name: "Scripted Bao proof", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: MODEL, last_id: MODEL });
    } else if (req.method === "POST" && pathname === "/v1/messages/count_tokens") {
      json(res, 200, { input_tokens: 100 });
    } else if (req.method === "POST" && pathname === "/v1/messages") {
      respond(res, JSON.parse(raw)).catch((error) => { log(`error ${error.stack}`); res.end(); });
    } else {
      json(res, 404, { type: "error", error: { type: "not_found_error", message: `${req.method} ${pathname}` } });
    }
  });
}).listen(Number(port), "127.0.0.1", () => log(`listening on ${port}`));
