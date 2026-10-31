import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { Effect } from "effect"
import { z } from "zod"
import { asPromiseChannel, createBrowserChannel } from "./channel.ts"
import { bridgePort, EXTENSION_ORIGIN, stateFile, storageFile } from "./config.ts"
import { createFileStorage } from "./storage.ts"
import type { ToolResult } from "./tools.ts"
import * as browser from "./tools.ts"

const VERSION = "0.1.0"
const TOKEN_KEY = "extension-token"

const asResult = (result: ToolResult) => ({ content: result.content })

// MCP owns stdout; every runtime log goes to stderr.
const log = (message: string) => console.error(`[tabsmith] ${message}`)

export async function start(): Promise<void> {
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

  const state: browser.ToolState = { channel }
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
        "List interactive elements on the page with stable refs (e1, e2, ...). Use a ref with browser_pointer instead of guessing selectors.",
      inputSchema: {
        tabId: z
          .number()
          .int()
          .optional()
          .describe("Tab id. Defaults to the last agent tab, then the active tab."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId }) => asResult(await browser.snapshot(state, tabId)),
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
        text: z.string().optional().describe("Type this text after moving or clicking."),
      },
    },
    async (input) => asResult(await browser.pointer(state, input)),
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
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId }) => asResult(await browser.text(state, tabId)),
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
      },
    },
    async ({ tabId, url }) => asResult(await browser.navigate(state, tabId, url)),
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
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tabId }) => asResult(await browser.screenshot(state, tabId)),
  )

  const transport = new StdioServerTransport()
  await server.connect(transport)
  log(
    `MCP server ready on stdio (bridge port ${channel.mode === "unavailable" ? "unavailable" : bridgePort()})`,
  )

  const shutdown = async () => {
    await channel.stop().catch(() => {})
    await server.close().catch(() => {})
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}
