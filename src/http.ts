import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { bestEffort } from "./best-effort.ts"
import { keepTabsOnClose, mcpHost, mcpPath, mcpPort } from "./config.ts"
import type { ToolState } from "./tools.ts"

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

export async function startHttpServer(
  createState: () => Promise<ToolState>,
  createMcpServer: (state: ToolState, sessionId?: string) => McpServer,
  options: { readonly port?: number; readonly path?: string } = {},
): Promise<HttpServer> {
  const state = await createState()
  const sessions = new Map<string, HttpSession>()
  const path = options.path ?? mcpPath()

  const cleanedSessions = new Set<string>()

  const cleanupSessionTabs = async (sessionId: string) => {
    if (keepTabsOnClose() || cleanedSessions.has(sessionId)) {
      return
    }
    cleanedSessions.add(sessionId)
    await bestEffort(`closing tabs for session ${sessionId}`, () =>
      state.channel.request("session.close", { sessionId }, 4_000),
    )
  }

  const openSession = async (): Promise<WebStandardStreamableHTTPServerTransport> => {
    const generatedId = crypto.randomUUID()
    const server = createMcpServer(state, generatedId)
    const transport: WebStandardStreamableHTTPServerTransport =
      new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => generatedId,
        onsessioninitialized: (sessionId) => {
          sessions.set(sessionId, { server, transport })
        },
        onsessionclosed: (sessionId) => {
          sessions.delete(sessionId)
          void cleanupSessionTabs(sessionId)
        },
      })
    transport.onclose = () => {
      const sessionId = transport.sessionId
      if (sessionId !== undefined) {
        sessions.delete(sessionId)
        void cleanupSessionTabs(sessionId)
      }
    }
    await server.connect(transport)
    return transport
  }

  const handle = async (request: Request): Promise<Response> => {
    if (new URL(request.url).pathname !== path) {
      return rpcError(404, "not found")
    }
    const sessionId = request.headers.get("mcp-session-id") ?? undefined

    if (request.method === "POST") {
      if (sessionId === undefined) {
        return (await openSession()).handleRequest(request)
      }
      const session = sessions.get(sessionId)
      if (session === undefined) {
        return rpcError(404, "unknown session")
      }
      return session.transport.handleRequest(request)
    }

    if (request.method === "GET" || request.method === "DELETE") {
      if (sessionId === undefined) {
        return rpcError(400, "missing mcp-session-id")
      }
      const session = sessions.get(sessionId)
      if (session === undefined) {
        return rpcError(400, "unknown mcp-session-id")
      }
      const response = await session.transport.handleRequest(request)
      if (request.method === "DELETE") {
        sessions.delete(sessionId)
        await cleanupSessionTabs(sessionId)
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
    for (const [sessionId, session] of sessions) {
      await cleanupSessionTabs(sessionId)
      await bestEffort("closing an MCP session", () => session.server.close())
    }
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
