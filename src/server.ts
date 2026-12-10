import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { Effect } from "effect"
import { z } from "zod"
import { bestEffort } from "./best-effort.ts"
import { asPromiseChannel, createBrowserChannel } from "./channel.ts"
import {
  bridgePort,
  EXTENSION_ORIGIN,
  mcpHost,
  mcpPath,
  mcpPort,
  stateFile,
  storageFile,
  VERSION,
} from "./config.ts"
import { createFileStorage } from "./storage.ts"
import type { ToolResult } from "./tools.ts"
import * as browser from "./tools.ts"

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

export const createMcpServer = (state: browser.ToolState): McpServer => {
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
      title: "Open tab",
      description:
        "Open a URL in a new Chrome tab. The tab joins the Tabsmith tab group so the user can see what the agent opened.",
      inputSchema: {
        url: z.string().describe("URL to open. Bare domains are prefixed with https://."),
      },
    },
    async ({ url }) => asResult(await browser.open(state, url)),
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
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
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
    async ({ tabId, scope, filter, limit, waitFor, reveal }) =>
      asResult(await browser.snapshot(state, tabId, { scope, filter, limit, waitFor, reveal })),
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
      description: "Read the visible text of a tab, capped at 6000 characters.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        waitFor: waitForSchema,
        reveal: z
          .boolean()
          .optional()
          .describe("Set true to opt out of secret redaction in page text."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId, waitFor, reveal }) =>
      asResult(await browser.text(state, tabId, { waitFor, reveal })),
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
      description: "Capture the visible tab as a PNG image.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
        annotate: z
          .boolean()
          .optional()
          .describe("Draw snapshot ref badges (e1, e2, ...) next to visible elements."),
        waitFor: waitForSchema,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId, annotate, waitFor }) =>
      asResult(await browser.screenshot(state, tabId, { annotate, waitFor })),
  )

  return server
}

export async function startStdio(): Promise<void> {
  const state = await createState()
  const server = createMcpServer(state)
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

type HttpSession = {
  readonly server: McpServer
  readonly transport: WebStandardStreamableHTTPServerTransport
}

const rpcError = (status: number, message: string): Response =>
  Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status })

export type HttpServer = {
  readonly port: number
  readonly url: string
  readonly stop: () => Promise<void>
}

export async function serveHttp(
  options: { readonly port?: number; readonly path?: string } = {},
): Promise<HttpServer> {
  const state = await createState()
  const sessions = new Map<string, HttpSession>()
  const path = options.path ?? mcpPath()

  const openSession = async (): Promise<WebStandardStreamableHTTPServerTransport> => {
    const server = createMcpServer(state)
    const transport: WebStandardStreamableHTTPServerTransport =
      new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (sessionId) => {
          sessions.set(sessionId, { server, transport })
        },
        onsessionclosed: (sessionId) => {
          sessions.delete(sessionId)
        },
      })
    transport.onclose = () => {
      const sessionId = transport.sessionId
      if (sessionId !== undefined) sessions.delete(sessionId)
    }
    await server.connect(transport)
    return transport
  }

  const handle = async (request: Request): Promise<Response> => {
    if (new URL(request.url).pathname !== path) return rpcError(404, "not found")
    const sessionId = request.headers.get("mcp-session-id") ?? undefined

    if (request.method === "POST") {
      if (sessionId === undefined) return (await openSession()).handleRequest(request)
      const session = sessions.get(sessionId)
      if (session === undefined) return rpcError(404, "unknown session")
      return session.transport.handleRequest(request)
    }

    if (request.method === "GET" || request.method === "DELETE") {
      if (sessionId === undefined) return rpcError(400, "missing mcp-session-id")
      const session = sessions.get(sessionId)
      if (session === undefined) return rpcError(400, "unknown mcp-session-id")
      const response = await session.transport.handleRequest(request)
      if (request.method === "DELETE") {
        sessions.delete(sessionId)
        await bestEffort("closing the MCP session", () => session.server.close())
      }
      return response
    }

    return rpcError(405, "method not allowed")
  }

  const http = Bun.serve({
    hostname: mcpHost(),
    port: options.port ?? mcpPort(),
    fetch: handle,
  })

  const stop = async () => {
    for (const session of sessions.values())
      await bestEffort("closing an MCP session", () => session.server.close())
    sessions.clear()
    await http.stop()
    await bestEffort("stopping the channel", () => state.channel.stop())
  }

  const bound = http.port
  if (bound === undefined) {
    await stop()
    throw new Error("the MCP HTTP server did not report a port")
  }
  return { port: bound, url: `http://${mcpHost()}:${bound}${path}`, stop }
}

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
