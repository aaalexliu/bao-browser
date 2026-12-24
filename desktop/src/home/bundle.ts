import { readFileSync } from "node:fs";
import path from "node:path";

export const DEFAULT_APP = "/Applications/Bao.app";

export function appBundleOf(file: string): string | undefined {
  return /^(.*\.app)\/Contents\/Resources\/bao\/src\//.exec(path.resolve(file))?.[1];
}

export function appVersion(app: string): string | undefined {
  try {
    const plist = readFileSync(path.join(app, "Contents", "Info.plist"), "utf8");
    return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  } catch {
    return undefined;
  }
}

export function baoVersion(file: string): string {
  const app = appBundleOf(file);
  return app ? appVersion(app) ?? "unknown" : "dev";
}

export function mcpLauncher(app: string): string {
  return path.join(app, "Contents", "MacOS", "bao-mcp");
}
