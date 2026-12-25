import { readdirSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

function editDistance(from, to) {
  let row = Array.from({ length: to.length + 1 }, (_, i) => i);
  for (let i = 1; i <= from.length; i++) {
    const next = [i];
    for (let j = 1; j <= to.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (from[i - 1] === to[j - 1] ? 0 : 1));
    row = next;
  }
  return row[to.length];
}

function nearest(file, tests) {
  const text = file.split("/").at(-1).replace(/\.test\.js$/, "");
  const score = (test) => (test.includes(text) ? 0 : 1000) + editDistance(text, test.replace(/\.test\.js$/, ""));
  return tests.toSorted((a, b) => score(a) - score(b)).slice(0, 5);
}

export function namedTests(argv, tests) {
  const names = argv.filter((arg) => !arg.startsWith("-"));
  if (argv.includes("--focused") && names.length === 0) {
    console.error("name the test files to run, such as: npm run test:focused -- mcp run-view (mcp.test, mcp.test.js, mcp.test.ts, unit/mcp and desktop/test/unit/mcp work too)");
    process.exit(1);
  }
  return names.map((asked) => {
    const file = asked.replace(/(\.test(\.[jt]s)?)?$/, ".test.js");
    const found = tests.find((test) => file === test || file === `unit/${test}` || file.endsWith(`/unit/${test}`));
    if (found) return found;
    console.error(`${asked} is not a test in desktop/test/unit. Nearest: ${nearest(file, tests).join(", ")}`);
    process.exit(1);
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sources = readdirSync("desktop/test/unit").filter((name) => name.endsWith(".test.ts"));
  namedTests(process.argv.slice(2), sources.map((name) => name.replace(/\.ts$/, ".js")));
}
