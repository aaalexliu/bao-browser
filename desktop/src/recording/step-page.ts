export const PAGE_STATE_SCHEMA = "bao.page-state/v1";

export interface PageState {
  schema: typeof PAGE_STATE_SCHEMA;
  capturedAt: string;
  url: string;
  title: string;
  scroll: { x: number; y: number };
  layout: unknown;
  dom: unknown;
  ax?: unknown;
}

export interface PageRead {
  state: PageState;
  mhtml?: { data: string } | { error: string };
}

export type PageCapture = (PageRead | { error: string }) & { ms: number };

export type PageStateEntry =
  | { file: string; ms: number; mhtml?: string; mhtmlError?: string }
  | { error: string; ms: number };

export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim() || "unknown error";
}
