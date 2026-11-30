// A batch call: several agent-browser commands that Bao runs one by one, each recorded as its own step.

import { validateAgentBrowserCommand } from "./agent-browser-proxy";

export interface BatchCommand { command: string; args: string[] }
export interface Batch { bail: boolean; commands: BatchCommand[] }

/** Commands a batch cannot hold: a nested batch, and the two that end or hand over the session. */
const NOT_IN_BATCH = new Set(["batch", "wait_for_owner", "close"]);
export const BATCH_LIMIT = 20;

/** One command line split into words as a POSIX shell does: single quotes keep text as is, double quotes and a backslash escape. */
export function commandWords(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: "'" | "\"" | undefined;
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
      continue;
    }
    if (quote === "\"") {
      if (char === "\"") quote = undefined;
      else if (char === "\\" && i + 1 < line.length && "\"\\$`".includes(line[i + 1]!)) word += line[++i];
      else word += char;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
      continue;
    }
    started = true;
    if (char === "'" || char === "\"") quote = char;
    else if (char === "\\" && i + 1 < line.length) word += line[++i];
    else word += char;
  }
  if (quote) throw new Error(`batch command has an unclosed ${quote === "'" ? "single" : "double"} quote: ${line}`);
  if (started) words.push(word);
  return words;
}

/** The batch's options and commands, each checked as a lone call would be before any of them runs. */
export function parseBatch(args: readonly string[]): Batch {
  let bail = false;
  const lines: string[] = [];
  for (const arg of args) {
    if (arg === "--bail") bail = true;
    else if (arg.startsWith("-")) throw new Error(`batch accepts only --bail as an option, not ${arg}`);
    else lines.push(arg);
  }
  if (!lines.length) throw new Error("batch needs at least one command, such as args=[\"--bail\", \"fill #q Lungi\", \"wait --text Lungi\"]");
  if (lines.length > BATCH_LIMIT) throw new Error(`batch runs at most ${BATCH_LIMIT} commands`);
  const commands = lines.map((line) => {
    const [command, ...rest] = commandWords(line);
    if (!command) throw new Error("batch has an empty command");
    if (NOT_IN_BATCH.has(command)) throw new Error(`${command} cannot run inside a batch; call it on its own`);
    validateAgentBrowserCommand(command, rest);
    return { command, args: rest };
  });
  return { bail, commands };
}
