import { HANDED_BACK } from "../../../shared/takeover-overlay";

type SessionEnd = "chrome" | "task-tab" | "run" | "window";

export type OwnerReply =
  | { outcome: "halted" | "waiting" | "ready" | "recording"; instruction: string }
  | { outcome: "closed"; ended: SessionEnd; instruction: string };

type ResultControl = { kind: "handed_back" } | { kind: "owner"; reply: OwnerReply };
export interface AgentBrowserCommandResult { stdout: string; stderr: string; exitCode: number; control?: ResultControl }

export function replyResult(reply: OwnerReply): AgentBrowserCommandResult {
  return { stdout: JSON.stringify({ outcome: reply.outcome, instruction: reply.instruction }), stderr: "", exitCode: 0, control: { kind: "owner", reply } };
}

export function handbackResult(): AgentBrowserCommandResult {
  return { stdout: `${HANDED_BACK}\n`, stderr: "", exitCode: 0, control: { kind: "handed_back" } };
}

export function handedBack(result: AgentBrowserCommandResult): boolean {
  return result.control?.kind === "handed_back";
}

export function ownerReply(results: readonly AgentBrowserCommandResult[]): OwnerReply | undefined {
  const control = results[0]?.control;
  return control?.kind === "owner" ? control.reply : undefined;
}

export function ownerOutcome(results: readonly AgentBrowserCommandResult[]): OwnerReply["outcome"] | undefined {
  return ownerReply(results)?.outcome;
}

export function sessionEnd(results: readonly AgentBrowserCommandResult[]): SessionEnd | undefined {
  const reply = ownerReply(results);
  return reply?.outcome === "closed" ? reply.ended : undefined;
}
