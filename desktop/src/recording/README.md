# What Bao records for each step

[Trace view](../../../docs/trace-view.md) shows these files. This page holds what the code cannot show.

## Pictures, `step-evidence.ts`

- A plain picture is a PNG of the page as Chrome draws it. A visual one is a JPEG of the viewport, with its size in CSS pixels, for a card.
- A card shows the viewport about 480 CSS pixels wide, so 2 device pixels per CSS pixel is enough for sharp text on a 2x screen. A picture over the card reader's limit drops to CSS-pixel size, then to a lower quality.
- A window behind other apps can match no `:focus`. `readElement` then uses the page's focused element.
- An element with a generic role and no name comes back as undefined, because there is nothing to name.

## Requests, console and errors, `step-har.ts`

- Bao keeps every HAR 1.2 field as agent-browser or Playwright wrote it, with one change. agent-browser writes `_resourceType` as `Fetch` and `XHR`. Chrome DevTools expects `fetch` and `xhr`, and its Fetch/XHR filter shows nothing otherwise.
- A request belongs to the latest step that had started. One from before every step goes to the first. One with no readable time stays in `run.har` and belongs to no step.
- Chrome's clock and the step clock can differ by a few milliseconds, so a request at a boundary can land on the step before.
- A run has two HAR files only when it moved to another route. `mergeHar` joins them and keeps the first one's creator.
- `console` and `errors` are what one `batch --json` returned at the step's end. agent-browser 0.41.0 ignores `errors --clear`.
- A step's target takes its role and name from the latest snapshot, or from Chrome's accessibility tree when the agent used a selector.

## Page reads, `step-page.ts`

- `dom` is `DOMSnapshot.captureSnapshot` without computed styles. It covers shadow roots, iframes, input values and selected options.
- `ax` is the main frame's accessibility tree, read only after a step: on a large page it costs as much as the step.
- `layout` is `Page.getLayoutMetrics`, which holds the viewport.
- `ms` runs from connect to detach.
- An address gets one MHTML archive. When the archive fails, the page read stays.
- File names in a `PageStateEntry` are relative to the run's folder.
