# The window's pages

[Bao desktop app](../../../../docs/v1.md#install-and-run) covers what Runs, the receipt and Settings show, and [Trace view](../../../../docs/trace-view.md) covers `/trace`. This page holds what the code cannot show.

## Redraws, `client.ts`

- A state poll redraws the window only when `drawnKey` changed. Put in it whatever a screen draws from the state. Step selection stays out, because the run viewer owns it.
- An open receipt is not rebuilt by a redraw. `loadRun` replaces the receipt or the evidence viewer, whichever changed.
- A redraw puts focus back on a Settings control by its id, so every Settings control that takes focus needs an id.
- WebKit scrolls the pane to the top when a redraw replaces it while `#main` holds focus. `render` puts the scroll back.
- The agent rows and saved logins redraw only when they changed, so a control in Settings keeps focus. After a check or an import, `loadSaved(true)` redraws even with the same list, because something else on the Logins screen changed.
- A ready release stays ready when a later check fails. The Updates row then shows both the release and that check's error.
- The tour's draft task and copy note live outside the page, so a redraw keeps them.
- An open step section shows its last copy at once and reads the record again, because a live run can still rewrite it.
- A receipt that could not load has no Details row, so the evidence viewer follows the error.
- `localStorage` can throw in a private window, so the theme is read and saved inside `try`.

## Focus and clicks

- `render` only draws. One listener on the document sends each click to its action through the `presses` table, so a redraw does not bind them again. The buttons under Connect desktop apps are the exception: `desktop-mcp-view.ts` binds its own. A selector names the part of the page it means, because `#app` also carries `data-tour`.
- A new tour page moves focus to its title, so a screen reader reads it.
- A busy Update or Check for updates button gets `aria-disabled`, not `disabled`, so it keeps keyboard focus. Its click handler ignores the click.
- Closing a dialog gives focus back to the control that opened it, sometimes only in the close event's animation frame. `holdPaletteFocus` holds the command list's input through that frame.
- A click on a dialog's backdrop lands on the dialog itself.

## The welcome tour, `welcome-tour.ts`

- To add a page, add an entry to `welcomeTourPages`. The window walks the list in order.
- `shown` leaves a page out where it does not apply, such as Mac permissions on Linux. While `ready` is false the main button is off, and `locked` says why.
- The tour opens by itself only on a Library with no runs that never finished or skipped it.
- Every page fits [the size Bao's window takes for the tour](../../../../docs/mac-build.md#launch) with no scrolling. A taller page scrolls above the buttons, which stay put.
- `chrome` is undefined when Chrome has no data folder, because there is nothing to allow yet.

## Agent rows, `agents-view.ts`

- `MARKS` holds each agent's own logo as one path on a 24 by 24 grid, from [`@lobehub/icons-static-svg`](https://github.com/lobehub/lobe-icons) 1.107.0 (MIT): `claudecode`, `openai`, `claude` and `cursor`. The logos belong to Anthropic, OpenAI and Cursor. Bao shows each one only to name the agent it connects to.
- Codex and ChatGPT share a row, so that row shows OpenAI's logo.
- An agent that is not on this Mac keeps its own icon, greyed.

## The receipt, `receipt-outline.ts` and `views.ts`

- The outline says only what the record holds. A missing record stays missing.
- Step numbers count from 1.
- `views.ts` uses no network and no DOM.
- `esc` rewrites loopback addresses for people: Fixture, a path, or "the fixture". Use `htmlEsc` for a value that must stay exact, such as a form field or a control's key.
- Each file is listed once, where it first appears, with the facts of its last record. A page saved twice shows its last step, and a file the agent named at the end shows the size Bao read then.
- A screenshot whose command names no path lands in agent-browser's temp folder. The receipt leaves it out, because the agent did not choose that place.
- Bao's own copy of a screenshot opens full size. On another Mac it is the only picture of the file.
- A run that changed pages and saved no files leads with the agent's list. The missing files get one quiet line after it.
- `past` is null when the agent named a past run that Bao cannot read now, and undefined when it named none.
- The past run's time is the clock alone. "From 6 min ago · Nov 30 at 8:55 PM" reads as two times.
- A download's address loses its query, which on a signed link runs to many lines. The run file keeps the whole URL.
- Sizes use decimal units, as Finder does: a KB is 1,000 bytes.
- File rows are `div`s, because the step list's styles reach every nested `li`.
- On Linux the window is Chrome in app mode, which uses the page's title as the window's title.
- The Logins screen never shows a cookie value.

## The step player, `receipt-player.ts`

- The player reads each step's picture and note from its row in the step list.
- `follow` scrolls the list itself. `scrollIntoView` would move the receipt under the reader.
- A press in the list stops it following the player, since the reader is looking for a step. If the press was on a row, the click then picks that step and following starts again.
- The proof picture above pushes the player down when it loads, so the player waits for it before it checks whether the reader can see the stage.
- `started` keeps a redraw from starting the player by itself a second time.

## The trace view, `trace-view.ts` and `trace-client.ts`

- An archive is laid out at the width the page had when Bao read it, then scaled down to fit the pane.
- A step opens on Before when it has a picture with the target's box, else on whichever side has something to show.
