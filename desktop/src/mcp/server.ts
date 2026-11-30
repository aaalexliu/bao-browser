import { baoUserHome, resolveLibraryIdentity, tildePath, type LibraryIdentity } from "../home";
import { getRun } from "./catalog";
import { frameRpc, takeRpcChunk } from "./frame";
import { Library, type RunPlan, type StoredRun } from "../v1/store";
import { AGENT_BROWSER_COMMANDS, AgentBrowserProxy, otherTaskClosed, type AgentBrowserCommandResult } from "../engines/agent-browser-proxy";
import { abandonVideoOnHostStop, noteStepOutput, type RecordedAgentBrowserCommand } from "../engines/agent-browser-record";
import { fileFacts, fullPath } from "../engines/agent-browser-files";
import { sweepClaimedVideoFrames } from "../engines/video-handoff";
import { BROWSER_CHOICES, BROWSER_CHOICE_DESCRIPTION, PROFILE_DESCRIPTION, browserChoice, type BrowserChoice } from "../browser-choice";
import { supportsViewer, UI_EXTENSION, VIEWER_MIME, VIEWER_RESOURCE, VIEWER_URI, viewerResource } from "./viewer";
import { callViewerTool, isViewerTool, LIST_RUNS_TOOL, stepThumbnailsTool, VIEWER_TOOLS } from "./viewer-tools";
import { finishCardFor, inspectMcpRunView, listRunViews } from "./run-view";
import { outputTokens } from "./output-tokens";
import { BROWSER_RESULT_SCHEMA, batchItemBlocks, batchToolResult, browserToolResult, finishToolResult, pageShotLine, profileQuestionResult, runLine, scrollMeasureLine, stepSentence, textToolResult, type BatchRan } from "./tool-card";
import { parseBatch } from "../engines/agent-browser-batch";
import { ownerOutcome } from "../engines/agent-browser-describe";
import { handedBack } from "../../../shared/takeover-overlay";
import { ChromeFolderDenied } from "../chrome-access";
import { ChromeProfileQuestion } from "../engines/browser-pick";
import { createMcpVersionCheck, McpVersionError, MCP_UPDATE_POLL_MS } from "./version";
import { baoVersion } from "../app/bundle";

interface Rpc {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown>; capabilities?: unknown; uri?: string };
}

const CATALOG_TOOLS = [
  {
    name: "get_run",
    description: "Read one run by run id, including its current status. A bot check or a session that expired is needs_human, with the reason and pageClass. It returns the task name, the user's prompts, and totals (durationMs, steps, outputTokens: the tokens of text Bao returned to the agent), then the steps 50 a page from step_offset: each step's number, sentence, command and args, page address, status, durationMs, error, the agent's why, and outputTokens. nextStepOffset names the next page, or is null. Read every page of a past run of the same task before you start, and look for steps to skip, such as repeated full page reads, and for the commands that worked.",
    inputSchema: { type: "object", properties: { run_id: { type: "string" }, step_offset: { type: "integer", minimum: 0, description: "The first step to list, from 0. Pass the nextStepOffset of the page before." } }, required: ["run_id"] },
  },
  LIST_RUNS_TOOL,
] as const;

const RUN_SCOPE = "While a session is open, every command except a new open needs run_id, the run id from this chat's latest agent_browser result. Any command other than open that names another run, or names none, changes nothing and does not name the open run. Pass run_id on open when continuing your own task. An open with no run_id starts a new task and ends any other open task. An open that names a run a newer task ended does not start a new task and does not touch the open session. An open with a stale run id that is not a run a newer task ended still ends the open run and starts a new task. An open that names this run keeps this task and its wait open. Only wait_for_owner continues a wait.";

const PROMPTS_DESCRIPTION = "The user's own messages for this task, oldest first, each copied verbatim, word for word, from the chat. Not a summary and not your rewording. Omit it when you do not have the user's messages. Bao stores the list on the run; a later list replaces it.";
const PROMPTS_SCHEMA = { type: "array", items: { type: "string", minLength: 1, maxLength: 4000 }, maxItems: 20 } as const;

const AGENT_BROWSER_TOOL = {
  name: "agent_browser",
  description: BROWSER_CHOICE_DESCRIPTION + " Run an agent-browser command with its native arguments, or several in one call with command=batch. Each call costs a model turn, so batch the steps you can name: on a task that repeats steps for several items, send the whole loop for two or three items in one batch with --bail, using wait --text and find by role and part of the name instead of refs and snapshots. While you learn the page on the first item, end each batch with snapshot -i to see where it led; once you know the next steps, put the rest of that item and the next items in the same batch instead of checking first. Ordinary commands return exact native stdout/stderr in content; owner handoffs return Bao's wait status. While the owner has taken control of the tab, a click, fill, press, scroll, upload, download, open, or tab close waits until the owner clicks Done, then does not run and returns one line telling you to take a fresh snapshot; a snapshot still runs and adds a line saying the owner is in control. A plain snapshot returns the whole page tree, often 5,000 to 20,000 characters. To keep results short, pass find on snapshot to get only the lines whose text or role matches, each with its ref, the lines that hold it, and everything inside it, such as command=snapshot find={\"text\":\"Sign in\",\"role\":\"button\"}; or pass diff=true on snapshot after an action to get only the lines added (+) or removed (-) since the last snapshot with the same args. Use find to locate what to act on or read, diff to see what an action changed, and a plain snapshot only when you need the whole page. Native snapshot flags such as -i (interactive elements only) and -s <css selector> also narrow it. click, fill, and press results stay one sentence plus native status, then a picture line when the step has no page picture or kept a picture of a different tab; a sentence names the new page when the address changed. The picture line is left out when the step failed to start, the command is close or wait_for_owner, or the page is owner-private. agent_browser draws no card of its own: in MCP Apps hosts the run's one card is the one start_task opened, which follows every step. Commands: open, snapshot, click, fill, press, scroll, tab, screenshot, upload, download, wait, find, get, eval, batch, wait_for_owner, close. wait, find, get, and eval are agent-browser's own. wait waits for text (--text), an element, an address (--url), a load state (--load), a page expression (--fn), or a number of milliseconds; use it, not a screenshot or snapshot, to wait for a page change. find acts on an element by role and name, label, placeholder, or text without a snapshot, such as command=find args=[\"role\",\"button\",\"click\",\"--name\",\"Add note\"]; --name, label, and text match part of the text, ignoring case, unless --exact, but placeholder needs the whole placeholder. find does not wait: it fails at once when the element is not there yet, so put a wait --text for it first when an action makes it appear. get reads an element's text, value, or attribute, or the page title or address. eval runs one page expression and returns its value, such as command=eval args=[\"document.title\"]; it acts on the page like a click, so it waits while the owner holds the tab. wait --download, get cdp-url, and eval --stdin are refused. batch runs several commands in one call: each arg is one command line, quoted as in a shell, such as command=batch args=[\"--bail\", \"fill #q 'Lungi 1136 First Avenue'\", \"wait --text Lungi\", \"find role button click --name 'Add note'\", \"fill :focus 'Great dosa'\"]. Bao runs each command as if you had called it alone, records each as its own step, and returns each one's sentence and native output in order. --bail stops at the first failed command and names the ones not run. A sign-in, check, or owner takeover also stops the batch. A batch holds at most 20 commands and cannot hold batch, wait_for_owner, or close; it takes args, run_id, and why only. Optional why is one sentence on why this step, at most 500 characters. Bao stores it on the step. Omit it when you have no reason. Optional prompts, only on open, lists the user's own messages for this task, copied verbatim, word for word, not a summary; Bao stores them on the run. Omit prompts when you do not have the user's messages. upload sets files through a page's upload control: command=upload args=[\"<selector>\", \"<file>\", ...]. Target the upload button, its label, or the file input; a ref from snapshot is fine. When the target is not a file input, Bao clicks it with Chrome's file chooser caught, so no macOS file panel opens, and sets the files on the input the chooser belongs to. A file is an absolute path, a ~/ path, or the bare name of a file this run downloaded. download clicks an element and saves the file it gives: command=download args=[\"<selector>\", \"<file name>\"]. Give a plain file name such as statement-2026-10.pdf, not a path; Bao saves it in this run's downloads folder and the result names the full path. When the target is a link, Bao lets the page's click handler run, fetches the URL that handler left with the page's sign-in, and does not open a tab, so the owner's tab stays where it was. A link the page cannot read opens in a background tab in that tab's own browser context, which Bao closes, or fails if Bao cannot confirm that context. When the target is not a link, Bao clicks with the same guard. When Chrome shows a PDF in this tab, Bao saves it with the page's sign-in. Both work on Running Chrome over remote debugging, the Bao profile, and a copy. On Running Chrome, Bao returns the owner's Chrome to its own download settings after each download. Each upload and download step in the run keeps every file's full path, size, and SHA-256, and how Bao moved it. When sign-in or a human check halts a command, keep this session open and call command=wait_for_owner args=[\"60000\"]. Every result names its run id. " + RUN_SCOPE + " The older chat's next call is told the browser now belongs to another task, so stop and report to the owner. Repeat a waiting reply only while the result still says waiting. On a recognized sign-in or check, do not end your turn; Bao ends that wait and its session when no wait_for_owner call continues it for 30 minutes. The next result names the wait Bao ended. On a page that is not a sign-in or check, the call's deadline ends the wait and the run returns to recording. Once a result says recording, the wait is over and you continue. On ready, take a fresh snapshot and continue in this same window. The optional timeout is 1-120000 milliseconds, below a 180-second MCP limit. On closed, report the returned session-ended instruction. While waiting Bao reads only URL and title, not snapshots, text, fields, or screenshots. On a recognized sign-in or check, a page with unchanged URL/title stays waiting until the owner clicks Done. Use args as an argv array, for example command=fill args=[\"@e1\",\"hello\"] or command=tab args=[\"list\"]. Start each task with start_task, not open; use open with run_id to go to another page in the same task. Without browser, open uses the owner's own running Chrome. Choose browser=bao for Bao's separate lasting agent profile, not the app's Login sites profile. They use different keychains, so sign-ins made in one do not appear in the other. Name the Chrome profile folder with profile on the first open, such as profile=\"Default\"; Bao uses the only one when Chrome has one. With several and none named, open opens nothing, lists each profile with open-tab titles and hosts, and tells the model to pick one itself and ask the person only if no profile fits. It lists each profile's folder, name, email, how many cookies it holds for the site the open asks for and when it last used one, and open tabs as title and host only, marks the one picked in Bao Settings, and tells you to pick a profile yourself. Cookies show even when open tabs cannot be read. Ask the person only if no profile fits the task. Retry with profile and a short profile_reason. Every explicit open checks that Chrome profile for newer site sign-ins. Bao keeps sign-ins and site data across sessions. A recognized login wall retries once with that open's source sign-in, except on sites that tie their sign-in to the owner's Chrome; an unreadable source keeps saved Bao state. When a result says macOS blocked an app from reading Chrome's data and names a Files & Folders switch, report that sentence. Bao opened that Settings pane. When it names only the blocked app, report that sentence and do not ask the owner to turn on a switch. Running Chrome uses the listening port and the profile that listening Chrome reports when Chrome already listens, and does not guess Default. A named Running Chrome that report does not confirm, or a report that fails, stops with that sentence. A named copy that cannot read the folder stops with that sentence; a default open falls back when nothing listens or the report fails. browser=current drives the owner's own running Chrome over remote debugging, not a copy, and is the default; Bao starts Chrome when it is not open, unless macOS cannot start apps; then restart the Mac. Bao uses its Device Control and Data Access grant to enable debugging and press Allow; no Screen Recording or Automation grant is needed. The task tab opens in a window of the chosen Chrome profile, never another one: in the background when it is the profile the owner used last, so his active tab and window focus stay as they were, and otherwise in front. Every open result names the route, the Chrome app path, the user-data-dir, and the Chrome profile, and why Bao chose them; a failed open names what Bao tried, and every later result names the route and profile in one line. A later open in a browser=bao or browser=copy session of a site that ties its sign-in to the owner's Chrome moves the session there the same way before any import. When a browser=bao session stops at a sign-in or check (a sign-in URL or title, or a snapshot with a sign-in or verification dialog or main heading beside a password field, a code field, or a send-a-code control), and when you call wait_for_owner on it, Bao first moves the session by itself to the owner's running Chrome over remote debugging on the same Chrome profile its sign-in import used, opens the page the session was on before a sign-in or check address, or the page that holds an in-page dialog, in a task tab, and closes its own window. That result's first sentence says so, the run records it on that step, and the result names the new route; take a fresh snapshot before acting. It reopens the page that open asked for when the stop came from an open, except a check found only by its title. A click or later navigation reopens the page before the wall when the wall matched the URL path, and when a sign-in title is on a different host from that page. A check found only by its title, such as a Cloudflare \"Just a moment\" title, and a sign-in title on the same host reopen that wall's own URL. It names the wall's host, not the host of the reopened page. \"a sign-in or verification prompt\" is only for a snapshot that matched an in-page wall. A later wait_for_owner whose page is not a URL or title wall, including a dialog an earlier wait started, says \"a step that needs the owner\", not \"a sign-in or verification prompt\" and not \"a sign-in page\". Do not ask the owner to sign in, enter a code, or clear a check in Bao's window before Bao has tried Running Chrome. When that move fails, the line says why and the session stays in Bao's window; every later wait_for_owner tries Running Chrome again first and waits for the time left, but at least 5 seconds, and halted and waiting results give the exact calls to fall back to browser=current on the same Chrome profile. A wait in Running Chrome is a real wait. When a copy stops at a sign-in or check, the result gives the exact calls to fall back to browser=current on the same Chrome profile; at a sign-in or check, a copy does not switch on its own. Stay in the current session's task tab, which shares the owner's sign-ins. When the owner wants work done on a page he has open, open that page's URL in your task tab (it shares his sign-ins). Tab lists on Running Chrome name only Bao's own task tabs, marked (Bao task tab), and leave out the owner's tabs, other profiles, and Chrome's own panels, such as Gemini in Chrome. A tab opened while the agent's click, open, download, tab new, or press is running becomes the current tab. A tab command on a tab the owner opened is refused. A native daemon restart returns to the task tab but loses refs; take a fresh snapshot. If the owner's Chrome connection ends unexpectedly, the next open must explicitly choose browser=current to reconnect or browser=copy or browser=bao; omitting browser never silently switches that ended session to a copy. If Bao's task tab was closed, start a new session with open and an explicit browser. finish_task, close, and agent exit close only Bao-created task tabs and disconnect; they never quit the owner's Chrome or close pre-existing tabs. Later calls inherit the browser choice. Close before changing browser. All choices use installed Google Chrome in a visible window. For browser=copy, open loads in Bao's own tab and returns native tab list output including restored tabs; switch to a signed-in restored tab with tab <id> only when the task needs that tab. Bao-profile sessions also return the native tab list. close ends the session and deletes a copy; the Bao profile stays. Agent exit also closes it unless Keep window open after agent finishes is on in Bao Settings. A new session closes any kept window first. No browser choice needs a running Bao app. On Running Chrome over remote debugging, the Bao profile, and a copy, the task tab shows a take-control overlay while you work: the owner clicks the page to take the tab and clicks Done to hand it back. Sign-in/check pages show the owner's ask in that overlay with a Done button and omit screenshots. Each session records commands, native results, and screenshots in Bao's Library Runs. End each task with finish_task and a checked outcome and reason before your final reply, instead of close. Do not finish an owner wait or confirmation hold. It honors Keep window open after agent finishes and leaves MCP running for the next task. A final chat reply alone cannot end a long-lived MCP session. It does not redact. Bao does not block final clicks.",
  inputSchema: {
    type: "object", properties: {
      command: { type: "string", enum: AGENT_BROWSER_COMMANDS },
      args: { type: "array", items: { type: "string" }, default: [] },
      browser: { type: "string", enum: BROWSER_CHOICES, description: "On first open. " + BROWSER_CHOICE_DESCRIPTION },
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
  "Call finish_task with outcome=passed or failed, a short reason, the run_id your latest agent_browser result names, and optional task as a short name for the run when you have one, before your final answer whenever a Bao browser task ends, including a cancelled or unsuccessful task. Do not rely on the conversation ending: long-lived MCP clients have no turn-end event. finish_task ends recording, returns a short receipt, and releases the browser session without stopping MCP. It honors Keep window open after agent finishes; explicit agent_browser close overrides that setting. Do not finish while waiting for owner input, sign-in, or confirmation. No idle timer ends those waits.",
  BROWSER_CHOICE_DESCRIPTION + " For direct agent-browser control, start each task with start_task: it opens the first page, starts the run, takes the same url, browser, profile, profile_reason, task, and prompts inputs as a first agent_browser open, and in MCP Apps hosts shows the run's one live card. Then use agent_browser with its native command and args array and the run_id start_task returned. " + RUN_SCOPE + " Name the Chrome profile folder with profile on the first open; with several profiles and none named, open opens nothing, lists each profile with its cookies for the site the open asks for and its open-tab titles and hosts, and tells you to pick one yourself and ask the person only if no profile fits. Retry with profile and a short profile_reason. With one profile Bao uses it. Without browser, open uses the owner's own running Chrome, and Bao starts Chrome when it is not open, unless macOS cannot start apps; then restart the Mac. On browser=bao, Bao checks that Chrome profile on every explicit open, keeps sign-ins across runs, and retries recognized login walls once with the source sign-in. An unreadable source keeps saved Bao state. When a result says macOS blocked an app from reading Chrome's data and names a Files & Folders switch, report that sentence. Bao opened that Settings pane. When it names only the blocked app, report that sentence and do not ask the owner to turn on a switch. Running Chrome uses the listening port and the profile that listening Chrome reports when Chrome already listens, and does not guess Default. A named Running Chrome that report does not confirm, or a report that fails, stops with that sentence. A named copy that cannot read the folder stops with that sentence; a default open falls back when nothing listens or the report fails. For browser=copy, open loads in Bao's own tab; switch to a signed-in restored tab with tab <id> only when the task needs that tab. Bao-profile sessions also return the native tab list. browser=current drives the owner's own running Chrome over remote debugging, in a task tab in a window of the chosen Chrome profile. Bao's helper enables debugging and presses Allow through Bao's Device Control and Data Access grant, without Screen Recording or Automation. Every open result names the route, the Chrome app path, the user-data-dir, the Chrome profile, and why; a failed open names what Bao tried, and later results name the route and profile in one line. When a browser=bao session stops at a sign-in or check, including a sign-in or verification dialog Bao reads in a snapshot, or when you call wait_for_owner on it, Bao first moves the session by itself to the owner's running Chrome over remote debugging on the same Chrome profile, opens the page the session was on before a sign-in or check address, or the page that holds an in-page dialog, and says so in one line that names the wall's host. It reopens the page that open asked for when the stop came from an open, except a check found only by its title. A click or later navigation reopens the page before the wall when the wall matched the URL path, and when a sign-in title is on a different host from that page. A check found only by its title, such as a Cloudflare \"Just a moment\" title, and a sign-in title on the same host reopen that wall's own URL. An open that lands on a URL wall reopens the page that open asked for. Take a fresh snapshot before acting. \"a sign-in or verification prompt\" is only for a snapshot that matched an in-page wall. A later wait_for_owner whose page is not a URL or title wall, including a dialog an earlier wait started, says \"a step that needs the owner\", not \"a sign-in or verification prompt\" and not \"a sign-in page\". Do not ask the owner to clear a check before Bao has tried Running Chrome. If that move fails, the line says why and the owner wait continues in Bao's window; every later wait_for_owner tries Running Chrome again first, and halted and waiting results give the exact calls to fall back to browser=current on the same Chrome profile. When a copy stops at a sign-in or check, the result gives the exact calls to fall back to browser=current on the same Chrome profile; at a sign-in or check, a copy does not switch on its own. For browser=current, stay in the new task tab, which shares the owner's sign-ins. When the owner wants work done on a page he has open, open that page's URL in your task tab (it shares his sign-ins). A tab command on a tab the owner opened is refused. Tab lists on Running Chrome name only Bao's own task tabs, marked (Bao task tab), and leave out the owner's tabs, other profiles, and Chrome's own panels, such as Gemini in Chrome. A native daemon restart returns to the task tab but loses refs; take a fresh snapshot. finish_task, close, and agent exit close only Bao-created task tabs and disconnect, leaving the owner's Chrome and pre-existing tabs open. Later calls inherit the browser choice. Close before changing browser. close removes a copy but keeps the Bao profile. Both use visible installed Google Chrome. Each session records commands, native results, and screenshots in Bao's Library Runs. Sign-in or a human check returns halted with an instruction to call agent_browser command=wait_for_owner args=[\"60000\"] and send back the run_id that halted or waiting result names. Repeat a waiting reply only while the result still says waiting. On a recognized sign-in or check, do not end your turn or restart; Bao ends that wait if no wait_for_owner call continues it for 30 minutes. On a page that is not a sign-in or check, the call's deadline ends the wait and the run returns to recording. Once a result says recording, the wait is over and you continue. On ready, take a fresh snapshot and continue in this same session. On closed report the returned session-ended instruction. If the owner's Chrome session ended unexpectedly, reconnect with open and browser=current or explicitly choose browser=copy or browser=bao; do not silently start a copy. If Bao's task tab was closed, start a new session with open and an explicit browser. While waiting only URL and title are read, and no page pictures or content are saved. This path otherwise does not redact. End the task with finish_task instead of close. No browser choice needs a running Bao app. Bao does not block final clicks.",
  "Keep agent_browser results short: after open, use snapshot with find={text, role} to get just the elements you need with their refs, and snapshot with diff=true after a click, fill, or press to see only what changed. Take a plain full snapshot only when you need the whole page. To wait for a page change, use command=wait, such as args=[\"--text\",\"Saved\"], not a screenshot or snapshot. To act on an element you can name, use command=find, such as args=[\"role\",\"button\",\"click\",\"--name\",\"Add note\"], without a snapshot first. Each call costs a model turn, so send the steps you can already name in one command=batch call with --bail. When a task repeats the same steps for several items, such as adding places to a list, batch each item's whole loop, and two or three items in one call. In a batch, act with find by role and part of the name, such as find role option click --name 'Cafe Bar', not with refs, which need a snapshot first. find does not wait, so put wait --text before each find whose element appears after the step before it, such as a suggestion or a button that loads; do not guess a wait in milliseconds.",
  "Every agent_browser result starts with one plain sentence of what the step did, quoting the element's own text from the latest snapshot, such as Clicked \"Save\" (button). In MCP Apps hosts, agent_browser draws no card: the card start_task opened shows the newest step's sentence and page picture, leads with the owner's ask during a sign-in or check, and shows Passed or Failed when the run ends; finish_task shows the run's result and its optional done list. Exact native stdout/stderr (for a snapshot with find or diff, Bao's shorter view of it) and snapshot refs remain in content blocks after the sentence. A picture text block follows that output when the step has no page picture or kept a picture of a different tab, unless the step failed to start, the command is close or wait_for_owner, or the page is owner-private. A thrown error follows, then a short run_id and step_id block. structuredContent contains only command, status, run_id, step_id, and optional error metadata, not another copy of native output. Without MCP Apps, the sentence is followed by a Run <run_id> line; a sign-in or check wait adds · <outcome> to it and gives the instruction as text, with outcome, instruction, and run_id in structuredContent. finish_task returns the sentence and a Run <run_id> · <status> · <link> line as text. structuredContent is a short receipt for the model: that sentence, the run id, status, link, and browser lines, not each step's native output. Picture bytes are fetched separately by the app and never included in ordinary agent_browser results. A visual result includes run_id: use get_run with that id when asked to show the session, not filesystem access.",
  "Before a browser task, call list_runs with query (words from the task, or the site's host) to look for a past run of the same task. When one matches, read all its steps with get_run, page by page, and do the task with fewer steps and shorter results than it took.",
  "Use Bao's tools to find and read runs, not filesystem browsing. Catalog replies identify library.active, the one Library Bao uses for list_runs and get_run. library.inactive lists other roots with data, their contents, and the latest data-file update time; Bao does not use or search those roots. Nothing is merged or migrated. list_runs and get_run read saved runs, browser capture sessions included.",
].join("\n");

interface Context {
  checkVersion(): Promise<void>;
  canStopForUpdate(currentRequest?: boolean): boolean;
  stop(): void;
  library: Library;
  identity: LibraryIdentity;
  proxy: AgentBrowserProxy;
  ui: boolean;
}

export async function mcpMain(args: readonly string[] = []): Promise<void> {
  const { settleDebugSwitch } = await import("../cdp-live/chrome-hold");
  await settleDebugSwitch();
  const env = { ...process.env };
  const identity = resolveLibraryIdentity(args);
  const home = identity.active.path;
  process.env.BAO_HOME = home;
  sweepClaimedVideoFrames(home);
  let ending = false;
  const library = new Library(home);
  const proxy = new AgentBrowserProxy({ home, sourceRoot: env.BAO_AGENT_BROWSER_PROFILE_ROOT, settingsProfile: () => library.settings().chromeProfile,
    extensionRoute: () => library.settings().runningChromeExtension === true,
    keepOpen: () => library.settings().keepAgentBrowserOpen === true });
  let pending = 0;
  const ctx: Context = { library, identity, proxy, ui: false, checkVersion: createMcpVersionCheck(__filename),
    canStopForUpdate: (currentRequest = false) => pending === (currentRequest ? 1 : 0) && !proxy.hasSession(),
    stop: () => stop() };
  let buf = Buffer.alloc(0);
  let chain = Promise.resolve();
  process.stdin.on("data", (chunk: Buffer) => {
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
  // A tab video still encoding at that cap keeps running after exit and attaches when it finishes.
  const end = (): void => {
    if (ending) return;
    ending = true;
    clearInterval(versionPoll);
    const proxyEnd = ctx.proxy.end();
    void Promise.all([proxyEnd, chain])
      .catch((error: unknown) => process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`))
      .finally(async () => {
        try { await ctx.proxy.end(); }
        catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); }
        finally { process.exit(0); }
      });
  };
  const stop = (): void => {
    // Tests set BAO_HOST_STOP_MS. A normal session leaves it unset and keeps the 15 second cap.
    const rawCap = process.env.BAO_HOST_STOP_MS;
    const parsedCap = rawCap === undefined ? 15_000 : Number(rawCap);
    const cap = Number.isSafeInteger(parsedCap) && parsedCap >= 0 ? parsedCap : 15_000;
    setTimeout(() => {
      try { abandonVideoOnHostStop(); }
      catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); }
      process.exit(0);
    }, cap).unref();
    end();
  };
  const versionPoll = setInterval(() => {
    void ctx.checkVersion().catch((error: unknown) => {
      if (error instanceof McpVersionError && ctx.canStopForUpdate()) {
        process.stderr.write(`${error.message}\n`);
        stop();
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
        capabilities: ctx.ui ? { tools: {}, resources: {}, extensions: { [UI_EXTENSION]: { mimeTypes: [VIEWER_MIME] } } } : { tools: {} },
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
      if (!(error instanceof McpVersionError) || ctx.canStopForUpdate(true)) {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
        if (error instanceof McpVersionError) ctx.stop();
        return;
      }
    }
  }
  if (msg.method === "tools/list") {
    const listed = TOOLS;
    const tools = ctx.ui ? [
      // start_task's card follows the whole run, so agent_browser declares none and Claude shows its calls as plain tool calls.
      ...listed.map((tool) => ({ ...tool, ...(["start_task", "agent_browser"].includes(tool.name) ? { outputSchema: BROWSER_RESULT_SCHEMA } : {}), _meta: { ui: { visibility: tool.name === "list_runs" ? ["model", "app"] : ["model"], ...(["get_run", "list_runs", "start_task", "finish_task"].includes(tool.name) ? { resourceUri: VIEWER_URI } : {}) } } })),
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
      else if (name === "agent_browser") result = await proxyTool(args, ctx);
      else if (name === "start_task") {
        if (typeof args.url !== "string" || !args.url.trim()) throw new Error("start_task requires url, the page to open");
        const { browser, profile, profile_reason, task, prompts, why } = args;
        const plan = planArg(ctx.library, args.past_run_id, args.changes);
        const opened = await proxyTool({ command: "open", args: [args.url.trim()], browser, profile, profile_reason, task, prompts, why }, ctx, "run");
        // An open that failed to start a session, or asked which Chrome profile, leaves no run to hold the plan; the retry sends it again.
        const opening = ctx.proxy.lastCommand;
        if (plan && opening?.step.native.command === "open") ctx.proxy.notePlan(opening.runId, plan);
        // A host that forwards _meta draws the run card at once; Claude Desktop drops it, and the app reads the run by the id in content.
        const runId = ctx.ui && "structuredContent" in opened ? opened.structuredContent?.run_id : undefined;
        let view;
        try { view = typeof runId === "string" ? inspectMcpRunView(ctx.library, { run_id: runId }) : undefined; }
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
        const runId = await ctx.proxy.finishTask({ outcome: args.outcome, reason: args.reason.trim(), ...(task ? { task } : {}), ...(prompts.length ? { prompts } : {}), ...(done.length ? { done } : {}), ...(files.length ? { files } : {}) },
          typeof args.run_id === "string" ? args.run_id.trim() : undefined);
        const other = ctx.proxy.refused?.runId;
        const closed = other && ctx.proxy.endedByNewerTask(other) ? otherTaskClosed(other) : undefined;
        const receipt = runId ? getRun(ctx.library, runId)
          : { outcome: "no_session", reason: closed ?? (other ? `Run ${other} is not Bao's open browser session, so finish_task changed nothing.` : "No browser task is open.") };
        let card;
        try { card = runId ? finishCardFor(ctx.library, runId) : undefined; }
        catch { card = undefined; }
        result = { ...finishToolResult(card, { ...receipt, endedWait: ctx.proxy.endedWait }, ctx.ui, ctx.proxy.pickLines, browserLines(ctx)),
          ...(ctx.ui && card ? { _meta: { baoToolCard: card } } : {}) };
      }
      else {
        const data = await callTool(ctx.library, ctx.identity, name, args);
        result = { content: [{ type: "text", text: JSON.stringify(data) }], isError: false,
          ...(ctx.ui && name === "list_runs" ? { _meta: { baoViewer: data } } : {}) };
      }
      if (ctx.ui && name === "get_run") {
        try {
          send({ jsonrpc: "2.0", id: msg.id, result: { ...result, _meta: { baoViewer: inspectMcpRunView(ctx.library, args) } } });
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

/** Runs one agent_browser call, a lone command or a batch, and stores on its steps the tokens of the text it returns. */
async function proxyTool(args: Record<string, unknown>, ctx: Context, card: "step" | "run" = "step") {
  const before = ctx.proxy.lastCommand?.step;
  try {
    if (args.command !== "batch") {
      const result = await commandTool(args, ctx, card);
      await noteOutput(ctx, before, result.content);
      return result;
    }
    const { result, ran } = await batchTool(args, ctx);
    await noteOutput(ctx, before, result.content, ran);
    return result;
  } catch (error) {
    // The agent reads the error's message as the call's whole result.
    await noteOutput(ctx, before, [{ type: "text", text: error instanceof Error ? error.message : String(error) }]);
    throw error;
  }
}

/**
 * Stores on each step this call recorded how many tokens of text Bao returned for it. A batch command's own part goes to its
 * step. The rest, such as a lone call's whole result or a batch's lead and run lines, goes to the call's last step.
 */
async function noteOutput(ctx: Context, before: RecordedAgentBrowserCommand | undefined, content: readonly { type: string; text?: string }[], ran: readonly BatchRan[] = []) {
  const last = ctx.proxy.lastCommand?.step ?? [...ran].reverse().find((item) => item.evidence)?.evidence?.step;
  if (!last || last === before) return;
  // A count that fails leaves the step without one; the agent's call still returns.
  try {
    let rest = await outputTokens(content);
    for (const [index, item] of ran.entries()) {
      const step = item.evidence?.step;
      if (!step || step === last || step === before) continue;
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
  let results: AgentBrowserCommandResult[] = [];
  let error: string | undefined;
  let browser: BrowserChoice | undefined;
  let started = false;
  try {
    browser = args.browser === undefined ? undefined : browserChoice(args.browser);
    const prompts = args.prompts === undefined ? undefined : promptList(args.prompts, "agent_browser");
    started = true;
    results = await ctx.proxy.execute(args.command, args.args, browser, ctx.ui, args.profile, { find: args.find, diff: args.diff }, args.run_id, args.profile_reason, args.why, args.task, prompts);
  }
  catch (cause) {
    if (!started) throw cause;
    if (cause instanceof ChromeProfileQuestion) {
      const asked = profileQuestionResult(cause, { command: "open", ...(Array.isArray(args.args) && args.args.length ? { args: args.args } : {}), ...(browser ? { browser } : {}) }, ctx.ui);
      const ended = ctx.proxy.endedWait;
      return ended ? { ...asked, content: [...asked.content, { type: "text" as const, text: ended }] } : asked;
    }
    if (!ctx.ui) {
      const shot = pageShotLine(ctx.proxy.lastCommand?.step);
      const runId = ctx.proxy.refused ? undefined : ctx.proxy.lastCommand?.runId ?? ctx.proxy.activeRunId;
      const notice = [...runId ? [runLine(runId)] : [], ...shot ? [shot] : [], ...ctx.proxy.endedWait ? [ctx.proxy.endedWait] : [], ...browserLines(ctx)];
      if (notice.length) throw new Error([cause instanceof Error ? cause.message : String(cause), ...notice].join("\n"));
      throw cause;
    }
    results = ctx.proxy.lastCommand?.step.native.results ?? [];
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return commandResult(args, results, error, ctx, card);
}

const savedLine = (ctx: Context) => ctx.proxy.savedFile ? [`Bao saved the file at ${ctx.proxy.savedFile}.`] : [];

/**
 * The browser lines of this result. A text-only client shows the person only a few lines of each result, and its model read the
 * session's browser in full on the open, so it does not get the short line that repeats it on every later result.
 */
function browserLines(ctx: Context): string[] {
  const lines = ctx.proxy.pickLines;
  return ctx.ui ? lines : lines.filter((line) => line !== ctx.proxy.shortPick);
}

/** The lines after a call's own output: an ended wait and the browser lines. */
function sessionNotices(ctx: Context): string[] {
  return [...ctx.proxy.endedWait ? [ctx.proxy.endedWait] : [], ...browserLines(ctx)];
}

/** The result of one command the proxy just ran, in MCP Apps hosts and text-only clients. */
function commandResult(args: Record<string, unknown>, results: AgentBrowserCommandResult[], error: string | undefined, ctx: Context, card: "step" | "run" = "step") {
  const picked = ctx.proxy.pickLines;
  const notice = [...savedLine(ctx), ...sessionNotices(ctx)];
  const command = String(args.command || "");
  const refused = ctx.proxy.refused;
  const facts = { args: Array.isArray(args.args) ? args.args.filter((arg): arg is string => typeof arg === "string") : [],
    owner: refused ? undefined : ctx.proxy.ownerPage, current: refused ? false : ctx.proxy.currentChrome };
  const runId = refused ? refused.runId : ctx.proxy.lastCommand?.runId ?? ctx.proxy.activeRunId;
  if (!ctx.ui) {
    const current = args.browser === "current" ? ["Current Chrome: this drives the owner's own Chrome, not a profile copy. finish_task and close end only Bao-created task tabs and disconnect; the owner's Chrome and pre-existing tabs stay open."] : [];
    const shot = pageShotLine(ctx.proxy.lastCommand?.step);
    const measured = scrollMeasureLine(ctx.proxy.lastCommand?.step);
    return textToolResult(results, stepSentence(command, results, ctx.proxy.lastCommand, undefined, facts), [...measured ? [measured] : [], ...shot ? [shot] : [], ...current, ...notice], picked, runId);
  }
  const result = browserToolResult(command, results, ctx.proxy.lastCommand, refused ? refused.runId : ctx.proxy.activeRunId, error, { ...facts, card });
  return { ...result, content: [...result.content, ...notice.map((text) => ({ type: "text" as const, text }))],
    structuredContent: { ...result.structuredContent, ...picked.length ? { browser: picked } : {} } };
}

const NOT_ON_BATCH = ["browser", "profile", "profile_reason", "task", "prompts", "find", "diff"] as const;

/**
 * Runs a batch's commands one by one through the same path as lone calls, so each records its own step. It stops after a thrown
 * error, a step the owner's takeover skipped, and with --bail a failed command. An owner wait or a refused run ends the batch
 * with the result that command alone would give, after the sentences of the commands before it.
 */
async function batchTool(args: Record<string, unknown>, ctx: Context) {
  const extra = NOT_ON_BATCH.find((key) => args[key] !== undefined);
  if (extra) throw new Error(`${extra} is not accepted on batch; batch takes args, run_id, and why. Start the task with start_task.`);
  if (!Array.isArray(args.args) || !args.args.every((arg): arg is string => typeof arg === "string")) throw new Error("agent-browser args must be an array of strings");
  const batch = parseBatch(args.args);
  const ran: BatchRan[] = [];
  const saved: string[] = [];
  let notRun: string[] = [];
  for (const [index, inner] of batch.commands.entries()) {
    let results: AgentBrowserCommandResult[] = [];
    let error: string | undefined;
    try {
      results = await ctx.proxy.execute(inner.command, inner.args, undefined, ctx.ui, undefined, {}, args.run_id, undefined, args.why);
    } catch (cause) {
      if (!ran.length) throw cause;
      results = ctx.proxy.lastCommand?.step.native.results ?? [];
      error = cause instanceof Error ? cause.message : String(cause);
    }
    if (ctx.proxy.refused || ownerOutcome(results)) {
      const lone = commandResult({ ...args, command: inner.command, args: inner.args }, results, error, ctx);
      const before = batchToolResult(ran, [], null, []).content.slice(1);
      return { result: { ...lone, content: [...before, ...lone.content] }, ran };
    }
    ran.push({ command: inner.command, args: inner.args, results, error, evidence: ctx.proxy.lastCommand, owner: ctx.proxy.ownerPage, current: ctx.proxy.currentChrome });
    saved.push(...savedLine(ctx));
    const failed = error !== undefined || results.some((result) => result.exitCode !== 0);
    if (error !== undefined || results.some(handedBack) || failed && batch.bail) {
      notRun = batch.commands.slice(index + 1).map((item) => [item.command, ...item.args].join(" "));
      break;
    }
  }
  return { result: batchToolResult(ran, notRun, ctx.proxy.lastCommand?.runId ?? ctx.proxy.activeRunId ?? null, [...saved, ...sessionNotices(ctx)], ctx.ui), ran };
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
