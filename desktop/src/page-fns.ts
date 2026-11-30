// Page-side helpers. Passed to Playwright addInitScript / evaluate, so they must
// close over nothing from Node. This is a spike ranker: testid, id, visible text,
// css. It is not the extension's getSelectors (no anchors, no shadow path).

export interface RankedSelector {
  type: "testid" | "aria" | "text" | "id" | "css" | "shadowpath" | "ax";
  value: string;
  score: number;
}
