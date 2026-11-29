// A stand-in Anthropic Messages API for Claude Desktop in third-party (gateway) mode.
// It plays a scripted Bao task instead of a model: each reply is the next tool call in the plan,
// so the proof needs no Claude account, no API key and no model.
//
// Usage: node gateway.mjs <port> <plan.json> <state dir>
// plan.json: [{ "tool": "agent_browser" | "finish_task" | ..., "input": { ... } }, ...], one tool call per card.
//
// After Claude sends back the result of tool call k, the gateway writes <state dir>/held-k and waits for
// <state dir>/release-k before it answers, so the caller can screenshot the card that result drew while it
// is the last thing in the chat. It logs each reply to <state dir>/gateway.log: `call k <tool> <input>` for
// the tool call that draws card k, and `text "..."` for the rest.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const [port, planFile, stateDir] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planFile, "utf8"));
const MODEL = "claude-sonnet-4-5";

const log = (line) => appendFileSync(path.join(stateDir, "gateway.log"), `${new Date().toISOString()} ${line}\n`);
const blocks = (message) => typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content ?? [];
const textOf = (block) => typeof block.content === "string" ? block.content : (block.content ?? []).map((part) => part.text ?? "").join("\n");

// The next scripted reply. The plan runs one tool call per turn: a message from the person gets the next call,
// and a tool result gets a short text that ends the turn, so each card draws under its own message.
// Requests without Bao's tools are Claude's side requests, such as a chat title, and get a short text.
function reply(body) {
  const tools = (body.tools ?? []).map((tool) => tool.name);
  const toolName = (name) => tools.find((tool) => tool === name || tool.endsWith(`__${name}`));
  if (!toolName("agent_browser")) return { step: -1, text: "Bao card proof" };
  const messages = body.messages ?? [];
  const step = messages.filter((m) => m.role === "assistant").flatMap(blocks).filter((b) => b.type === "tool_use").length;
  const last = blocks(messages.at(-1) ?? { content: [] });
  if (last.some((b) => b.type === "tool_result")) return { step, held: true, text: `Card ${step} is drawn.` };
  const results = messages.flatMap(blocks).filter((b) => b.type === "tool_result").map(textOf);
  const runId = results.map((text) => /"run_id":"([^"]+)"/.exec(text)?.[1]).filter(Boolean).at(-1);
  const next = plan[step];
  if (!next?.tool) return { step, text: next?.text ?? "The plan is done." };
  const input = { ...next.input };
  if (runId && input.command !== "open") input.run_id ??= runId;
  return { step, tool: toolName(next.tool), input };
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
