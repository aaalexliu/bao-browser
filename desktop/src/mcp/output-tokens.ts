type Block = { type: string; text?: string };

let counter: Promise<(text: string) => number> | undefined;

function count(): Promise<(text: string) => number> {
  counter ??= import("gpt-tokenizer/encoding/o200k_base").then(({ countTokens }) =>
    (text: string) => countTokens(text, { allowedSpecial: new Set(), disallowedSpecial: new Set() }));
  return counter;
}

export async function outputTokens(content: readonly Block[]): Promise<number> {
  const tokens = await count();
  return content.reduce((sum, block) => sum + (block.type === "text" && block.text ? tokens(block.text) : 0), 0);
}
