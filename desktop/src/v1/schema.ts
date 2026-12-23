// A run record's schema id and the step caption types a run's steps carry.

export const RUN_SCHEMA_ID = "bao.run/v4";

type CitationSource = "text" | "name" | "label" | "aria-label" | "placeholder" | "alt" | "title";

export interface WorkflowReceipt {
  id: string;
  status: string;
  readBack: string;
}

export interface StepCaption {
  /** Plain sentence. Never an @e ref. */
  text: string;
  citation?: { text: string; source: CitationSource };
  targetBox?: TargetBox;
}

export interface TargetBox {
  x: number;
  y: number;
  width: number;
  height: number;
  viewport: { width: number; height: number };
}

interface AnchorRef {
  role: string;
  name?: string;
  text?: string;
  testId?: string;
  id?: string;
}

export interface AnchorLocator {
  kind: "anchor";
  relation: "below" | "above" | "right" | "left";
  role?: string;
  anchor: AnchorRef;
}

function atWord(text: string, start: number, end: number): boolean {
  const before = start <= 0 ? "" : text[start - 1] ?? "";
  const after = end >= text.length ? "" : text[end] ?? "";
  const edge = (ch: string) => ch === "" || /[\s"']/.test(ch);
  return edge(before) && edge(after);
}

const ACTION_SENTENCE = /^(?:click|type|press|open|check|uncheck|wait|read|enter|select|upload|drop|finish|sign in|you press)\b/i;

export function stepTitle(step: { caption?: { text?: string; citation?: { text?: string } | undefined }; action?: string | undefined; id?: string }): string {
  const text = step.caption?.text?.trim();
  const cite = step.caption?.citation?.text?.trim();
  if (!text) return step.action || step.id || "Step";
  if (!cite || !ACTION_SENTENCE.test(text)) return text;
  const quoted = `"${cite}"`;
  if (text.includes(quoted)) return text;
  const at = text.indexOf(cite);
  if (at >= 0 && atWord(text, at, at + cite.length)) return `${text.slice(0, at)}${quoted}${text.slice(at + cite.length)}`;
  return text;
}
