// Tool output tokens: the text blocks Bao returns to the agent, counted with the o200k_base encoding from gpt-tokenizer.
// docs/bao.md#tool-output-tokens names this tokenizer. It is a fixed yardstick for comparing runs, not the calling model's own count.

type Block = { type: string; text?: string };

let counter: Promise<(text: string) => number> | undefined;

/** Loading the encoding takes about a second, so the first count pays for it, not MCP startup. */
function count(): Promise<(text: string) => number> {
  counter ??= import("gpt-tokenizer/encoding/o200k_base").then(({ countTokens }) =>
    // Page text may hold a special token's spelling, such as <|endoftext|>; count it as plain text.
    (text: string) => countTokens(text, { allowedSpecial: new Set(), disallowedSpecial: new Set() }));
  return counter;
}

/** The tokens in a tool result's text blocks. */
export async function outputTokens(content: readonly Block[]): Promise<number> {
  const tokens = await count();
  return content.reduce((sum, block) => sum + (block.type === "text" && block.text ? tokens(block.text) : 0), 0);
}
