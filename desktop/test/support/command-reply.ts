import type { CommandOutcome, CommandReply } from "../../src/engines/agent-browser-proxy";

/** The reply of a command the test expects to succeed. It rejects with the command's own error when the command failed. */
export async function replyOf(outcome: Promise<CommandOutcome>): Promise<CommandReply> {
  const ended = await outcome;
  if (!ended.ok) throw ended.cause;
  return ended.reply;
}
