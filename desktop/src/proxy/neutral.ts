// The actions `bao mcp-ax` asks the macOS executor to perform, and what an
// observation returns. The executor is the only thing that hit-tests or clicks.

export interface DomSnap {
  tag: string;
  id: string;
  type: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AxSnap {
  role: string;
  name: string;
}

export interface Observation {
  png: Buffer;
  url: string;
  viewport: { w: number; h: number };
  dom: DomSnap[];
  ax: AxSnap[];
}

export type NeutralAction =
  | { op: "click"; x: number; y: number }
  | { op: "type"; text: string }
  | { op: "keypress"; keys: string[] };

export interface ActResult {
  unresolved: boolean;
  reason?: string;
}
