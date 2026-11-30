import type { BrowserContext, Page } from "playwright";

/** The context's first tab. */
export async function firstPage(context: BrowserContext): Promise<Page> {
  return context.pages()[0]!;
}
