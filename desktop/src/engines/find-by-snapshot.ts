import type { AgentBrowserCommandResult } from "./agent-browser-proxy";

const ROLE_MISS = /No element found: getByRole\(|but none match name /;

const ACT_ON_REF: Record<string, string[]> = { click: ["click"], fill: ["fill"], check: ["check"], hover: ["hover"], text: ["get", "text"] };

interface RoleFind { role: string; name?: string | undefined; exact: boolean; act: string[]; value: string[] }

function roleFind(args: readonly string[]): RoleFind | undefined {
  const [locator, role, action = "click"] = args;
  const act = ACT_ON_REF[action];
  if (locator !== "role" || role === undefined || !act) return undefined;
  let name: string | undefined;
  let exact = false;
  const rest: string[] = [];
  for (let i = 3; i < args.length; i++) {
    if (args[i] === "--exact") exact = true;
    else if (args[i] === "--name") name = args[++i];
    else rest.push(args[i]!);
  }
  return { role, name, exact, act, value: rest.length ? [rest.join(" ")] : [] };
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");

function listedRef(query: RoleFind, snapshotJson: string): string | undefined {
  let data: { refs?: Record<string, { role?: string; name?: string }>; snapshot?: string } | undefined;
  try { data = (JSON.parse(snapshotJson) as { data?: typeof data }).data; } catch { return undefined; }
  const asked = query.name === undefined ? undefined : words(query.name);
  return [...(data?.snapshot ?? "").matchAll(/\bref=(e\d+)\b/g)].map((match) => match[1]!).find((ref) => {
    const entry = data?.refs?.[ref];
    if (entry?.role?.toLowerCase() !== query.role.toLowerCase()) return false;
    if (asked === undefined) return true;
    const name = words(entry.name ?? "");
    return query.exact ? name === asked : name.toLowerCase().includes(asked.toLowerCase());
  });
}

export async function findOnSnapshot(
  args: readonly string[],
  missed: AgentBrowserCommandResult,
  native: (command: string, args: string[]) => Promise<AgentBrowserCommandResult>,
): Promise<AgentBrowserCommandResult> {
  const query = missed.exitCode !== 0 && ROLE_MISS.test(missed.stderr) ? roleFind(args) : undefined;
  if (!query) return missed;
  const listed = await native("snapshot", ["-i", "--json"]);
  const ref = listed.exitCode === 0 ? listedRef(query, listed.stdout) : undefined;
  if (!ref) return missed;
  const [command, ...head] = query.act;
  return native(command!, [...head, `@${ref}`, ...query.value]);
}
