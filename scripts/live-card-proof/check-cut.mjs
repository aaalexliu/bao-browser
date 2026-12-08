// Checks that the model in Claude Desktop read Bao's guidance whole: compares what Claude sent the model
// (tools.jsonl, written by scripts/claude-card-proof/gateway.mjs) with what Bao sent Claude (mcp-out.jsonl).
// Prints one line per text and exits 1 when any text was cut or changed.
//
// Usage: node scripts/live-card-proof/check-cut.mjs <live-card-proof out dir>
import { readFileSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const lines = (file) => readFileSync(path.join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const sent = lines("mcp-out.jsonl").map((message) => message.result).filter(Boolean);
const bao = {
  instructions: sent.find((result) => result.instructions)?.instructions,
  tools: new Map(sent.flatMap((result) => result.tools ?? []).map((tool) => [tool.name, tool])),
};
// Claude sends the instructions with the first message of a chat, and the tools with every request.
const seenAll = lines("tools.jsonl");
const seen = seenAll.at(-1);
const rows = [["instructions", bao.instructions, seenAll.find((line) => line.instructions)?.instructions]];
// Claude rewrites a schema's types and key order, so compare only the field descriptions, which carry the text.
const descriptions = (value) => Array.isArray(value) ? value.flatMap(descriptions) : value && typeof value === "object"
  ? Object.entries(value).flatMap(([key, inner]) => key === "description" && typeof inner === "string" ? [inner] : descriptions(inner)) : [];
for (const tool of seen.tools) {
  const name = tool.name.replace(/^mcp__bao__/, "");
  const own = bao.tools.get(name);
  rows.push([`${name} description`, own?.description, tool.description]);
  rows.push([`${name} field descriptions`, own && descriptions(own.inputSchema).sort().join("\n"), descriptions(tool.input_schema).sort().join("\n")]);
}
let bad = 0;
for (const [what, from, to] of rows) {
  const whole = typeof from === "string" && from === to;
  if (!whole) bad++;
  console.log(`${whole ? "whole" : "CUT  "} ${what}: Bao sent ${from?.length ?? "nothing"}, the model got ${to?.length ?? "nothing"}${to?.endsWith("[truncated]") ? " (ends … [truncated])" : ""}`);
}
process.exit(bad ? 1 : 0);
