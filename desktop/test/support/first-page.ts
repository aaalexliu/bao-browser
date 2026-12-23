import type { BrowserContext, Page } from "playwright";

export async function firstPage(context: BrowserContext): Promise<Page> {
  return context.pages()[0] ?? await context.waitForEvent("page");
}
