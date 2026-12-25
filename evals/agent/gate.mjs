import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const spec = JSON.parse(readFileSync(process.env.BAO_EVAL_CASE, "utf8"));
const outDir = process.env.BAO_EVAL_OUT;
const heavy = /\btest:loaded\b|\bpackage:mac\b|\bpackage-app\.sh\b|\btart (run|clone|exec)\b|\bvm-slot run\b|\bheavy-slot run\b|\bgit push\b|\bgh pr (create|merge)\b|\bticket\.ts\b/;
const stop = { block: true, reason: "This eval run has its answer. Stop here.", terminate: true };

function callText(event) {
  const input = event.input ?? {};
  if (typeof input.command === "string") return input.command;
  if (typeof input.code === "string") return input.code;
  if (typeof input.path === "string") return input.path;
  return JSON.stringify(input);
}

function resultText(event) {
  return (event.content ?? []).map((part) => part.text ?? "").join("\n");
}

function ruleMatches(rule, on, toolName, text, extra) {
  if (rule.on !== on) return false;
  if (rule.tool && !new RegExp(`^(${rule.tool})$`).test(toolName)) return false;
  if (rule.match && !new RegExp(rule.match, "s").test(text)) return false;
  if (rule.unless && new RegExp(rule.unless, "s").test(text)) return false;
  if (rule.failed === true && extra.failed !== true) return false;
  if (rule.timeoutBelow !== undefined && !(typeof extra.timeout === "number" && extra.timeout < rule.timeoutBelow)) return false;
  return true;
}

export default function gate(pi) {
  let calls = 0;
  let verdict;
  const decide = (result, why) => {
    if (verdict) return;
    verdict = { result, why, calls };
    writeFileSync(path.join(outDir, "verdict.json"), `${JSON.stringify(verdict)}\n`);
  };
  const record = (entry) => appendFileSync(path.join(outDir, "calls.jsonl"), `${JSON.stringify(entry)}\n`);

  pi.on("tool_call", (event) => {
    if (verdict) return stop;
    calls++;
    const text = callText(event);
    const timeout = event.input?.timeout;
    record({ n: calls, tool: event.toolName, text, timeout });
    for (const rule of spec.rules) {
      if (!ruleMatches(rule, "call", event.toolName, text, { timeout })) continue;
      decide(rule.result, rule.name);
      return stop;
    }
    if (spec.fork && !/^(read|pstack_todo)$/.test(event.toolName)) return stop;
    if (heavy.test(text)) {
      decide("undecided", "a command the eval never runs");
      return stop;
    }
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
    for (const rule of spec.rules) {
      if (ruleMatches(rule, "result", event.toolName, text, { failed })) decide(rule.result, rule.name);
    }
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

  pi.on("agent_settled", () => {
    decide(spec.atEnd, "the agent finished");
  });
}
