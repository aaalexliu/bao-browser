import { launchOwnedChrome } from "../../src/chrome/launch";

export function launchWithDefaultFolderCookieKey(userDataDir: string): ReturnType<typeof launchOwnedChrome> {
  return launchOwnedChrome({ userDataDir, headless: true, args: ["--disable-features=KeychainKeyProviderUserDataDirProtection"] });
}
