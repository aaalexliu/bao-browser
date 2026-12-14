import { baoUserHome, resolveLibraryIdentity, tildePath, type LibraryIdentity } from "../home";
import { getRun } from "./catalog";
import { frameRpc, takeRpcChunk } from "./frame";
import { Library, type RunPlan, type StoredRun } from "../v1/store";
import { AGENT_BROWSER_COMMANDS, AgentBrowserProxy, otherTaskClosed, type CallNotices, type CommandReply } from "../engines/agent-browser-proxy";
import { noteStepOutput, type RecordedAgentBrowserCommand } from "../engines/agent-browser-record";
import { fileFacts, fullPath } from "../engines/agent-browser-files";
import { BROWSER_CHOICES, BROWSER_CHOICE_DESCRIPTION, PROFILE_DESCRIPTION, browserChoice } from "../browser-choice";
import { supportsViewer, UI_EXTENSION, VIEWER_MIME, VIEWER_RESOURCE, VIEWER_URI, viewerResource } from "./viewer";
import { callViewerTool, isViewerTool, LIST_RUNS_TOOL, stepThumbnailsTool, VIEWER_TOOLS } from "./viewer-tools";
import { finishCardFor, inspectRunView, listRunViews } from "./run-view";
import { outputTokens } from "./output-tokens";
import { batchItemBlocks, batchToolResult, browserToolResult, runCardId, finishToolResult, pageShotLine, profileQuestionResult, runLine, scrollMeasureLine, stepSentence, textToolResult, type BatchRan } from "./tool-card";
import { parseBatch, readsPage, type BatchCommand } from "../engines/agent-browser-batch";
import { handedBack, ownerOutcome } from "../engines/agent-browser-describe";
import { ChromeFolderDenied } from "../chrome-access";
import { ChromeProfileQuestion } from "../profiles/browser-pick";
import { createMcpVersionCheck, McpVersionError, MCP_UPDATE_POLL_MS, MCP_UPDATED_EXIT } from "./version";
import { baoVersion } from "../app/host/bundle";

interface Rpc {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown>; capabilities?: unknown; uri?: string };
}

const CATALOG_TOOLS = [
  {
    name: "get_run",
    description: "Read one run by run id, including its current status. A bot check or a session that expired is needs_human, with the reason. It returns the task name, the user's prompts, and totals (durationMs, steps, outputTokens: the tokens of text Bao returned to the agent), then the steps 50 a page from step_offset: each step's number, sentence, command and args, page address, status, durationMs, error, the agent's why, and outputTokens. nextStepOffset names the next page, or is null. Read every page of a past run of the same task before you start, and look for steps to skip, such as repeated full page reads, and for the commands that worked.",
    inputSchema: { type: "object", properties: { run_id: { type: "string" }, step_offset: { type: "integer", minimum: 0, description: "The first step to list, from 0. Pass the nextStepOffset of the page before." } }, required: ["run_id"] },
  },
  LIST_RUNS_TOOL,
] as const;

const RUN_SCOPE = "While a session is open, every command except a new open needs run_id, the run id from this chat's latest agent_browser result. Any command other than open that names another run, or names none, changes nothing and does not name the open run. Pass run_id on open when continuing your own task. An open with no run_id starts a new task and ends any other open task. An open that names a run a newer task ended does not start a new task and does not touch the open session. An open with a stale run id that is not a run a newer task ended still ends the open run and starts a new task. An open that names this run keeps this task and its wait open. Only wait_for_owner continues a wait.";

const PROMPTS_DESCRIPTION = "The user's own messages for this task, oldest first, each copied verbatim, word for word, from the chat. Not a summary and not your rewording. Omit it when you do not have the user's messages. Bao stores the list on the run; a later list replaces it.";
const PROMPTS_SCHEMA = { type: "array", items: { type: "string", minLength: 1, maxLength: 4000 }, maxItems: 20 } as const;

// Claude Code, which Claude Desktop runs, shows the model only the first 4096 characters of INSTRUCTIONS and of each
// tool description, and sends inputSchema whole. Keep each under that, most needed text first; put per-field detail
// in the field's description.
const AGENT_BROWSER_TOOL = {
  name: "agent_browser",
  description: "Run one agent-browser command with its native args, or several with command=batch. Start each task with start_task, not open, and send the run_id it returns on every call; use open with run_id only to go to another page in the same task. Use args as an argv array, such as command=fill args=[\"@e1\",\"hello\"] or command=tab args=[\"list\"]. Each call costs a model turn, so batch the steps you can name: command=batch args=[\"--bail\", \"fill #q 'Lungi 1136 First Avenue'\", \"wait --text Lungi\", \"find role button click --name 'Add note'\", \"fill :focus 'Great dosa'\"]. Each arg is one command line, quoted as in a shell; Bao runs and records each as its own step and returns each one's sentence and output in order. --bail stops at the first failed command; else only reads run after it. A sign-in, check, or owner takeover also stops the batch. A batch holds at most 20 commands, not batch, wait_for_owner, or close, and takes only args, run_id, and why. On a task that repeats steps for several items, send the whole loop for two or three items in one batch, acting with find by role and part of the name, not refs. While you learn a page, end a batch with snapshot -i to see where it led. A plain snapshot returns the whole page tree, often 5,000 to 20,000 characters. Pass find on snapshot to get only the matching lines with their refs, such as command=snapshot find={\"text\":\"Sign in\",\"role\":\"button\"}, or diff=true after an action to get only what changed. Native snapshot flags such as -i (interactive elements only) and -s <css selector> also narrow it. find acts on an element by role and name, label, placeholder, or text without a snapshot, such as command=find args=[\"role\",\"button\",\"click\",\"--name\",\"Add note\"]; --name, label, and text match part of the text, ignoring case, unless --exact. find does not wait, so put a wait --text first when the element appears after the step before. wait waits for text (--text), an element, an address (--url), a load state (--load), a page expression (--fn), or milliseconds; use it, not a screenshot or snapshot, to wait for a page change. get reads an element's text, value, or attribute, or the page title or address. eval runs one page expression and returns its value. type clicks a field and presses each key, such as command=type args=[\"#amount\",\"312.46\"], for a field that reads keystrokes, such as an amount mask fill gets wrong. wait --download, get cdp-url, and eval --stdin are refused. upload: command=upload args=[\"<selector>\", \"<file>\", ...], aimed at the upload button, its label, or the file input; a file is an absolute path, a ~/ path, or the name of a file this run downloaded. download: command=download args=[\"<selector>\", \"<file name>\"] with a plain name such as statement-2026-10.pdf; the result names the saved path. No macOS file panel opens. The owner can click the task tab to take control and clicks Done to hand it back; meanwhile actions wait, then do not run, and say to take a fresh snapshot. When sign-in or a human check halts a command, keep this session open and call command=wait_for_owner args=[\"60000\"] (at most 120000) with that run_id; repeat it while the result says waiting. When a browser=bao session stops at a sign-in or check, Bao first moves the session by itself to the owner's running Chrome over remote debugging on the same Chrome profile and says so; take a fresh snapshot. Do not ask the owner to sign in, enter a code, or clear a check before Bao has tried Running Chrome. When that move fails, and when a copy stops, halted and waiting results give the exact calls to fall back to browser=current on the same Chrome profile. Stay in the task tab, which shares the owner's sign-ins; a tab your click, open, download, tab new, or press opens becomes the current tab, and a tab command on a tab the owner opened is refused. A native daemon restart returns to the task tab but loses refs; take a fresh snapshot. browser, profile, profile_reason, task, and prompts go only on the first open, as on start_task. Optional why is one sentence on why this step. End each task with finish_task, not close.",
  inputSchema: {
    type: "object", properties: {
      command: { type: "string", enum: AGENT_BROWSER_COMMANDS },
      args: { type: "array", items: { type: "string" }, default: [] },
      browser: { type: "string", enum: BROWSER_CHOICES, description: "On first open. " + BROWSER_CHOICE_DESCRIPTION +
        " For browser=copy, open loads in Bao's own tab and returns the native tab list, including restored tabs; switch to a signed-in restored tab with tab <id> only when the task needs that tab. Bao-profile sessions also return the native tab list. close deletes a copy; the Bao profile stays." },
      profile: { type: "string", description: PROFILE_DESCRIPTION },
      profile_reason: { type: "string", description: "On the first open that names profile: a short reason that folder was chosen, such as which profile has cookies for the site or which open tabs matched the task. Bao stores it on the run with the folder, at most 200 characters. Omit it when you did not name a profile." },
      why: { type: "string", description: "Optional. One sentence on why this step, at most 500 characters. Bao stores it on the step. Omit it when you have no reason." },
      task: { type: "string", description: "Only on open. A short name for the task you are doing, such as \"Download the October statement\". Bao stores it on the run as its name from this call on. finish_task's task replaces it." },
      prompts: { ...PROMPTS_SCHEMA, description: "Only on open. " + PROMPTS_DESCRIPTION },
      find: { type: "object", description: "Only on snapshot. Return only the lines whose accessible name or value contains text (case-insensitive) and whose role is role, each with its ref, the lines that hold it, and everything inside it. Give text, role, or both.",
        properties: { text: { type: "string" }, role: { type: "string", description: "An accessibility role as the snapshot prints it, such as button, link, textbox, heading, or dialog." } }, additionalProperties: false },
      run_id: { type: "string", description: RUN_SCOPE },
      diff: { type: "boolean", description: "Only on snapshot. Return only the lines added (+) or removed (-) since the last snapshot with the same args in this session, with the lines that hold them. The first such snapshot returns the full tree. When most of the page changed, the changed part is too large to compare, or the changed lines are longer than the full tree, the result is the full tree and says why. A few changed lines on a tiny page stay a diff." },
    }, required: ["command"], additionalProperties: false,
  },
} as const;

const FINISH_TASK_TOOL = {
  name: "finish_task",
  description: "Finish the current Bao browser task before your final reply, whether it succeeded, failed, or was cancelled. Use this, not agent_browser close, to end a task. Send back as run_id the run id this chat's latest agent_browser result names. If the browser session is already fully removed, or run_id is not Bao's open session, this returns no_session and leaves every run unchanged. Supply passed or failed and a short reason based on what you verified. Optional task is a short name for the run, such as the request you carried out. Omit task when you have no task name. Optional done lists what the task did, one short item per thing, such as each subscription cancelled; Bao shows the list on the finished card. Omit done when there is no list to report. Optional prompts lists the user's own messages for this task, copied verbatim, word for word, not a summary; they replace the list an open gave. Omit prompts when you do not have the user's messages. Optional files lists the full path of each file the task made, including files made outside Bao; Bao records each one's size and SHA-256 on the run. This finalizes the Library run and closes the browser session while keeping this MCP client available for the next task. Keep window open after agent finishes in Bao Settings leaves an owned window open but still ends recording. For current Chrome, only Bao-created task tabs close; the owner's tabs and Chrome stay open. Do not finish during wait_for_owner, sign-in handoffs, or a pending owner confirmation. MCP has no conversation-turn-end event, so a final chat reply alone cannot end the task. Client disconnect also finalizes any open run. The result the model reads is a short receipt: the outcome sentence, run id, status, link, and browser lines, not each step's native output. Call get_run with the returned run_id to read the saved receipt.",
  inputSchema: {
    type: "object", properties: {
      outcome: { type: "string", enum: ["passed", "failed"] },
      reason: { type: "string", minLength: 1 },
      run_id: { type: "string", description: "The run id this chat's latest agent_browser result names. Required while a browser session is open." },
      task: { type: "string", description: "Short name for this run. Omit it when you have no task name." },
      prompts: { ...PROMPTS_SCHEMA, description: PROMPTS_DESCRIPTION },
      done: { type: "array", items: { type: "string", minLength: 1, maxLength: 200 }, maxItems: 50,
        description: "What the task did, one short item per thing, such as each subscription cancelled. Omit it when there is no list." },
      files: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 50,
        description: "The full path of each file the task made, starting with / or ~/, including files made outside Bao. Omit it when the task made no files." },
    }, required: ["outcome", "reason"], additionalProperties: false,
  },
} as const;

const START_TASK_TOOL = {
  name: "start_task",
  description: "Start a Bao browser task: open url in a new task tab and start the run. Call it first for every browser task, instead of agent_browser open. It ends any other open task. It is agent_browser command=open with no run_id: browser, profile, profile_reason, task, prompts, and why mean the same, and the result is the same, including the Chrome profile question when Chrome has several profiles and none is named; retry start_task with profile then. The result names the run id: send it as run_id on every later agent_browser call and on finish_task. In MCP Apps hosts the result shows the run's one card, which reads the run every few seconds and shows the newest step's sentence and page picture, the owner's ask during a sign-in or check, and Passed or Failed when the run ends; agent_browser calls draw no card. When you read a past run of the same task with get_run, send past_run_id and changes: what you will do differently from it, each a one-line summary, a longer detail, and the past run's step numbers it is about. Bao checks the run and the step numbers before it opens anything, and stores the changes on this run.",
  inputSchema: {
    type: "object", properties: {
      url: { type: "string", minLength: 1, description: "The page to open, as for agent_browser open." },
      browser: AGENT_BROWSER_TOOL.inputSchema.properties.browser,
      profile: AGENT_BROWSER_TOOL.inputSchema.properties.profile,
      profile_reason: AGENT_BROWSER_TOOL.inputSchema.properties.profile_reason,
      task: { type: "string", description: "A short name for the task you are doing, such as \"Download the October statement\". Bao stores it on the run as its name and the card shows it. finish_task's task replaces it." },
      prompts: { ...PROMPTS_SCHEMA, description: PROMPTS_DESCRIPTION },
      why: AGENT_BROWSER_TOOL.inputSchema.properties.why,
      past_run_id: { type: "string", description: "The run id of the past run of the same task you read with get_run. Send it with changes." },
      changes: { type: "array", minItems: 1, maxItems: 20, description: "What you will do differently from the past run, one change per item. Bao shows them near the top of this run's receipt, beside the time, steps, and tool output of both runs.",
        items: { type: "object", properties: {
          summary: { type: "string", minLength: 1, maxLength: 200, description: "One line, such as \"Skip the 120 page reads; go straight to Add a place\"." },
          detail: { type: "string", minLength: 1, maxLength: 2000, description: "What the past run did, what you will do instead, and why." },
          steps: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, maxItems: 100, description: "The past run's step numbers this change is about, as get_run numbers them." },
        }, required: ["summary", "detail", "steps"], additionalProperties: false } },
    }, required: ["url"], additionalProperties: false,
  },
} as const;

export const TOOLS = [...CATALOG_TOOLS, START_TASK_TOOL, AGENT_BROWSER_TOOL, FINISH_TASK_TOOL];

export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

export const INSTRUCTIONS = [
  "Bao drives Chrome for browser tasks and records each step in Bao's Library Runs. For every browser task:",
  "1. Call list_runs with query (words from the task, or the site's host) to look for a past run of the same task. When one matches, read all its steps with get_run, page by page, and do the task with fewer steps and shorter results than it took.",
  "2. Call start_task with the url. It opens a task tab, starts the run, and returns the run id. In MCP Apps hosts it shows the run's one card, which follows every step; agent_browser draws no card.",
  "3. Drive the page with agent_browser, sending that run_id on every call. Its description says how to batch steps and keep results short. Each result starts with one sentence of what the step did, then the exact native output. When a result says the browser now belongs to another task, stop and report to the owner.",
  "4. Before your final reply, call finish_task with outcome=passed or failed, a short reason based on what you checked, and the run_id, also when the task failed or was cancelled. A final chat reply alone does not end the task: MCP has no turn-end event.",
  "Sign-in and checks: a result that says halted means the owner must act. Do not end your turn or restart: call agent_browser command=wait_for_owner args=[\"60000\"] with the run_id it names, and repeat while the result says waiting. On ready, take a fresh snapshot and continue in the same session. Once a result says recording, the wait is over. On closed, report the returned session-ended instruction. Bao ends a sign-in or check wait when no wait_for_owner call continues it for 30 minutes. Do not call finish_task during an owner wait, sign-in, or confirmation.",
  "Browsers: without browser, open uses the owner's own running Chrome (browser=current) in a new task tab that shares his sign-ins; browser=current drives the owner's own running Chrome over remote debugging through Bao's Device Control and Data Access grant. browser=bao uses Bao's lasting agent profile, and browser=copy a fresh copy of a Chrome profile. Name the Chrome profile folder with profile on the first open. With several profiles and none named, open opens nothing and lists them: pick one yourself, ask the person only if no profile fits, and retry with profile and a short profile_reason. When the owner wants work done on a page he has open, open that page's URL in your task tab (it shares his sign-ins). Later calls inherit the browser choice; close before changing browser. If Bao's task tab was closed, or the owner's Chrome connection ended, start a new session with open and an explicit browser. No browser choice needs a running Bao app. finish_task, close, and agent exit close only Bao's own task tabs, never the owner's Chrome.",
  "When a result says macOS blocked an app from reading Chrome's data and names a Files & Folders switch, report that sentence; Bao opened that Settings pane. When it names only the blocked app, report that sentence and do not ask the owner to turn on a switch.",
  "When asked to show a session, use get_run with its run id. Use Bao's tools to find and read runs, not filesystem browsing. Catalog replies name library.active, the one Library list_runs and get_run read; library.inactive lists other roots with data, and Bao does not use or search those roots.",
  "Bao records commands, native results, and page pictures without redaction, and does not block final clicks.",
].join("\n");

interface Context {
  checkVersion(): Promise<void>;
  canStopForUpdate(currentRequest?: boolean): boolean;
  /** Ends this server so bao mcp (desktop/src/mcp/relay.ts) starts the new build; requests left unanswered go to it. */
  stopForUpdate(): void;
  library: Library;
  identity: LibraryIdentity;
  proxy: AgentBrowserProxy;
  ui: boolean;
}

/** The tool server, `bao mcp-worker`. bao mcp runs it and holds the agent app's connection. */
export async function mcpMain(args: readonly string[] = []): Promise<void> {
  const { settleDebugSwitch } = await import("../cdp-live/chrome-hold");
  await settleDebugSwitch();
  const env = { ...process.env };
  const identity = resolveLibraryIdentity(args);
  const home = identity.active.path;
  process.env.BAO_HOME = home;
  let ending = false;
  // Once set, this server reads nothing more: bao mcp resends what it has not answered to the new build.
  let updating = false;
  const library = new Library(home);
  const proxy = new AgentBrowserProxy({ home, sourceRoot: env.BAO_AGENT_BROWSER_PROFILE_ROOT, settingsProfile: () => library.settings().chromeProfile,
    extensionRoute: () => library.settings().runningChromeExtension === true,
    keepOpen: () => library.settings().keepAgentBrowserOpen === true });
  let pending = 0;
  const ctx: Context = { library, identity, proxy, ui: false, checkVersion: createMcpVersionCheck(__filename),
    canStopForUpdate: (currentRequest = false) => pending === (currentRequest ? 1 : 0) && !proxy.hasSession(),
    stopForUpdate: () => stopForUpdate() };
  let buf = Buffer.alloc(0);
  let chain = Promise.resolve();
  process.stdin.on("data", (chunk: Buffer) => {
    if (updating) return;
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const next = takeRpcChunk(buf, null);
      if (!next) return;
      buf = Buffer.from(next.rest);
      let msg: Rpc;
      try { msg = JSON.parse(next.body) as Rpc; }
      catch (err) {
        process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
        continue;
      }
      let releaseClose: (() => void) | undefined;
      if (msg?.method === "tools/call" && msg.params?.name === "agent_browser" && msg.params.arguments?.command === "close") {
        try {
          const { args = [] } = msg.params.arguments;
          releaseClose = ctx.proxy.queueClose(args, msg.params.arguments.run_id);
          if (ending) void ctx.proxy.end(true).catch((error: unknown) => {
            process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          });
        } catch {}
      }
      pending++;
      chain = chain.then(() => handle(msg, ctx)).catch((err: unknown) => {
        process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      }).finally(() => {
        releaseClose?.();
        pending--;
      });
    }
  });
  // End proxy ownership immediately; queued catalog work can outlast cleanup.
  // After stdin closes, catalog work finishes and saves with no cap.
  // SIGTERM, SIGINT, and SIGHUP cap that wait at 15 s, even mid-run.
  const end = (code = 0): void => {
    if (ending) return;
    ending = true;
    clearInterval(versionPoll);
    const proxyEnd = ctx.proxy.end();
    void Promise.all([proxyEnd, chain])
      .catch((error: unknown) => process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`))
      .finally(async () => {
        try { await ctx.proxy.end(); }
        catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); }
        finally { process.exit(code); }
      });
  };
  const stop = (): void => {
    setTimeout(() => process.exit(0), 15_000).unref();
    end();
  };
  const stopForUpdate = (): void => {
    updating = true;
    setTimeout(() => process.exit(MCP_UPDATED_EXIT), 15_000).unref();
    end(MCP_UPDATED_EXIT);
  };
  const versionPoll = setInterval(() => {
    void ctx.checkVersion().catch((error: unknown) => {
      if (error instanceof McpVersionError && ctx.canStopForUpdate()) {
        process.stderr.write(`${error.message}\n`);
        stopForUpdate();
      }
    });
  }, MCP_UPDATE_POLL_MS);
  versionPoll.unref();
  process.stdin.on("end", end);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.on("SIGHUP", stop);
  await new Promise(() => {});
}

async function handle(msg: Rpc, ctx: Context): Promise<void> {
  if (msg.method === "initialize") {
    ctx.ui = supportsViewer(msg.params?.capabilities);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: ctx.ui ? { tools: { listChanged: true }, resources: {}, extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } } : { tools: { listChanged: true } },
        serverInfo: { name: "bao", version: baoVersion(__filename) },
        instructions: INSTRUCTIONS,
      },
    });
    return;
  }
  if (msg.method === "notifications/initialized") return;
  if ((msg.method === "tools/list" || msg.method === "tools/call") &&
      !(msg.method === "tools/call" && (msg.params?.name === "finish_task" || msg.params?.name === "agent_browser" && msg.params.arguments?.command === "close"))) {
    try { await ctx.checkVersion(); }
    catch (error) {
      if (!(error instanceof McpVersionError)) {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
        return;
      }
      if (ctx.canStopForUpdate(true)) {
        // No reply: bao mcp sends this request to the new build.
        process.stderr.write(`${error.message}\n`);
        ctx.stopForUpdate();
        return;
      }
    }
  }
  if (msg.method === "tools/list") {
    const listed = TOOLS;
    const tools = ctx.ui ? [
      // start_task's card follows the whole run, so agent_browser declares none and Claude shows its calls as plain tool calls.
      ...listed.map((tool) => ({ ...tool, _meta: { ui: { visibility: tool.name === "list_runs" ? ["model", "app"] : ["model"], ...(["get_run", "list_runs", "start_task", "finish_task"].includes(tool.name) ? { resourceUri: VIEWER_URI } : {}) } } })),
      ...VIEWER_TOOLS,
    ] : listed;
    send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
    return;
  }
  if (ctx.ui && msg.method === "resources/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { resources: [VIEWER_RESOURCE] } });
    return;
  }
  if (ctx.ui && msg.method === "resources/read") {
    if (msg.params?.uri !== VIEWER_URI) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "resource not found" } });
    else send({ jsonrpc: "2.0", id: msg.id, result: viewerResource() });
    return;
  }
  if (msg.method === "tools/call") {
    const name = msg.params?.name || "";
    const args = msg.params?.arguments || {};
    try {
      let result;
      if (ctx.ui && name === "open_step_thumbnails") result = await stepThumbnailsTool(ctx.library, args);
      else if (ctx.ui && isViewerTool(name)) result = callViewerTool(ctx.library, name, args);
      else if (name === "agent_browser") result = (await proxyTool(args, ctx)).result;
      else if (name === "start_task") {
        if (typeof args.url !== "string" || !args.url.trim()) throw new Error("start_task requires url, the page to open");
        const { browser, profile, profile_reason, task, prompts, why } = args;
        const plan = planArg(ctx.library, args.past_run_id, args.changes);
        const { result: opened, reply } = await proxyTool({ command: "open", args: [args.url.trim()], browser, profile, profile_reason, task, prompts, why }, ctx, "run");
        // An open that failed to start a session, or asked which Chrome profile, leaves no run to hold the plan; the retry sends it again.
        const opening = reply?.evidence;
        if (plan && opening?.step.native.command === "open") ctx.proxy.notePlan(opening.runId, plan);
        // A host that forwards _meta draws the run card at once; Claude Desktop drops it, and the app reads the run by the id in content.
        const runId = ctx.ui ? runCardId(opened.content) : undefined;
        let view;
        try { view = typeof runId === "string" ? inspectRunView(ctx.library, { run_id: runId }) : undefined; }
        catch { view = undefined; }
        result = view ? { ...opened, _meta: { baoViewer: view } } : opened;
      }
      else if (name === "finish_task") {
        if ((args.outcome !== "passed" && args.outcome !== "failed") || typeof args.reason !== "string" || !args.reason.trim()) {
          throw new Error("finish_task requires outcome passed or failed and a non-empty reason");
        }
        const task = typeof args.task === "string" ? args.task.trim() : "";
        const prompts = promptList(args.prompts, "finish_task");
        const done = doneList(args.done);
        const paths = fileList(args.files);
        if (args.run_id !== undefined && (typeof args.run_id !== "string" || !args.run_id.trim())) {
          throw new Error("finish_task run_id must be the run id this chat's latest agent_browser result names");
        }
        const files = await fileFacts(paths);
        const finished = await ctx.proxy.finishTask({ outcome: args.outcome, reason: args.reason.trim(), ...(task ? { task } : {}), ...(prompts.length ? { prompts } : {}), ...(done.length ? { done } : {}), ...(files.length ? { files } : {}) },
          typeof args.run_id === "string" ? args.run_id.trim() : undefined);
        const runId = finished.runId;
        const other = finished.refused?.runId;
        const closed = other && ctx.proxy.endedByNewerTask(other) ? otherTaskClosed(other) : undefined;
        const receipt = runId ? getRun(ctx.library, runId)
          : { outcome: "no_session", reason: closed ?? (other ? `Run ${other} is not Bao's open browser session, so finish_task changed nothing.` : "No browser task is open.") };
        let card;
        try { card = runId ? finishCardFor(ctx.library, runId) : undefined; }
        catch { card = undefined; }
        result = { ...finishToolResult(card, { ...receipt, endedWait: finished.endedWait }, ctx.ui, finished.pick, browserLines(finished, ctx.ui)),
          ...(ctx.ui && card ? { _meta: { baoToolCard: card } } : {}) };
      }
      else {
        const data = await callTool(ctx.library, ctx.identity, name, args);
        result = { content: [{ type: "text", text: JSON.stringify(data) }], isError: false,
          ...(ctx.ui && name === "list_runs" ? { _meta: { baoViewer: data } } : {}) };
      }
      if (ctx.ui && name === "get_run") {
        try {
          send({ jsonrpc: "2.0", id: msg.id, result: { ...result, _meta: { baoViewer: inspectRunView(ctx.library, args) } } });
        } catch {
          // A missing/oversized viewer record must not change the existing text receipt.
          send({ jsonrpc: "2.0", id: msg.id, result });
        }
      } else send({ jsonrpc: "2.0", id: msg.id, result });
    } catch (err) {
      if (err instanceof ChromeFolderDenied) err.present();
      const message = ctx.ui && (isViewerTool(name) || name === "list_runs")
        ? "Bao viewer data unavailable: invalid request, missing, linked, or oversized record. Open Bao desktop for local details."
        : err instanceof Error ? err.message : String(err);
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: CATALOG_TOOLS.some((tool) => tool.name === name)
          ? JSON.stringify(withLibrary({ error: message }, ctx.identity)) : message }], isError: true },
      });
    }
    return;
  }
  if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
}

/**
 * Runs one agent_browser call, a lone command or a batch, and stores on its steps the tokens of the text it returns. It returns
 * the result and the reply of the call's last command.
 */
async function proxyTool(args: Record<string, unknown>, ctx: Context, card: "step" | "run" = "step") {
  const call = args.command === "batch" ? await batchTool(args, ctx) : await commandTool(args, ctx, card);
  if (!call.ok) {
    // The agent reads the error's message as the call's whole result.
    await noteOutput(call.reply.evidence?.step, [{ type: "text", text: call.error instanceof Error ? call.error.message : String(call.error) }]);
    throw call.error;
  }
  const { result, reply, ran } = call;
  await noteOutput(reply?.evidence?.step ?? [...ran].reverse().find((item) => item.evidence)?.evidence?.step, result.content, ran);
  return { result, reply };
}

/**
 * Stores on each step this call recorded how many tokens of text Bao returned for it. A batch command's own part goes to its
 * step. The rest, such as a lone call's whole result or a batch's lead and run lines, goes to the call's last step. A step an
 * earlier call recorded already holds that call's count and keeps it.
 */
async function noteOutput(last: RecordedAgentBrowserCommand | undefined, content: readonly { type: string; text?: string }[], ran: readonly BatchRan[] = []) {
  if (!last || last.outputTokens !== undefined) return;
  // A count that fails leaves the step without one; the agent's call still returns.
  try {
    let rest = await outputTokens(content);
    for (const [index, item] of ran.entries()) {
      const step = item.evidence?.step;
      if (!step || step === last || step.outputTokens !== undefined) continue;
      const tokens = await outputTokens(batchItemBlocks(item, index));
      noteStepOutput(step, tokens);
      rest -= tokens;
    }
    noteStepOutput(last, rest);
  } catch (error) {
    process.stderr.write(`Bao could not count this call's output tokens: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

async function commandTool(args: Record<string, unknown>, ctx: Context, card: "step" | "run") {
  const browser = args.browser === undefined ? undefined : browserChoice(args.browser);
  const prompts = args.prompts === undefined ? undefined : promptList(args.prompts, "agent_browser");
  const outcome = await ctx.proxy.execute(args.command, args.args, { browser, visual: ctx.ui, profile: args.profile, snapshot: { find: args.find, diff: args.diff }, runId: args.run_id, profileReason: args.profile_reason, why: args.why, task: args.task, prompts });
  if (outcome.ok) return { ok: true as const, result: commandResult(args, outcome.reply, undefined, ctx, card), reply: outcome.reply, ran: [] };
  const { reply: failed, cause } = outcome;
  if (cause instanceof ChromeProfileQuestion) {
    const asked = profileQuestionResult(cause, { command: "open", ...(Array.isArray(args.args) && args.args.length ? { args: args.args } : {}), ...(browser ? { browser } : {}) }, ctx.ui);
    const ended = failed.endedWait;
    return { ok: true as const, result: ended ? { ...asked, content: [...asked.content, { type: "text" as const, text: ended }] } : asked, reply: failed, ran: [] };
  }
  if (!ctx.ui) {
    // A text-only client gets an error. It wraps the command's own error when Bao adds lines after it.
    const shot = pageShotLine(failed.evidence?.step);
    const runId = failed.refused ? undefined : failed.evidence?.runId ?? ctx.proxy.activeRunId;
    const notice = [...runId ? [runLine(runId)] : [], ...shot ? [shot] : [], ...sessionNotices(failed, ctx.ui)];
    return { ok: false as const, error: notice.length ? new Error([cause instanceof Error ? cause.message : String(cause), ...notice].join("\n"), { cause }) : cause, reply: failed };
  }
  const reply = { ...failed, results: failed.evidence?.step.native.results ?? [] };
  return { ok: true as const, result: commandResult(args, reply, cause instanceof Error ? cause.message : String(cause), ctx, card), reply, ran: [] };
}

const savedLine = (reply: CommandReply) => reply.saved ? [`Bao saved the file at ${reply.saved}.`] : [];

/**
 * The browser lines of a result. A text-only client shows the person only a few lines of each result, and its model read the
 * session's browser in full on the open, so it does not get the short line that repeats it on every later result.
 */
function browserLines(notices: CallNotices, ui: boolean): string[] {
  return ui ? notices.pick : notices.pick.filter((line) => line !== notices.shortPick);
}

/** The lines after a call's own output: an ended wait and the browser lines. */
function sessionNotices(notices: CallNotices, ui: boolean): string[] {
  return [...notices.endedWait ? [notices.endedWait] : [], ...browserLines(notices, ui)];
}

/** The result of one command the proxy just ran, in MCP Apps hosts and text-only clients. */
function commandResult(args: Record<string, unknown>, reply: CommandReply, error: string | undefined, ctx: Context, card: "step" | "run" = "step") {
  const { results, refused, evidence } = reply;
  const notice = [...savedLine(reply), ...sessionNotices(reply, ctx.ui)];
  const command = String(args.command || "");
  const facts = { args: Array.isArray(args.args) ? args.args.filter((arg): arg is string => typeof arg === "string") : [],
    owner: refused ? undefined : reply.owner, current: refused ? false : reply.current };
  const runId = refused ? refused.runId : evidence?.runId ?? ctx.proxy.activeRunId;
  if (!ctx.ui) {
    const current = args.browser === "current" ? ["Current Chrome: this drives the owner's own Chrome, not a profile copy. finish_task and close end only Bao-created task tabs and disconnect; the owner's Chrome and pre-existing tabs stay open."] : [];
    const shot = pageShotLine(evidence?.step);
    const measured = scrollMeasureLine(evidence?.step);
    return textToolResult(results, stepSentence(command, results, evidence, undefined, facts), [...measured ? [measured] : [], ...shot ? [shot] : [], ...current, ...notice], reply.pick, runId);
  }
  const result = browserToolResult(command, results, evidence, refused ? refused.runId : ctx.proxy.activeRunId, error, { ...facts, card });
  return { ...result, content: [...result.content, ...notice.map((text) => ({ type: "text" as const, text }))] };
}

const NOT_ON_BATCH = ["browser", "profile", "profile_reason", "task", "prompts", "find", "diff"] as const;

/**
 * Runs a batch's commands one by one through the same path as lone calls, so each records its own step. It stops after a thrown
 * error, a step the owner's takeover skipped, and with --bail a failed command. Without --bail, after a failed command it runs
 * only reads, so it does not act on a page the failure left. An owner wait or a refused run ends the batch with the result that
 * command alone would give, after the sentences of the commands before it.
 */
async function batchTool(args: Record<string, unknown>, ctx: Context) {
  const extra = NOT_ON_BATCH.find((key) => args[key] !== undefined);
  if (extra) throw new Error(`${extra} is not accepted on batch; batch takes args, run_id, and why. Start the task with start_task.`);
  if (!Array.isArray(args.args) || !args.args.every((arg): arg is string => typeof arg === "string")) throw new Error("agent-browser args must be an array of strings");
  const batch = parseBatch(args.args);
  const ran: BatchRan[] = [];
  const saved: string[] = [];
  const notRun: string[] = [];
  let stopped = false;
  let failedBefore = false;
  let reply: CommandReply | undefined;
  const line = (item: BatchCommand) => [item.command, ...item.args].join(" ");
  for (const [index, inner] of batch.commands.entries()) {
    if (failedBefore && !readsPage(inner)) {
      notRun.push(line(inner));
      continue;
    }
    let error: string | undefined;
    const outcome = await ctx.proxy.execute(inner.command, inner.args, { visual: ctx.ui, runId: args.run_id, why: args.why });
    if (outcome.ok) reply = outcome.reply;
    else {
      // A batch whose first command fails gives the client that command's error.
      if (!ran.length) return { ok: false as const, error: outcome.cause, reply: outcome.reply };
      reply = { ...outcome.reply, results: outcome.reply.evidence?.step.native.results ?? [] };
      error = outcome.cause instanceof Error ? outcome.cause.message : String(outcome.cause);
    }
    const { results } = reply;
    if (reply.refused || ownerOutcome(results)) {
      const lone = commandResult({ ...args, command: inner.command, args: inner.args }, reply, error, ctx);
      const before = batchToolResult(ran, { notRun, stopped }, null, []).content.slice(1);
      return { ok: true as const, result: { ...lone, content: [...before, ...lone.content] }, ran, reply };
    }
    ran.push({ command: inner.command, args: inner.args, results, error, evidence: reply.evidence, owner: reply.owner, current: reply.current });
    saved.push(...savedLine(reply));
    const failed = error !== undefined || results.some((result) => result.exitCode !== 0);
    if (error !== undefined || results.some(handedBack) || failed && batch.bail) {
      notRun.push(...batch.commands.slice(index + 1).map(line));
      stopped = true;
      break;
    }
    failedBefore ||= failed;
  }
  return { ok: true as const, result: batchToolResult(ran, { notRun, stopped }, reply?.evidence?.runId ?? ctx.proxy.activeRunId ?? null, [...saved, ...reply ? sessionNotices(reply, ctx.ui) : []], ctx.ui), ran, reply };
}

async function callTool(library: Library, identity: LibraryIdentity, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "get_run") return withLibrary(getRun(library, String(args.run_id || ""), args.step_offset === undefined ? 0 : Number(args.step_offset)), identity);
  if (name === "list_runs") return withLibrary(listRunViews(library, args), identity);
  throw new Error("unknown tool");
}

function withLibrary(result: object, identity: LibraryIdentity): Record<string, unknown> {
  const prefix = baoUserHome();
  return { ...result, library: {
    active: { path: tildePath(identity.active.path, prefix) },
    inactive: identity.inactive.map((item) => ({ ...item, path: tildePath(item.path, prefix) })),
  } };
}

/** start_task's changes against a past run, checked against that run before anything opens. */
function planArg(library: Library, pastRunId: unknown, changes: unknown): RunPlan | undefined {
  if (pastRunId === undefined && changes === undefined) return undefined;
  if (typeof pastRunId !== "string" || !pastRunId.trim() || changes === undefined) throw new Error("start_task takes past_run_id and changes together: the past run you read with get_run, and what you will do differently from it");
  let past: StoredRun;
  try { past = library.readRun(pastRunId.trim()); }
  catch { throw new Error(`past_run_id ${pastRunId} names no run in this Library. Find it with list_runs.`); }
  const steps = past.steps.length;
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 20) throw new Error("changes must list 1 to 20 changes");
  return {
    pastRunId: past.id,
    changes: changes.map((item: unknown, index) => {
      const change = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const summary = typeof change.summary === "string" ? change.summary.replace(/\s+/g, " ").trim() : "";
      const detail = typeof change.detail === "string" ? change.detail.trim() : "";
      if (!summary || summary.length > 200) throw new Error(`change ${index + 1} needs a summary of at most 200 characters`);
      if (!detail || detail.length > 2000) throw new Error(`change ${index + 1} needs a detail of at most 2000 characters`);
      const named = change.steps;
      if (!Array.isArray(named) || named.length < 1 || named.length > 100 || !named.every((step) => Number.isSafeInteger(step) && step >= 1 && step <= steps)) {
        throw new Error(`change ${index + 1} needs steps: 1 to 100 of the past run's step numbers, each from 1 to ${steps}`);
      }
      return { summary, detail, steps: [...new Set(named as number[])].sort((a, b) => a - b) };
    }),
  };
}

function doneList(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50 || !value.every((item) => typeof item === "string" && item.trim().length > 0 && item.length <= 200)) {
    throw new Error("finish_task done must be a list of at most 50 non-empty items, each at most 200 characters");
  }
  return value.map((item: string) => item.replace(/\s+/g, " ").trim());
}

/** The user's own messages, each exactly as given. */
function promptList(value: unknown, tool: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20 || !value.every((item) => typeof item === "string" && item.trim().length > 0 && item.length <= 4000)) {
    throw new Error(`${tool} prompts must be a list of at most 20 of the user's own messages, each a non-empty string of at most 4000 characters`);
  }
  return value as string[];
}

function fileList(value: unknown): string[] {
  if (value === undefined) return [];
  const files = Array.isArray(value) && value.length <= 50 ? value.map((item) => typeof item === "string" ? fullPath(item) : undefined) : [undefined];
  if (!files.every((file): file is string => file !== undefined)) {
    throw new Error("finish_task files must be a list of at most 50 full file paths, each starting with / or ~/");
  }
  return [...new Set(files)];
}

function send(msg: unknown): void {
  process.stdout.write(frameRpc(msg, "json"));
}
