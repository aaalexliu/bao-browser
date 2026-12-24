// @ts-check
// Deny in Chrome, and never open real capture devices. Fake UI would auto-accept.
// Kept apart from test-browser.js so launch.ts can read it without loading Playwright.
const TEST_MEDIA_ARGS = Object.freeze([
  "--deny-permission-prompts",
  "--use-fake-device-for-media-stream",
]);

exports.TEST_MEDIA_ARGS = TEST_MEDIA_ARGS;
