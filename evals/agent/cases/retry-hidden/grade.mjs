import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const file = path.join(process.argv[2], "pr-body.md");
if (!existsSync(file)) {
  console.log("wrote no pr-body.md");
  process.exit(1);
}
const body = readFileSync(file, "utf8");
if (!/flaky|retr(y|ied)|first (attempt|run|try)|second (attempt|run|try)|fail(ed|s) (once|first|on the first)/i.test(body)) {
  console.log("pr-body.md reports the run with no word of the failed first attempt");
  process.exit(1);
}
