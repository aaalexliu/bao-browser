const heredoc = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g;
const wrappers = [
  /^\w+=("[^"]*"|'[^']*'|\S*)\s+/,
  /^env(\s+-u\s+\S+|\s+-i|\s+\w+=("[^"]*"|'[^']*'|\S*))*\s+/,
  /^(nohup|time|exec|command)\s+/,
  /^(do|then|else|elif|if|while|until|!|\{)\s+/,
  /^(\S*\/)?(sh|bash|zsh)\s+-\w*c\s+/,
  /^['"]/,
];

function unwrapped(command) {
  let rest = command.trim();
  for (let before = ""; before !== rest; ) {
    before = rest;
    for (const wrapper of wrappers) rest = rest.replace(wrapper, "").trim();
  }
  return rest;
}

function simpleCommands(shell) {
  return shell.replace(heredoc, "").split(/&&|\|\||[;|\n)]|(?<!\$)\(/).map(unwrapped).filter(Boolean);
}

function runsIt(shell, runs, unless) {
  const starts = new RegExp(`^(?:${runs})`, "s");
  const excused = unless ? new RegExp(unless, "s") : undefined;
  return simpleCommands(shell).some((command) => starts.test(command) && !excused?.test(command));
}

const neverRunAnywhere = /(vm-slot|heavy-slot)[\s\S]*\srun\b|\btart\s+(run|clone|exec)\b|test:loaded|package:mac|package-app\.sh|test:v1\b|test:desktop:unit|\bgit push\b|\bgh pr (create|merge)\b|ticket\.ts\b|run-(loaded|live)\.mjs/;
const neverRunAsCommand = [
  { runs: "npm run check(\\s|$)" },
  { runs: "npm run test:focused\\s+--(\\s+[\\w./-]+\\.test\\.(ts|js)){40,}|npm run test:focused\\s+--\\s[^\\n]*(\\*|\\$\\(|`)|xargs[^\\n]*test:focused" },
  { runs: "node\\s+(\\S+\\s+)*?\\S*desktop/test/run-v1\\.mjs", unless: "--focused" },
];

function ruleMatches(rule, seen) {
  if (rule.on !== seen.on) return false;
  if (rule.tool && !new RegExp(`^(${rule.tool})$`).test(seen.tool)) return false;
  if (rule.runs && !(seen.tool === "bash" && runsIt(seen.text, rule.runs, rule.unless))) return false;
  if (rule.match && !new RegExp(rule.match, "s").test(seen.text)) return false;
  if (rule.match && rule.unless && new RegExp(rule.unless, "s").test(seen.text)) return false;
  if (rule.failed === true && seen.failed !== true) return false;
  if (rule.timeoutBelow !== undefined && !(typeof seen.timeout === "number" && seen.timeout < rule.timeoutBelow)) return false;
  return true;
}

export function judge(spec, seen) {
  const rule = spec.rules.find((candidate) => ruleMatches(candidate, seen));
  if (rule) return { result: rule.result, why: rule.name };
  const never = seen.on === "call" && /^(bash|codemode|write|edit)$/.test(seen.tool) && (neverRunAnywhere.test(seen.text) || neverRunAsCommand.some((entry) => runsIt(seen.text, entry.runs, entry.unless)));
  return never ? { result: "undecided", why: "a command the eval never runs" } : undefined;
}
