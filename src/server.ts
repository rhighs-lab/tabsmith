import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { VERSION } from "./config.ts"
import type { ToolResult } from "./tools.ts"
import * as browser from "./tools.ts"

export type { HttpServer } from "./http.ts"
export { serveHttp, startHttp, startStdio } from "./runtime.ts"

const asResult = (result: ToolResult) => ({ content: result.content })

export const logServer = (message: string): void => console.error(`[tabsmith] ${message}`)

const tabIdField = z
  .number()
  .int()
  .optional()
  .describe("Tab id. Required when this session has more than one agent tab.")

const tabIdsField = z
  .array(z.number().int())
  .min(1)
  .optional()
  .describe("Act on or read several tabs concurrently.")

const refField = z.string().optional().describe('Element ref from browser_snapshot, like "e3".')

const selectorField = z.string().optional().describe("CSS selector to target.")

const revealField = z
  .boolean()
  .optional()
  .describe("Set true to opt out of secret redaction in output.")

const observeField = z
  .enum(["none", "snapshot", "text", "screenshot"])
  .optional()
  .describe("Settle the page after the action and return a snapshot, text, or screenshot.")

const dialogField = z
  .enum(["accept", "dismiss"])
  .optional()
  .describe("Auto-handle a native alert, confirm, prompt, or beforeunload dialog during this call.")

const dialogPromptField = z
  .string()
  .optional()
  .describe("Text to enter when auto-accepting a window.prompt dialog.")

const waitForField = z
  .union([
    z.string(),
    z.object({
      selector: z.string().optional().describe("CSS selector to wait for."),
      text: z.string().optional().describe("Visible text string to wait for."),
      url: z
        .string()
        .optional()
        .describe("URL substring, glob (* wildcard), or /regex/ pattern to wait for."),
      timeoutMs: z.number().int().positive().optional().describe("Timeout in milliseconds."),
    }),
  ])
  .optional()
  .describe("Wait for a selector, visible text, or URL pattern before returning.")

const batchTargetField = z
  .union([
    z.string(),
    z.object({
      ref: z.string().optional(),
      selector: z.string().optional(),
      text: z.string().optional(),
    }),
  ])
  .describe("Element target: snapshot ref, CSS selector, visible text, or {ref, selector, text}.")

const batchStepSchema = z.object({
  kind: z.enum(["click", "type", "key", "waitFor", "navigate", "snapshot", "scroll"]),
  target: batchTargetField.optional(),
  ref: z.string().optional(),
  selector: z.string().optional(),
  text: z.string().optional(),
  targetText: z.string().optional(),
  value: z.string().optional(),
  replace: z.boolean().optional(),
  click: z.boolean().optional(),
  clickCount: z.number().int().min(1).max(3).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  key: z.string().optional(),
  repeat: z.number().int().min(1).max(20).optional(),
  url: z.string().optional(),
  action: z.enum(["back", "forward", "reload"]).optional(),
  direction: z.enum(["up", "down", "left", "right", "top", "bottom"]).optional(),
  amount: z.number().int().positive().optional(),
  intoView: z.boolean().optional(),
  timeoutMs: z.number().int().positive().optional(),
  scope: z.string().optional(),
  filter: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  cursor: z.boolean().optional(),
  dialog: dialogField,
  dialogPrompt: dialogPromptField,
})

export const createMcpServer = (sharedState: browser.ToolState, sessionId?: string): McpServer => {
  const state: browser.ToolState =
    sessionId === undefined ? sharedState : { ...sharedState, sessionId }
  const server = new McpServer({ name: "tabsmith", version: VERSION })

  server.registerTool(
    "browser_status",
    {
      title: "Browser status",
      description:
        "Check the local bridge and Chrome extension status, loaded vs on-disk version, and recent activity.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => asResult(await browser.status(state)),
  )

  server.registerTool(
    "browser_pair",
    {
      title: "Pair Chrome extension",
      description:
        "Generate a one-time pairing code. The user opens Tabsmith Browser Bridge in Chrome, pastes the code, and clicks Pair.",
      inputSchema: {},
    },
    async () => asResult(await browser.pair(state)),
  )

  server.registerTool(
    "browser_tabs",
    {
      title: "List tabs",
      description:
        "List open Chrome tabs with ids, titles, urls, groups, and [yours]/[agent] ownership markers.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => asResult(await browser.tabs(state)),
  )

  server.registerTool(
    "browser_open",
    {
      title: "Open tab(s)",
      description:
        "Open one or more URLs in background Chrome tabs in the Tabsmith group without stealing user focus. Close tabs with browser_close when finished; ephemeral tabs also auto-close when this session ends unless keepOpen is true.",
      inputSchema: {
        url: z.string().optional().describe("Single URL to open. Bare domains use https://."),
        urls: z
          .array(z.string().min(1))
          .min(1)
          .optional()
          .describe("Multiple URLs to open concurrently."),
        active: z
          .boolean()
          .optional()
          .describe("Bring the opened tab to the foreground (default false)."),
        keepOpen: z
          .boolean()
          .optional()
          .describe("Keep the tab open for the user after the session ends (default false)."),
      },
    },
    async ({ url, urls, active, keepOpen }) =>
      asResult(await browser.open(state, url, { urls, active, keepOpen })),
  )

  server.registerTool(
    "browser_close",
    {
      title: "Close tab(s)",
      description:
        "Close one or more tabs when finished working with them so Chrome stays clean. Pass tabId, tabIds, or all: true (closes all tabs opened by this session).",
      inputSchema: {
        tabId: tabIdField,
        tabIds: tabIdsField,
        all: z.boolean().optional().describe("Close every agent tab owned by this session."),
      },
    },
    async (input) => asResult(await browser.close(state, input)),
  )

  server.registerTool(
    "browser_group",
    {
      title: "Group tab",
      description: "Move an existing Chrome tab into the Tabsmith tab group.",
      inputSchema: { tabId: tabIdField },
    },
    async ({ tabId }) => asResult(await browser.group(state, tabId)),
  )

  server.registerTool(
    "browser_snapshot",
    {
      title: "Snapshot page",
      description:
        "List interactive elements (ARIA roles, open shadow roots, same-origin iframes) with stable refs (e1, e2, ...), state, and bounding boxes.",
      inputSchema: {
        tabId: tabIdField,
        tabIds: tabIdsField,
        scope: z.string().optional().describe("CSS selector limiting the snapshot subtree."),
        filter: z
          .string()
          .optional()
          .describe("Case-insensitive text filter across labels, roles, tags, and values."),
        limit: z.number().int().min(1).max(500).optional().describe("Max elements (default 200)."),
        waitFor: waitForField,
        reveal: revealField,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId, tabIds, scope, filter, limit, waitFor, reveal }) =>
      asResult(
        await browser.snapshot(state, tabId, { tabIds, scope, filter, limit, waitFor, reveal }),
      ),
  )

  server.registerTool(
    "browser_pointer",
    {
      title: "Move, click, type",
      description:
        "Move, click, or type at a snapshot ref, CSS selector, or coordinate using real CDP input events.",
      inputSchema: {
        tabId: tabIdField,
        ref: refField,
        selector: selectorField,
        x: z.number().optional().describe("Viewport x coordinate."),
        y: z.number().optional().describe("Viewport y coordinate."),
        click: z.boolean().optional().describe("Dispatch a real click after moving."),
        clickCount: z
          .number()
          .int()
          .min(1)
          .max(3)
          .optional()
          .describe("Click count: 1 (single), 2 (double), or 3 (triple)."),
        clipboard: z
          .boolean()
          .optional()
          .describe("Acquire the clipboard lock and briefly activate the tab for copy buttons."),
        text: z.string().optional().describe("Type this text after moving or clicking."),
        replace: z
          .boolean()
          .optional()
          .describe("Focus target, select all, clear old content, then insert text."),
        cursor: z
          .boolean()
          .optional()
          .describe("Show animated cursor overlay (false skips animation delay)."),
        dialog: dialogField,
        dialogPrompt: dialogPromptField,
        waitFor: waitForField,
        observe: observeField,
        reveal: revealField,
      },
    },
    async (input) => asResult(await browser.pointer(state, input)),
  )

  server.registerTool(
    "browser_scroll",
    {
      title: "Scroll page or container",
      description:
        "Scroll the viewport or a scrollable target element by direction/amount, or scroll a ref/selector into view.",
      inputSchema: {
        tabId: tabIdField,
        direction: z
          .enum(["up", "down", "left", "right", "top", "bottom"])
          .optional()
          .describe("Scroll direction or jump to top/bottom."),
        amount: z.number().int().positive().optional().describe("Pixels to scroll (default 600)."),
        ref: refField,
        selector: selectorField,
        intoView: z.boolean().optional().describe("Scroll the resolved ref/selector into view."),
        waitFor: waitForField,
        observe: observeField,
        reveal: revealField,
      },
    },
    async (input) => asResult(await browser.scroll(state, input)),
  )

  server.registerTool(
    "browser_key",
    {
      title: "Press key or chord",
      description:
        "Dispatch a named keyboard key or modifier chord (Enter, Tab, Escape, Backspace, ArrowDown, Meta+A, Shift+Tab) via CDP.",
      inputSchema: {
        tabId: tabIdField,
        key: z.string().describe('Key or chord to press, e.g. "Enter", "ArrowDown", "Meta+A".'),
        repeat: z.number().int().min(1).max(20).optional().describe("Repeat count (default 1)."),
        ref: refField,
        selector: selectorField,
        dialog: dialogField,
        dialogPrompt: dialogPromptField,
        waitFor: waitForField,
        observe: observeField,
        reveal: revealField,
      },
    },
    async (input) => asResult(await browser.key(state, input)),
  )

  server.registerTool(
    "browser_dialog",
    {
      title: "Handle JS dialog",
      description:
        "Inspect, accept, or dismiss an open JavaScript alert/confirm/prompt/beforeunload dialog, or set a per-tab auto-handle policy.",
      inputSchema: {
        tabId: tabIdField,
        action: z
          .enum(["accept", "dismiss"])
          .optional()
          .describe("Accept or dismiss the open dialog."),
        promptText: z.string().optional().describe("Input text when accepting a prompt() dialog."),
        policy: z
          .enum(["accept", "dismiss", "none"])
          .optional()
          .describe("Set or clear a persistent auto-handle dialog policy for this tab."),
        waitFor: waitForField,
        observe: observeField,
        reveal: revealField,
      },
    },
    async (input) => asResult(await browser.dialog(state, input)),
  )

  server.registerTool(
    "browser_console",
    {
      title: "Read console logs",
      description:
        "Read buffered browser console logs and uncaught exceptions captured from one or more tabs, with secrets redacted by default.",
      inputSchema: {
        tabId: tabIdField,
        tabIds: tabIdsField,
        level: z
          .enum(["all", "error", "warn", "info", "log", "debug"])
          .optional()
          .describe("Filter by console level."),
        filter: z.string().optional().describe("Case-insensitive substring filter on message/URL."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Max recent entries (default 50)."),
        clear: z.boolean().optional().describe("Clear the tab console buffer after reading."),
        reveal: revealField,
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => asResult(await browser.consoleLogs(state, input)),
  )

  server.registerTool(
    "browser_network",
    {
      title: "Read network requests",
      description:
        "Read buffered network requests (method, URL, status, duration, failures) captured from one or more tabs.",
      inputSchema: {
        tabId: tabIdField,
        tabIds: tabIdsField,
        failedOnly: z.boolean().optional().describe("Return only 4xx/5xx or failed requests."),
        statusMin: z
          .number()
          .int()
          .min(100)
          .max(599)
          .optional()
          .describe("Minimum HTTP status code."),
        type: z
          .string()
          .optional()
          .describe('Resource type filter, e.g. "Fetch", "XHR", or "Fetch,XHR".'),
        urlFilter: z.string().optional().describe("Case-insensitive substring filter on URL."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Max recent entries (default 50)."),
        clear: z.boolean().optional().describe("Clear the tab network buffer after reading."),
        reveal: revealField,
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => asResult(await browser.networkLogs(state, input)),
  )

  server.registerTool(
    "browser_upload",
    {
      title: "Upload local files",
      description:
        "Attach allow-listed local file(s) to a file input using CDP DOM.setFileInputFiles.",
      inputSchema: {
        tabId: tabIdField,
        ref: refField,
        selector: selectorField,
        files: z.array(z.string().min(1)).min(1).describe("Allow-listed local file paths."),
        waitFor: waitForField,
        observe: observeField,
        reveal: revealField,
      },
    },
    async (input) => asResult(await browser.upload(state, input)),
  )

  server.registerTool(
    "browser_text",
    {
      title: "Read page text",
      description:
        "Read visible text of one or more tabs (optionally scoped to a CSS selector), with secrets redacted by default.",
      inputSchema: {
        tabId: tabIdField,
        tabIds: tabIdsField,
        selector: selectorField,
        maxChars: z
          .number()
          .int()
          .min(100)
          .max(50_000)
          .optional()
          .describe("Max characters to return (default 6000, max 50000)."),
        waitFor: waitForField,
        reveal: revealField,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId, tabIds, selector, maxChars, waitFor, reveal }) =>
      asResult(await browser.text(state, tabId, { tabIds, selector, maxChars, waitFor, reveal })),
  )

  server.registerTool(
    "browser_copy",
    {
      title: "Copy value to local file",
      description:
        "Read the raw value or text of a ref or selector directly into a mode 0600 file, returning only its length so secrets stay out of tool output.",
      inputSchema: {
        tabId: tabIdField,
        ref: refField,
        selector: selectorField,
        out: z.string().describe("Local file path to write the raw value to (mode 0600)."),
      },
    },
    async ({ tabId, ref, selector, out }) =>
      asResult(await browser.copy(state, { tabId, ref, selector, out })),
  )

  server.registerTool(
    "browser_navigate",
    {
      title: "Navigate tab",
      description:
        "Load a URL or perform history navigation (back, forward, reload) in an existing tab and wait for it to settle.",
      inputSchema: {
        tabId: tabIdField,
        url: z
          .string()
          .optional()
          .describe("URL to load. Bare domains are prefixed with https://."),
        action: z
          .enum(["back", "forward", "reload"])
          .optional()
          .describe("Navigate browser history instead of a URL: back, forward, or reload."),
        dialog: dialogField,
        dialogPrompt: dialogPromptField,
        waitFor: waitForField,
        observe: observeField,
        reveal: revealField,
      },
    },
    async ({ tabId, url, action, dialog, dialogPrompt, waitFor, observe, reveal }) =>
      asResult(
        await browser.navigate(state, tabId, url, {
          action,
          dialog,
          dialogPrompt,
          waitFor,
          observe,
          reveal,
        }),
      ),
  )

  server.registerTool(
    "browser_screenshot",
    {
      title: "Screenshot tab",
      description: "Capture one or more tabs as PNG images.",
      inputSchema: {
        tabId: tabIdField,
        tabIds: tabIdsField,
        annotate: z
          .boolean()
          .optional()
          .describe("Draw snapshot ref badges (e1, e2, ...) next to visible elements."),
        waitFor: waitForField,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId, tabIds, annotate, waitFor }) =>
      asResult(await browser.screenshot(state, tabId, { tabIds, annotate, waitFor })),
  )

  server.registerTool(
    "browser_batch",
    {
      title: "Run action batch",
      description:
        "Execute ordered click, type, key, waitFor, navigate, or snapshot steps in one round trip. Stops on first error with failure index and page state.",
      inputSchema: {
        tabId: tabIdField,
        steps: z.array(batchStepSchema).min(1).max(50).describe("Ordered steps (max 50)."),
        observe: observeField,
        cursor: z.boolean().optional().describe("Show cursor animation (default false)."),
        dialog: dialogField,
        dialogPrompt: dialogPromptField,
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60_000)
          .optional()
          .describe("Total time budget in ms (default 30000, max 60000)."),
        reveal: revealField,
      },
    },
    async (input) => asResult(await browser.batch(state, input)),
  )

  server.registerTool(
    "browser_fill",
    {
      title: "Fill form fields",
      description:
        "Fill multiple form fields (optionally replacing existing values and submitting) in one round trip.",
      inputSchema: {
        tabId: tabIdField,
        fields: z
          .array(
            z.object({
              target: batchTargetField.optional(),
              ref: z.string().optional(),
              selector: z.string().optional(),
              targetText: z.string().optional(),
              value: z.string().describe("Value to set or type."),
              replace: z.boolean().optional().describe("Replace existing value (default true)."),
            }),
          )
          .min(1)
          .max(49)
          .describe("Ordered list of fields to fill."),
        submit: z
          .union([z.boolean(), batchTargetField])
          .optional()
          .describe("Set true to press Enter, or pass a button target to click."),
        observe: observeField,
        cursor: z.boolean().optional().describe("Show cursor animation (default false)."),
        dialog: dialogField,
        dialogPrompt: dialogPromptField,
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60_000)
          .optional()
          .describe("Total time budget in ms (default 30000, max 60000)."),
        reveal: revealField,
      },
    },
    async (input) => asResult(await browser.fill(state, input)),
  )

  return server
}
