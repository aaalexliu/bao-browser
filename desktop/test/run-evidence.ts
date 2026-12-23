import type { Page } from "playwright";

export async function openReceiptDetails(page: Page): Promise<void> {
  await page.locator("#run-evidence").waitFor({ state: "attached" });
  const details = page.locator("#receipt-details");
  if (await details.count() && !(await details.evaluate((node) => (node as HTMLDetailsElement).open))) await details.locator(":scope > summary").click();
}

export async function openEvidence(page: Page): Promise<void> {
  await openReceiptDetails(page);
  await page.getByText("Detailed evidence", { exact: true }).click();
}
