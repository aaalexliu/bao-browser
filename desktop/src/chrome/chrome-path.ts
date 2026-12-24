import { homedir, userInfo } from "node:os";
import path from "node:path";

export function defaultChromeUserData(): string {
  const override = process.env.BAO_CHROME_USER_DATA;
  if (override && override.trim()) return path.resolve(override);
  const home = homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Google", "Chrome");
  }
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return path.join(local, "Google", "Chrome", "User Data");
  }
  return path.join(home, ".config", "google-chrome");
}

export function chromeProfilesRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.BAO_CHROME_USER_DATA?.trim();
  if (override) return path.resolve(override);
  if (process.platform !== "darwin") throw new Error("Chrome profile copies are a Mac-only trial");
  return path.join(userInfo().homedir, "Library", "Application Support", "Google", "Chrome");
}
