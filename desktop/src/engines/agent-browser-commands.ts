export const AGENT_BROWSER_COMMANDS = ["open", "snapshot", "click", "fill", "type", "press", "scroll", "tab", "screenshot", "upload", "download", "wait", "find", "get", "eval", "batch", "wait_for_owner", "close"] as const;
type AgentBrowserCommand = typeof AGENT_BROWSER_COMMANDS[number];

const FIXED_OPTIONS = new Set([
  "--session", "--namespace", "--profile", "--executable-path", "--headed", "--cdp", "--auto-connect",
  "--provider", "-p", "--engine", "--config", "--args", "--idle-timeout", "--all", "--pin-tab", "--no-pin-tab", "--download-path",
]);

export function validateAgentBrowserCommand(command: unknown, args: unknown): asserts args is string[] {
  if (!AGENT_BROWSER_COMMANDS.includes(command as AgentBrowserCommand)) throw new Error("unknown agent-browser command");
  if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === "string" && !arg.includes("\0"))) {
    throw new Error("agent-browser args must be an array of strings");
  }
  if (args.some((arg) => FIXED_OPTIONS.has(arg.split("=", 1)[0]!))) {
    throw new Error("Bao fixes the agent-browser session, browser, headed mode, profile, lifetime, and download folder");
  }
  if (command === "get" && args.includes("cdp-url")) throw new Error("get cdp-url is not available: Bao owns the browser connection");
  if (command === "eval" && args.includes("--stdin")) throw new Error("eval --stdin is not available: pass the expression as the argument, or base64 with -b");
  if (command === "wait" && args.includes("--download")) throw new Error("wait --download is not available: use command=download, which saves the file in this run's downloads folder");
  if (command === "type") {
    if (args.length !== 2 || !args[1]) throw new Error("type takes a field and the text to type, such as args=[\"#amount\", \"312.46\"]");
    if (!/^[\x20-\x7e]+$/.test(args[1])) throw new Error("type presses keys for printable ASCII text only; use fill for other text");
  }
}
