import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { type HttpServer, serveHttp } from "../src/server.ts"

const servers: HttpServer[] = []

const start = async (): Promise<HttpServer> => {
  const dir = await mkdtemp(path.join(tmpdir(), "tabsmith-http-"))
  process.env.TABSMITH_DATA_DIR = dir
  process.env.TABSMITH_PORT = "0"
  const server = await serveHttp({ port: 0 })
  servers.push(server)
  return server
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.stop()
  }
  delete process.env.TABSMITH_DATA_DIR
  delete process.env.TABSMITH_PORT
})

type RpcReply = { readonly result?: unknown; readonly error?: unknown; readonly id?: number }

const post = (server: HttpServer, body: unknown, sessionId?: string) =>
  fetch(server.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
    },
    body: JSON.stringify(body),
  })

const readRpc = async (response: Response): Promise<RpcReply> => {
  const body = await response.text()
  const line = body.split("\n").find((item) => item.startsWith("data: "))
  if (line === undefined) {
    throw new Error(`no SSE data frame in: ${body}`)
  }
  return JSON.parse(line.slice(6)) as RpcReply
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "tabsmith-test", version: "1" },
  },
}

describe("MCP over HTTP", () => {
  test("initializes a session and lists the browser tools", async () => {
    const server = await start()
    const response = await post(server, initialize)
    expect(response.status).toBe(200)

    const sessionId = response.headers.get("mcp-session-id")
    expect(sessionId).toBeString()
    const initialized = await readRpc(response)
    expect(initialized.result).toMatchObject({ serverInfo: { name: "tabsmith" } })

    const listResponse = await post(
      server,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      sessionId ?? "",
    )
    expect(listResponse.status).toBe(200)
    const listed = await readRpc(listResponse)
    const result = listed.result as { tools: Array<{ name: string }> }
    const names = result.tools.map((tool) => tool.name)
    expect(names).toContain("browser_status")
    expect(names).toContain("browser_screenshot")
    expect(names.length).toBeGreaterThanOrEqual(10)
  })

  test("rejects an unknown session id", async () => {
    const server = await start()
    const response = await post(
      server,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "00000000-0000-4000-8000-000000000000",
    )
    expect(response.status).toBe(404)
  })

  test("rejects an SSE stream request without a session", async () => {
    const server = await start()
    const response = await fetch(server.url, { headers: { accept: "text/event-stream" } })
    expect(response.status).toBe(400)
  })

  test("rejects a path other than the MCP endpoint", async () => {
    const server = await start()
    const response = await fetch(new URL("/other", server.url), { method: "POST" })
    expect(response.status).toBe(404)
  })
})
