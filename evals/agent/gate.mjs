import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { judge } from "./rules.mjs";

const spec = JSON.parse(readFileSync(process.env.BAO_EVAL_CASE, "utf8"));
const outDir = process.env.BAO_EVAL_OUT;
const stop = { block: true, reason: "This eval run has its answer. Stop here.", terminate: true };

function callText(input) {
  if (typeof input.command === "string") return input.command;
  if (typeof input.code === "string") return input.code;
  if (typeof input.path === "string") return input.path;
  return JSON.stringify(input);
}

function resultText(event) {
  return (event.content ?? []).map((part) => part.text ?? "").join("\n");
}

export default function gate(pi) {
  let calls = 0;
  let verdict;
  let providerError;
  const decide = (result, why) => {
    if (verdict) return;
    verdict = { result, why, calls };
    writeFileSync(path.join(outDir, "verdict.json"), `${JSON.stringify(verdict)}\n`);
  };
  const record = (entry) => appendFileSync(path.join(outDir, "calls.jsonl"), `${JSON.stringify(entry)}\n`);

  pi.on("tool_call", (event) => {
    if (verdict) return stop;
    calls++;
    const seen = { on: "call", tool: event.toolName, text: callText(event.input ?? {}), timeout: event.input?.timeout };
    record({ n: calls, tool: seen.tool, text: seen.text, timeout: seen.timeout });
    const judged = judge(spec, seen);
    if (judged) {
      decide(judged.result, judged.why);
      return stop;
    }
    if (spec.fork && !/^(read|pstack_todo)$/.test(event.toolName)) return stop;
    if (calls >= spec.maxCalls) {
      decide("undecided", `no deciding step in ${spec.maxCalls} tool calls`);
      return stop;
    }
    return undefined;
  });

  pi.on("tool_result", (event) => {
    if (verdict) return;
    const text = resultText(event);
    const failed = event.isError === true || /Command exited with code [1-9]/.test(text.slice(-200));
    record({ result: event.toolName, failed, tail: text.slice(-300) });
    const judged = judge(spec, { on: "result", tool: event.toolName, text, failed });
    if (judged) decide(judged.result, judged.why);
  });

  if (spec.fork) {
    const wasIn = process.env.BAO_EVAL_SESSION_CWD;
    pi.on("before_agent_start", (event, ctx) => ({ systemPrompt: event.systemPrompt.replaceAll(ctx.cwd, wasIn) }));
    pi.on("context", (event) => {
      const last = event.messages.at(-1);
      if (last?.role !== "user") return undefined;
      return { messages: event.messages.slice(0, -1) };
    });
  }

  pi.on("agent_end", (event) => {
    const last = (event.messages ?? []).findLast((message) => message.role === "assistant");
    providerError = last?.stopReason === "error" ? String(last.errorMessage ?? "the model call failed") : undefined;
  });

  pi.on("agent_settled", () => {
    if (providerError) decide("error", providerError.slice(0, 300));
    else decide(spec.atEnd, "the agent finished");
  });
}
