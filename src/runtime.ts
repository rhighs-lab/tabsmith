import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { Effect } from "effect"
import { bestEffort } from "./best-effort.ts"
import { asPromiseChannel, createBrowserChannel } from "./channel.ts"
import { bridgePort, EXTENSION_ORIGIN, keepTabsOnClose, stateFile, storageFile } from "./config.ts"
import { type HttpServer, startHttpServer } from "./http.ts"
import { createMcpServer, logServer } from "./server.ts"
import { createFileStorage } from "./storage.ts"
import type * as browser from "./tools.ts"

const TOKEN_KEY = "extension-token"

export const createState = async (): Promise<browser.ToolState> => {
  const storage = createFileStorage(storageFile())
  const channel = asPromiseChannel(
    await Effect.runPromise(
      createBrowserChannel({
        port: bridgePort(),
        extensionOrigin: EXTENSION_ORIGIN,
        stateFile: stateFile(),
        location: process.cwd(),
        log: logServer,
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

export async function startStdio(): Promise<void> {
  const state = await createState()
  const sessionId = crypto.randomUUID()
  const server = createMcpServer(state, sessionId)
  const transport = new StdioServerTransport()
  await server.connect(transport)
  logServer(
    `MCP server ready on stdio (bridge port ${state.channel.mode === "unavailable" ? "unavailable" : bridgePort()})`,
  )

  let closing = false
  const shutdown = async () => {
    if (closing) {
      return
    }
    closing = true
    if (!keepTabsOnClose()) {
      await bestEffort("closing stdio session tabs", () =>
        state.channel.request("session.close", { sessionId }, 4_000),
      )
    }
    await bestEffort("stopping the channel", () => state.channel.stop())
    await bestEffort("closing the MCP server", () => server.close())
    process.exit(0)
  }
  transport.onclose = () => {
    void shutdown()
  }
  process.on("SIGINT", () => void shutdown())
  process.on("SIGTERM", () => void shutdown())
}

export const serveHttp = (
  options: { readonly port?: number; readonly path?: string } = {},
): Promise<HttpServer> => startHttpServer(createState, createMcpServer, options)

export async function startHttp(): Promise<void> {
  const server = await serveHttp()
  logServer(`MCP server ready over HTTP at ${server.url}`)

  const shutdown = async () => {
    await server.stop()
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}
