export interface RunTotals {
  durationMs: number | null;
  steps: number;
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
