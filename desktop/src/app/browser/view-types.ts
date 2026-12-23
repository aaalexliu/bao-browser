interface AttrCompare {
  attr: string;
  recorded: string;
  live: string;
  matched: boolean;
  points?: number;
}

export interface SnapshotNode {
  role?: string;
  name?: string;
  text?: string;
  testId?: string;
  id?: string;
}

interface StepSnapshot {
  dom?: SnapshotNode[];
  ax?: string;
}

export interface ConsoleLine {
  stepId?: string;
  type?: string;
  text: string;
  ts?: number | undefined;
}

export interface NetworkLine {
  stepId?: string;
  method?: string;
  url: string;
  status?: number;
  ts?: number;
}

interface CandidateView {
  label: string;
  score: number;
  attrs: AttrCompare[];
}

export interface IdentityView {
  accepted: boolean;
  score?: number;
  lead?: number;
  reason?: string;
  brokenAttr?: string;
  changed?: string;
  candidates: CandidateView[];
}

export interface StepView {
  id: string;
  status: "passed" | "failed" | "paused" | "pending" | "skipped";
  reason?: string;
  phase?: string;
  startedAt?: number;
  endedAt?: number;
  label?: string;
  caption?: { text: string; citation?: { text: string; source: string } };
  target?: { rect: { x: number; y: number; width: number; height: number }; viewport: { width: number; height: number } };
  action?: string | undefined;
  native?: { command: string; args: string[]; results?: { stdout: string; stderr: string; exitCode: number }[] };
  identity?: IdentityView;
  beforeShot?: string;
  afterShot?: string;
  beforeShotError?: string;
  afterShotError?: string;
  triage?: string;
  snapshot?: StepSnapshot;
}
