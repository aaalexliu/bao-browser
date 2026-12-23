export const CLAUDE_BAO_RULE = "mcp__bao";

export class ClaudeSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeSettingsError";
  }
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isObject(value: Json | undefined): value is { [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function allowBaoTools(text: string): string {
  if (!text.trim()) return `${JSON.stringify({ permissions: { allow: [CLAUDE_BAO_RULE] } }, null, 2)}\n`;
  let settings: Json;
  try {
    settings = JSON.parse(text) as Json;
  } catch (err) {
    throw new ClaudeSettingsError(`is not JSON bao can read (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isObject(settings)) throw new ClaudeSettingsError("is not a JSON object");
  const permissions = settings.permissions ?? {};
  if (!isObject(permissions)) throw new ClaudeSettingsError("has a permissions value that is not an object");
  const allow = permissions.allow ?? [];
  if (!Array.isArray(allow)) throw new ClaudeSettingsError("has a permissions.allow value that is not a list");
  if (allow.includes(CLAUDE_BAO_RULE)) return text;
  permissions.allow = [...allow, CLAUDE_BAO_RULE];
  settings.permissions = permissions;
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";
  return `${JSON.stringify(settings, null, indent)}\n`;
}
