// The run receipt keeps "Detailed evidence" inside its closed Details row. Tests that read the evidence viewer open both.
import type { Page } from "playwright";

/** Opens the receipt's Details row when the receipt has one and it is closed. A receipt that failed to load has none. */
export async function openReceiptDetails(page: Page): Promise<void> {
  await page.locator("#run-evidence").waitFor({ state: "attached" });
  const details = page.locator("#receipt-details");
  if (await details.count() && !(await details.evaluate((node) => (node as HTMLDetailsElement).open))) await details.locator(":scope > summary").click();
}

/** Opens Details, then clicks "Detailed evidence", as a person would. */
export async function openEvidence(page: Page): Promise<void> {
  await openReceiptDetails(page);
  await page.getByText("Detailed evidence", { exact: true }).click();
}
