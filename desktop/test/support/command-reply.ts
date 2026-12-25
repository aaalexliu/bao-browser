import type { CommandOutcome, CommandReply } from "../../src/engines/agent-browser-proxy";

export async function replyOf(outcome: Promise<CommandOutcome>): Promise<CommandReply> {
  const ended = await outcome;
  await ended.recorded;
  if (!ended.ok) throw ended.cause;
  return ended.reply;
}
