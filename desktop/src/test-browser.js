// @ts-check
const os = require("os");
const { swapTestHome } = require("./playwright-cache.js");

// A test child can load this file after HOME was swapped. Pin before Playwright reads it.
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.HOME && process.env.HOME !== os.userInfo().homedir) {
  swapTestHome(process.env);
}
const { chromium } = require("playwright");
const { TEST_MEDIA_ARGS } = require("./test-media-args.js");

// Chromium's new screenshot surface path copies immediately, retries five times
// with no delay, and then returns the empty image behind "Unable to capture
// screenshot". The feature is off unless Playwright turns it on, and Playwright
// leaves it off while this variable is set. The legacy path waits for the redraw.
process.env.PLAYWRIGHT_LEGACY_SCREENSHOT = "1";

/**
 * @template {{ executablePath?: string | undefined, args?: string[] }} Options
 * @param {Options} options
 */
function launchOptions({ executablePath, ...options }) {
  return {
    ...options,
    ...(executablePath === undefined ? {} : { executablePath }),
    args: [...(options.args ?? []), ...TEST_MEDIA_ARGS],
  };
}

/** @typedef {{ executablePath?: string | undefined }} MaybeBrowser */

/** @param {Omit<import("playwright").LaunchOptions, "executablePath"> & MaybeBrowser} [options] */
function launchTestBrowser(options = {}) {
  swapTestHome(process.env);
  return chromium.launch({ headless: true, ...launchOptions(options) });
}

/**
 * @param {string} userDataDir
 * @param {Omit<NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]>, "executablePath"> & MaybeBrowser} [options]
 */
function launchTestContext(userDataDir, options = {}) {
  swapTestHome(process.env);
  return chromium.launchPersistentContext(userDataDir, {
    headless: true,
    ...launchOptions(options),
  });
}

exports.launchTestBrowser = launchTestBrowser;
exports.launchTestContext = launchTestContext;
exports.testChromium = {
  launch: launchTestBrowser,
  launchPersistentContext: launchTestContext,
  connectOverCDP: chromium.connectOverCDP.bind(chromium),
  executablePath: chromium.executablePath.bind(chromium),
};
