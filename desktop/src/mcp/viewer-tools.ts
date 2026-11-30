import type { Library } from "../v1/store";
import { inspectMcpRunView, openBrowserCard, openBrowserPicture, openStepThumbnails, VIEWER_ID_PATTERN } from "./run-view";
import { VIEWER_URI } from "./viewer";

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const page = { type: "integer", minimum: 0, maximum: 1_000_000 };
const id = { type: "string", pattern: VIEWER_ID_PATTERN, maxLength: 128 };
const appOnly = { ui: { resourceUri: VIEWER_URI, visibility: ["app"] } };

export const LIST_RUNS_TOOL = {
  name: "list_runs", description: "Show read-only Bao run history on this Mac, five recently updated records per page, each with its id, name, status, step count, and the site hosts it was on. Before you start a browser task, call list_runs with query to look for a past run of the same task, then read the closest one with get_run. Includes a text fallback. Does not run or approve anything.",
  inputSchema: { type: "object", properties: { offset: page,
    query: { type: "string", maxLength: 200, description: "Words to look for, such as \"google maps list\" or a site host such as \"maps.google.com\". A run matches when every word appears, ignoring case, in its task name, the user's own messages on it, or a host it was on." } },
  additionalProperties: false },
  annotations,
};

export const VIEWER_TOOLS = [
  {
    name: "inspect_run", description: "Read a bounded run receipt and its workflow steps, twenty steps a page, oldest or newest first. No pictures, raw snapshots, inputs, or resume tokens.",
    inputSchema: { type: "object", properties: { run_id: id, step_offset: page, step_order: { type: "string", enum: ["oldest", "newest"] } }, required: ["run_id"], additionalProperties: false },
    annotations, _meta: appOnly,
  },
  {
    name: "open_step_thumbnails", description: "Read small JPEG thumbnails of up to twenty steps' pictures for the step list, in app-only metadata.",
    inputSchema: { type: "object", properties: { run_id: id, step_ids: { type: "array", items: id, maxItems: 20 } }, required: ["run_id", "step_ids"], additionalProperties: false },
    annotations, _meta: appOnly,
  },
  {
    name: "open_browser_picture", description: "Read the browser card's stored before or after picture after the app mounts. At most one picture of at most 2 MiB, in app-only metadata.",
    inputSchema: { type: "object", properties: { run_id: id, step_id: id, phase: { type: "string", enum: ["before", "after"] } }, required: ["run_id", "step_id", "phase"], additionalProperties: false },
    annotations, _meta: appOnly,
  },
  {
    name: "open_browser_card", description: "Read one browser card after the app mounts: a step's sentence, page pictures, and target box for run_id and step_id, or the finished-run card for run_id alone. Pictures go to the host app in app-only metadata, at most two of at most 2 MiB each.",
    inputSchema: { type: "object", properties: { run_id: id, step_id: id }, required: ["run_id"], additionalProperties: false },
    annotations, _meta: appOnly,
  },
];

export function isViewerTool(name: string): boolean {
  return VIEWER_TOOLS.some((tool) => tool.name === name);
}

/** The one viewer read that is not synchronous: it resizes pictures. */
export async function stepThumbnailsTool(library: Library, args: Record<string, unknown>) {
  const data = await openStepThumbnails(library, args);
  return {
    content: [{ type: "text", text: `${data.thumbnails.length} step thumbnails opened for ${data.runId}. Thumbnails go to the host app, not the model-visible result.` }],
    _meta: { baoThumbnails: data }, isError: false,
  };
}

export function callViewerTool(library: Library, name: string, args: Record<string, unknown>) {
  if (name === "open_browser_card") {
    const { card, pictures } = openBrowserCard(library, args);
    return { content: [{ type: "text", text: card.caption }], _meta: { baoToolCard: card, baoCardPictures: pictures }, isError: false };
  }
  if (name === "open_browser_picture") {
    const data = openBrowserPicture(library, args);
    return {
      content: [{ type: "text", text: `${data.pictures.length} step pictures opened for ${data.runId}/${data.stepId}. Pictures go to the host app, not the model-visible result. Missing, linked, invalid, or oversized pictures are unavailable.` }],
      _meta: { baoPictures: data }, isError: false,
    };
  }
  const data = inspectMcpRunView(library, args);
  return { content: [{ type: "text", text: JSON.stringify(data) }], _meta: { baoViewer: data }, isError: false };
}
