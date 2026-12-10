import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { Effect } from "effect"
import { z } from "zod"
import { bestEffort } from "./best-effort.ts"
import { asPromiseChannel, createBrowserChannel } from "./channel.ts"
import { bridgePort, EXTENSION_ORIGIN, stateFile, storageFile, VERSION } from "./config.ts"
import { type HttpServer, startHttpServer } from "./http.ts"
import { createFileStorage } from "./storage.ts"
import type { ToolResult } from "./tools.ts"
import * as browser from "./tools.ts"

export type { HttpServer } from "./http.ts"

const TOKEN_KEY = "extension-token"

const asResult = (result: ToolResult) => ({ content: result.content })

const log = (message: string) => console.error(`[tabsmith] ${message}`)

const observeSchema = z
  .enum(["none", "snapshot", "text", "screenshot"])
  .optional()
  .describe("Settle the page after the action and return a snapshot, text, or screenshot.")

const waitForSchema = z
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

const batchTargetSchema = z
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
  kind: z.enum(["click", "type", "key", "waitFor", "navigate", "snapshot"]),
  target: batchTargetSchema.optional(),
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
  timeoutMs: z.number().int().positive().optional(),
  scope: z.string().optional(),
  filter: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  cursor: z.boolean().optional(),
})

const createState = async (): Promise<browser.ToolState> => {
  const storage = createFileStorage(storageFile())
  const channel = asPromiseChannel(
    await Effect.runPromise(
      createBrowserChannel({
        port: bridgePort(),
        extensionOrigin: EXTENSION_ORIGIN,
        stateFile: stateFile(),
        location: process.cwd(),
        log,
        readExtensionToken: async () => {
          const stored = await storage.get(TOKEN_KEY)
          return typeof stored === "string" && stored.length > 0 ? stored : undefined
        },
        onToken: async (value) => {
          await storage.set(TOKEN_KEY, value)
        },
      }),
    ),
  )
  return { channel }
}

export const createMcpServer = (sharedState: browser.ToolState, sessionId?: string): McpServer => {
  const state: browser.ToolState =
    sessionId === undefined ? sharedState : { ...sharedState, sessionId }
  const server = new McpServer({ name: "tabsmith", version: VERSION })

  server.registerTool(
    "browser_status",
    {
      title: "Browser status",
      description:
        "Check the local bridge and the Chrome extension. Use this first if browser tools fail, and after pairing.",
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
        "Generate a one-time pairing code. The user must open the Tabsmith Browser Bridge Chrome extension, paste the code, and click Pair.",
      inputSchema: {},
    },
    async () => asResult(await browser.pair(state)),
  )

  server.registerTool(
    "browser_tabs",
    {
      title: "List tabs",
      description:
        "List open Chrome tabs with their ids, titles, urls, groups, and which tab is active.",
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
        "Open one URL or several URLs in new Chrome tabs. Tabs join the Tabsmith tab group and are tracked per MCP session.",
      inputSchema: {
        url: z
          .string()
          .optional()
          .describe("Single URL to open. Bare domains are prefixed with https://."),
        urls: z
          .array(z.string().min(1))
          .min(1)
          .optional()
          .describe("Multiple URLs to open concurrently; returns all opened tab ids."),
      },
    },
    async ({ url, urls }) => asResult(await browser.open(state, url, { urls })),
  )

  server.registerTool(
    "browser_group",
    {
      title: "Group tab",
      description: "Move an existing Chrome tab into the Tabsmith tab group.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
      },
    },
    async ({ tabId }) => asResult(await browser.group(state, tabId)),
  )

  server.registerTool(
    "browser_snapshot",
    {
      title: "Snapshot page",
      description:
        "List interactive elements (including ARIA controls, open shadow roots, and same-origin iframes) with stable refs (e1, e2, ...), state, and bounding boxes.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Required when this session has more than one agent tab."),
        tabIds: z
          .array(z.number().int())
          .min(1)
          .optional()
          .describe("Read snapshots from several tabs concurrently."),
        scope: z.string().optional().describe("CSS selector limiting the snapshot subtree."),
        filter: z
          .string()
          .optional()
          .describe("Case-insensitive text filter across labels, roles, tags, and values."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Maximum elements to return (default 200)."),
        waitFor: waitForSchema,
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in snapshot labels."),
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
        "Move the visible cursor to a snapshot ref, CSS selector, or viewport coordinate. Optionally click and type text. Uses real CDP input events.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        ref: z.string().optional().describe('Element ref from browser_snapshot, like "e3".'),
        selector: z.string().optional().describe("CSS selector to target."),
        x: z.number().optional().describe("Viewport x coordinate."),
        y: z.number().optional().describe("Viewport y coordinate."),
        click: z.boolean().optional().describe("Dispatch a real click after moving."),
        clickCount: z
          .number()
          .int()
          .min(1)
          .max(3)
          .optional()
          .describe("Click count: 1 (single), 2 (double), or 3 (triple click)."),
        clipboard: z
          .boolean()
          .optional()
          .describe(
            "Acquire the global clipboard lock and activate the tab briefly for real clipboard buttons.",
          ),
        text: z.string().optional().describe("Type this text after moving or clicking."),
        replace: z
          .boolean()
          .optional()
          .describe("Focus target, select all, clear old content, then insert text."),
        cursor: z
          .boolean()
          .optional()
          .describe("Show animated cursor overlay (false skips animation delay)."),
        waitFor: waitForSchema,
        observe: observeSchema,
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in returned observations."),
      },
    },
    async (input) => asResult(await browser.pointer(state, input)),
  )

  server.registerTool(
    "browser_key",
    {
      title: "Press key or chord",
      description:
        "Dispatch a named keyboard key or modifier chord (Enter, Tab, Escape, Backspace, ArrowDown, Meta+A, Control+A, Shift+Tab) using real CDP keyboard events.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        key: z.string().describe('Key or chord to press, e.g. "Enter", "ArrowDown", "Meta+A".'),
        repeat: z.number().int().min(1).max(20).optional().describe("Repeat count (default 1)."),
        ref: z.string().optional().describe("Optional ref to focus before pressing the key."),
        selector: z
          .string()
          .optional()
          .describe("Optional CSS selector to focus before pressing the key."),
        waitFor: waitForSchema,
        observe: observeSchema,
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in returned observations."),
      },
    },
    async (input) => asResult(await browser.key(state, input)),
  )

  server.registerTool(
    "browser_upload",
    {
      title: "Upload local files",
      description:
        "Attach one or more local files to a file input using CDP DOM.setFileInputFiles. Paths must live inside an allow-listed directory (TABSMITH_UPLOAD_DIRS, ~/Downloads, data/uploads, or cwd).",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        ref: z.string().optional().describe("Element ref of the file input or its label."),
        selector: z
          .string()
          .optional()
          .describe('CSS selector for the file input (defaults to input[type="file"]).'),
        files: z
          .array(z.string().min(1))
          .min(1)
          .describe("Local file paths inside an allow-listed upload directory."),
        waitFor: waitForSchema,
        observe: observeSchema,
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in returned observations."),
      },
    },
    async (input) => asResult(await browser.upload(state, input)),
  )

  server.registerTool(
    "browser_text",
    {
      title: "Read page text",
      description: "Read the visible text of one or more tabs, capped at 6000 characters per tab.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Required when this session has more than one agent tab."),
        tabIds: z
          .array(z.number().int())
          .min(1)
          .optional()
          .describe("Read visible text from several tabs concurrently."),
        waitFor: waitForSchema,
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in page text."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId, tabIds, waitFor, reveal }) =>
      asResult(await browser.text(state, tabId, { tabIds, waitFor, reveal })),
  )

  server.registerTool(
    "browser_copy",
    {
      title: "Copy value to local file",
      description:
        "Read the raw value or text of one ref or selector and write it directly to a local file with mode 0600, returning only its length so secrets stay out of tool output.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        ref: z.string().optional().describe('Element ref from browser_snapshot, like "e3".'),
        selector: z.string().optional().describe("CSS selector to target."),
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
      description: "Load a URL in an existing tab and wait for the page to settle.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        url: z.string().describe("URL to load. Bare domains are prefixed with https://."),
        waitFor: waitForSchema,
        observe: observeSchema,
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in returned observations."),
      },
    },
    async ({ tabId, url, waitFor, observe, reveal }) =>
      asResult(await browser.navigate(state, tabId, url, { waitFor, observe, reveal })),
  )

  server.registerTool(
    "browser_screenshot",
    {
      title: "Screenshot tab",
      description: "Capture one or more tabs as PNG images.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Required when this session has more than one agent tab."),
        tabIds: z
          .array(z.number().int())
          .min(1)
          .optional()
          .describe("Capture screenshots of several tabs concurrently."),
        annotate: z
          .boolean()
          .optional()
          .describe("Draw snapshot ref badges (e1, e2, ...) next to visible elements."),
        waitFor: waitForSchema,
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
        "Execute an ordered list of click, type, key, waitFor, navigate, or snapshot steps in the extension in one round trip. Stops on first error and returns per-step results plus one final observation.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        steps: z
          .array(batchStepSchema)
          .min(1)
          .max(50)
          .describe("Ordered steps to execute (max 50)."),
        observe: observeSchema,
        cursor: z
          .boolean()
          .optional()
          .describe("Show animated cursor during batch steps (default false)."),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60_000)
          .optional()
          .describe("Total time budget in milliseconds (default 30000, max 60000)."),
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in results."),
      },
    },
    async (input) => asResult(await browser.batch(state, input)),
  )

  server.registerTool(
    "browser_fill",
    {
      title: "Fill form fields",
      description:
        "Fill multiple form fields (optionally replacing existing values and submitting) in one round trip using the batch executor.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        fields: z
          .array(
            z.object({
              target: batchTargetSchema.optional(),
              ref: z.string().optional(),
              selector: z.string().optional(),
              targetText: z.string().optional(),
              value: z.string().describe("Text value to type into the field."),
              replace: z
                .boolean()
                .optional()
                .describe("Replace existing field value (default true)."),
            }),
          )
          .min(1)
          .max(49)
          .describe("Ordered list of fields to fill."),
        submit: z
          .union([z.boolean(), batchTargetSchema])
          .optional()
          .describe(
            "Set true to press Enter, or pass a button target (ref, selector, or label) to click.",
          ),
        observe: observeSchema,
        cursor: z
          .boolean()
          .optional()
          .describe("Show animated cursor during form fill (default false)."),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60_000)
          .optional()
          .describe("Total time budget in milliseconds (default 30000, max 60000)."),
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in results."),
      },
    },
    async (input) => asResult(await browser.fill(state, input)),
  )

  return server
}

export async function startStdio(): Promise<void> {
  const state = await createState()
  const server = createMcpServer(state, crypto.randomUUID())
  const transport = new StdioServerTransport()
  await server.connect(transport)
  log(
    `MCP server ready on stdio (bridge port ${state.channel.mode === "unavailable" ? "unavailable" : bridgePort()})`,
  )

  const shutdown = async () => {
    await bestEffort("stopping the channel", () => state.channel.stop())
    await bestEffort("closing the MCP server", () => server.close())
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

export const serveHttp = (
  options: { readonly port?: number; readonly path?: string } = {},
): Promise<HttpServer> => startHttpServer(createState, createMcpServer, options)

export async function startHttp(): Promise<void> {
  const server = await serveHttp()
  log(`MCP server ready over HTTP at ${server.url}`)

  const shutdown = async () => {
    await server.stop()
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}
