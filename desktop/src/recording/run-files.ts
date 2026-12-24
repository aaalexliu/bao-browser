import path from "node:path";

export function runRecordDir(home: string, runId: string): string {
  return path.join(home, "runs", runId);
}
