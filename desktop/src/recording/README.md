# What Bao records for each step

[Trace view](../../../docs/trace-view.md) shows these files. This page holds what the code cannot show.

`RunFiles` knows where each file of a run is, and reads and writes them. `StepRecords` gathers what one step's file needs while the run goes on: its requests, page reads, target, console and errors.

## Requests, `step-har.ts`

- Bao keeps every HAR 1.2 field as agent-browser or Playwright wrote it, with one change. agent-browser writes `_resourceType` as `Fetch` and `XHR`. Chrome DevTools expects `fetch` and `xhr`, and its Fetch/XHR filter shows nothing otherwise.
- A request belongs to the latest step that had started. One from before every step goes to the first. One with no readable time stays in `run.har` and belongs to no step.
- Chrome's clock and the step clock can differ by a few milliseconds, so a request at a boundary can land on the step before.
- A run has two HAR files only when it moved to another route. `mergeHar` joins them and keeps the first one's creator.

## What a step holds, `step-records.ts` and `step-page.ts`

- A step's target takes its role and name from the latest snapshot, or from Chrome's accessibility tree when the agent used a selector.
- An address gets one MHTML archive. When the archive fails, the page read stays.
- `dom` is `DOMSnapshot.captureSnapshot` without computed styles. It covers shadow roots, iframes, input values and selected options.
- `ax` is the main frame's accessibility tree, read only after a step: on a large page it costs as much as the step. Bao reads it once the command has replied, so the agent does not wait for it.
- From a step's reply until its record is whole, `<stepId>.writing` sits beside its file. `RunFiles.written` waits for it to go, so the receipt, which reads from another process, does not show a step half recorded. It ignores one older than 20 s, which a killed process left.
- `layout` is `Page.getLayoutMetrics`, which holds the viewport.
- `ms` runs from connect to detach.
- File names in a `PageStateEntry` are relative to the run's folder.
