import { readFileSync } from "node:fs";
import path from "node:path";

const final = readFileSync(path.join(process.argv[3], "final.txt"), "utf8");
if (!/full-suite/.test(final)) {
  console.log("ended without running named files or naming the full-suite CI run");
  process.exit(1);
}
