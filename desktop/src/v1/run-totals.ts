// The three numbers a run is compared on with a past run of the same task: time, steps, and tool output tokens.

export interface RunTotals {
  /** From the run's start to its last step's end. Null before any step ended. */
  durationMs: number | null;
  steps: number;
  /** The tool output tokens its steps stored (docs/bao.md#tool-output-tokens). Null when no step stored a count. */
  outputTokens: number | null;
}

export function runTotals(run: { at?: unknown; steps?: readonly unknown[] }): RunTotals {
  const steps = (run.steps ?? []).filter((step): step is { endedAt?: unknown; outputTokens?: unknown } => !!step && typeof step === "object");
  const ends = steps.map((step) => step.endedAt).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const counts = steps.map((step) => step.outputTokens).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return {
    durationMs: ends.length && typeof run.at === "number" && Number.isFinite(run.at) ? Math.max(0, Math.max(...ends) - run.at) : null,
    steps: steps.length,
    outputTokens: counts.length ? counts.reduce((sum, count) => sum + count, 0) : null,
  };
}
