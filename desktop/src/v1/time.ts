export function formatClock(at: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(at)).replace(/\u202f/g, " ");
}

function formatRelative(at: number, now = Date.now()): string {
  const min = Math.round((now - at) / 60000);
  if (!Number.isFinite(min) || min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export function formatWhen(at: number, now = Date.now()): string {
  const clock = formatClock(at);
  const age = now - at;
  if (Number.isFinite(age) && age >= 0 && age < 24 * 60 * 60 * 1000) {
    return `${formatRelative(at, now)} · ${clock}`;
  }
  return clock;
}

export function formatTime(at: number): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(at)).replace(/\u202f/g, " ");
}
