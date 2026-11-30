import type { BrowserContext, Page } from "playwright";

/** The context's first tab. Chrome's DevTools endpoint can answer before Chrome opens that tab, so wait for it. */
export async function firstPage(context: BrowserContext): Promise<Page> {
  return context.pages()[0] ?? await context.waitForEvent("page");
}
