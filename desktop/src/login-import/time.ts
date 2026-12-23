import { formatClock } from "../v1/time";

export function formatProbeTime(at: number): string {
  return formatClock(at);
}
