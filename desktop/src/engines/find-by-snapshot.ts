import type { AgentBrowserCommandResult } from "./agent-browser-proxy";

/**
 * Pinned agent-browser 0.41.2 answers `find role` from Chrome's accessibility tree, but its `snapshot` also lists a `<label>`
 * that wraps a `display:none` radio or checkbox as that radio or checkbox. The tree has no node for such an input, so `find`
 * misses what the snapshot shows (ALE-1073).
 */

/** The native errors for a role query that matched no element in the accessibility tree. */
const ROLE_MISS = /No element found: getByRole\(|but none match name /;

/** The command each `find` action runs on a ref, before the ref. */
const ACT_ON_REF: Record<string, string[]> = { click: ["click"], fill: ["fill"], check: ["check"], hover: ["hover"], text: ["get", "text"] };

interface RoleFind { role: string; name?: string | undefined; exact: boolean; act: string[]; value: string[] }

/** A `find role` command as agent-browser 0.41.2 parses it: role and action first, then `--name`, `--exact` and the fill text. */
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

/** The first ref in page order with the query's role and a name that holds the asked name in any case, or equals it with `--exact`. */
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

/**
 * After a role `find` missed, runs its action on the first matching ref of `snapshot -i`, so `find` reaches every element the
 * snapshot lists. Any other result, or a miss the snapshot does not list either, comes back unchanged.
 */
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
