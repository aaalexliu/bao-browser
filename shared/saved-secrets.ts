
export const STRIPPED_SECRET = "[secret stripped]";

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

export function isSealedArtifact(value: unknown): boolean {
  if (typeof value === "string") return /^sha256:[a-f0-9]{64}$/.test(value);
  const node = record(value);
  return node.kind === "read-back" && typeof node.hash === "string" && node.hash.length > 0
    || typeof node.documentHash === "string" && node.documentHash.length > 0 && record(node.document).schema === "bao.workflow/v4";
}

export function secretSavedField(value: unknown): boolean {
  const field = record(value);
  if ([field.type, field.inputType, field.role].some((item) => typeof item === "string" && item.toLowerCase() === "password")) return true;
  return typeof field.autocomplete === "string" && field.autocomplete.toLowerCase().split(/\s+/).some((token) =>
    token === "current-password" || token === "new-password" || token === "one-time-code" || token.startsWith("cc-"));
}

export function fixedSavedChoice(value: unknown): boolean {
  const node = record(value);
  const choiceField = (value: unknown): boolean => {
    const field = record(value);
    return [field.type, field.inputType, field.role, field.tag, field.kind].some((item) => typeof item === "string" && ["select", "radio", "checkbox", "option"].includes(item.toLowerCase()));
  };
  return [node.action, node.op].some((action) => action === "select" || action === "check") || choiceField(node) || choiceField(node.identity) || choiceField(node.field);
}
