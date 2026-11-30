// App-owned Chrome profile.
//
// Real runs persist logins in a directory Bao creates. That directory is never
// the user's daily Chrome profile. Tests and the spike 1 demo pass an explicit
// fresh temp dir and delete it when the run ends (docs/desktop-design.md §4).

import { homedir, userInfo } from "node:os";
import path from "node:path";

function chromeRoots(home: string): string[] {
  return [
    path.join(home, ".config", "google-chrome"),
    path.join(home, ".config", "chromium"),
    path.join(home, "Library", "Application Support", "Google", "Chrome"),
    path.join(home, "AppData", "Local", "Google", "Chrome", "User Data"),
  ];
}

/** Daily-driver profile roots. Launch refuses anything inside these. The passwd home is included because $HOME can be a temp directory. */
export function dailyChromeProfileRoots(): string[] {
  const homes = [homedir()];
  const passwd = userInfo().homedir;
  if (passwd && !homes.includes(passwd)) homes.push(passwd);
  return homes.flatMap(chromeRoots);
}

export function assertNotDailyChrome(dir: string): void {
  const resolved = path.resolve(dir);
  for (const root of dailyChromeProfileRoots()) {
    const abs = path.resolve(root);
    if (resolved === abs || resolved.startsWith(abs + path.sep)) {
      throw new Error(`Refusing to launch against the daily Chrome profile (${resolved}).`);
    }
  }
}
