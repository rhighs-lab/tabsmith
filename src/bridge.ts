import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto"

export type BridgeEvent = { readonly name: string; readonly data: unknown }

export type ExtensionInfo = {
  readonly version?: string
  readonly browser?: string
  /** Operational metadata only; capabilities never grant bridge authorization. */
  readonly capabilities?: readonly string[]
}

export type PairingCode = {
  readonly code: string
  readonly expiresAt: number
}

export interface BridgeOptions {
  readonly port: number
  readonly extensionOrigin: string
  /** Durable token; absent until the first successful pairing. */
  readonly token?: string
  /** Persists a newly issued token (plugin storage). */
  readonly onToken?: (token: string) => void | Promise<void>
  /**
   * Enables the loopback control RPC under POST /rpc with this bearer token:
   * sibling local MCP servers forward status, pairing and requests through it.
   */
  readonly controlToken?: string
  readonly onEvent?: (event: BridgeEvent) => void
  readonly authTimeoutMs?: number
  readonly requestTimeoutMs?: number
  readonly heartbeatMs?: number
  readonly staleMs?: number
  readonly now?: () => number
  readonly log?: (message: string) => void
}

export interface Bridge {
  readonly port: number
  readonly connected: boolean
  readonly paired: boolean
  readonly extension: ExtensionInfo | undefined
  /** Recent connection/auth activity, newest last (bounded). */
  readonly events: readonly string[]
  start(): Promise<void>
  stop(): Promise<void>
  /** Issues a fresh one-time pairing code, replacing any previous one. */
  pair(): PairingCode
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>
}

type SocketData = {
  authed: boolean
  lastSeen: number
}

type Pending = {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly socket: Bun.ServerWebSocket<SocketData>
}

type PairApproval = {
  readonly socket: Bun.ServerWebSocket<SocketData>
  readonly token: string
  readonly expiresAt: number
}

const DEFAULT_AUTH_TIMEOUT_MS = 10_000
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_HEARTBEAT_MS = 20_000
const DEFAULT_STALE_MS = 60_000
const PAIRING_TTL_MS = 300_000
/** Extension methods a sibling location may forward over the control RPC. */
const FORWARDABLE = new Set([
  "tabs.list",
  "tabs.open",
  "tabs.group",
  "page.snapshot",
  "page.pointer",
  "page.text",
  "page.navigate",
  "page.screenshot",
])

export const EXTENSION_CAPABILITIES = [
  "page.text",
  "page.navigate",
  "page.pointer.selector",
  "page.screenshot",
] as const

export const isStaleExtension = (extension: ExtensionInfo | undefined): boolean =>
  extension !== undefined &&
  EXTENSION_CAPABILITIES.some((cap) => !extension.capabilities?.includes(cap))

const STALE_FAILURE = /unknown method|before initialization/

const requiredCapability = (method: string, params: unknown): string | undefined => {
  if (method === "page.text") return "page.text"
  if (method === "page.navigate") return "page.navigate"
  if (method === "page.screenshot") return "page.screenshot"
  if (method !== "page.pointer" || !params || typeof params !== "object") return
  if (
    "x" in params &&
    typeof params.x === "number" &&
    "y" in params &&
    typeof params.y === "number"
  )
    return
  if ("ref" in params && typeof params.ref === "string") return
  if ("selector" in params && typeof params.selector === "string") return "page.pointer.selector"
}

const staleExtensionError = (capability: string, extension: ExtensionInfo | undefined): Error => {
  const version = extension?.version ? ` (${extension.version})` : ""
  return new Error(
    `browser bridge: loaded unpacked extension${version} is stale or did not finish its capability handshake; reload Tabsmith Browser Bridge from the extension directory, then reconnect (missing ${capability})`,
  )
}

const digest = (value: string): Buffer => createHash("sha256").update(value).digest()

/** Constant-time comparison over equal-length digests. */
function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b))
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object"

export function createBridge(options: BridgeOptions): Bridge {
  const now = options.now ?? (() => Date.now())
  const authTimeoutMs = options.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const log = options.log ?? (() => {})

  let token = options.token
  let server: Bun.Server<SocketData> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let pairing: PairingCode | undefined
  let extension: ExtensionInfo | undefined
  let authedSocket: Bun.ServerWebSocket<SocketData> | undefined
  const pending = new Map<string, Pending>()
  const approvals = new Map<string, PairApproval>()
  const events: string[] = []
  let sequence = 0

  const record = (message: string) => {
    events.push(`${new Date().toISOString().slice(11, 19)} ${message}`)
    if (events.length > 12) events.splice(0, events.length - 12)
    log(message)
  }

  const send = (socket: Bun.ServerWebSocket<SocketData>, payload: unknown) => {
    try {
      socket.send(JSON.stringify(payload))
    } catch {
      // A send can race with socket teardown; dropping the payload is safe.
    }
  }

  const failPending = (error: Error) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
      pending.delete(id)
    }
  }

  const failSocketPending = (socket: Bun.ServerWebSocket<SocketData>, error: Error) => {
    for (const [id, entry] of pending) {
      if (entry.socket !== socket) continue
      clearTimeout(entry.timer)
      entry.reject(error)
      pending.delete(id)
    }
  }

  const closeUnauthenticated = (socket: Bun.ServerWebSocket<SocketData>, reason: string) => {
    record(`rejected: ${reason}`)
    send(socket, { t: "auth-fail", reason })
    try {
      socket.close(1008, reason)
    } catch {
      // WebSocket teardown can race with close; no recovery is needed.
    }
  }

  const acceptSocket = (socket: Bun.ServerWebSocket<SocketData>) => {
    const previous = authedSocket
    socket.data.authed = true
    authedSocket = socket
    if (previous && previous !== socket) {
      extension = undefined
      failSocketPending(previous, new Error("browser bridge: extension connection replaced"))
      try {
        previous.close(1001, "replaced by a new connection")
      } catch {
        // WebSocket teardown can race with close; no recovery is needed.
      }
    }
  }

  const issueToken = async (socket: Bun.ServerWebSocket<SocketData>): Promise<string> => {
    if (!token) {
      token = randomBytes(32).toString("hex")
      await options.onToken?.(token)
    }
    acceptSocket(socket)
    send(socket, { t: "pair-ok", token })
    record("extension paired")
    return token
  }

  const handlePair = async (socket: Bun.ServerWebSocket<SocketData>, code: string) => {
    const active = pairing
    if (!active || now() > active.expiresAt || !sameSecret(code.trim(), active.code)) {
      closeUnauthenticated(socket, "invalid or expired pairing code")
      return
    }
    pairing = undefined
    await issueToken(socket)
  }

  const handlePairRequest = (socket: Bun.ServerWebSocket<SocketData>) => {
    const id = randomBytes(16).toString("hex")
    const approval = randomBytes(24).toString("hex")
    approvals.set(id, { socket, token: approval, expiresAt: now() + PAIRING_TTL_MS })
    const port = server?.port ?? options.port
    send(socket, {
      t: "pair-url",
      url: `http://127.0.0.1:${port}/pair/${id}?token=${approval}`,
      expiresAt: now() + PAIRING_TTL_MS,
    })
    record("pairing approval requested")
  }

  const handleAuth = (socket: Bun.ServerWebSocket<SocketData>, candidate: string) => {
    if (!token || !sameSecret(candidate, token)) {
      closeUnauthenticated(socket, "invalid token")
      return
    }
    acceptSocket(socket)
    send(socket, { t: "auth-ok" })
    record("extension authenticated")
  }

  const handleMessage = (socket: Bun.ServerWebSocket<SocketData>, raw: string | Buffer) => {
    socket.data.lastSeen = now()
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(typeof raw === "string" ? raw : raw.toString())
      if (!isRecord(parsed)) return
      message = parsed
    } catch {
      return
    }

    if (!socket.data.authed) {
      if (message.t === "auth" && typeof message.token === "string") {
        handleAuth(socket, message.token)
        return
      }
      if (message.t === "pair" && typeof message.code === "string") {
        void handlePair(socket, message.code)
        return
      }
      if (message.t === "pair-request") {
        handlePairRequest(socket)
        return
      }
      closeUnauthenticated(socket, "authentication required")
      return
    }

    if (socket !== authedSocket) return

    switch (message.t) {
      case "hello":
        extension = {
          ...(typeof message.version === "string" ? { version: message.version } : {}),
          ...(typeof message.browser === "string" ? { browser: message.browser } : {}),
          ...(Array.isArray(message.capabilities)
            ? { capabilities: message.capabilities.filter((item) => typeof item === "string") }
            : {}),
        }
        return
      case "ping":
        send(socket, { t: "pong" })
        return
      case "pong":
        return
      case "event":
        if (typeof message.name === "string")
          options.onEvent?.({ name: message.name, data: message.data })
        return
      case "res": {
        const id = String(message.id)
        const entry = pending.get(id)
        if (!entry) return
        pending.delete(id)
        clearTimeout(entry.timer)
        if (message.ok) {
          entry.resolve(message.result)
          return
        }
        const failure =
          typeof message.error === "string" ? message.error : "browser bridge: extension error"
        entry.reject(
          new Error(
            STALE_FAILURE.test(failure)
              ? `${failure}; the loaded extension build looks stale, reload Tabsmith Browser Bridge at chrome://extensions`
              : failure,
          ),
        )
        return
      }
      default:
        return
    }
  }

  const approvalHtml = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Tabsmith</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#08080a;color:#f4f4f5;font:15px/1.5 -apple-system,system-ui,sans-serif}
main{width:min(420px,calc(100% - 40px));padding:28px;border:1px solid #2c2c36;border-radius:18px;background:#0f0f12}
h1{font-size:18px;margin:0 0 6px}p{color:#a4a4ad;margin:0 0 20px}
button{font:inherit;padding:9px 14px;border-radius:9px;border:0;cursor:pointer}
.allow{background:#ef6642;color:#160b06}.deny{background:#26262a;color:#d4d4d8;margin-left:8px}
code{color:#a4a4ad}.ok{color:#9cda7c}
</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`

  const pairPage = (id: string, token: string, message = "") => {
    const action = `/pair/${id}`
    const body = `${message}
<p>The Tabsmith Browser Bridge extension is asking to control this Chrome profile. It will be able to open tabs, click, type, and read pages you are signed into.</p>
<form method="post" action="${action}">
<input type="hidden" name="token" value="${token}">
<button class="allow" name="decision" value="allow">Allow Tabsmith</button>
<button class="deny" name="decision" value="deny">Deny</button>
</form>
<p style="margin-top:18px">Only approve if you just clicked Connect in the Tabsmith extension.</p>`
    return approvalHtml("Connect Tabsmith", body)
  }

  const handlePairPage = async (request: Request, url: URL): Promise<Response> => {
    const id = url.pathname.slice("/pair/".length)
    const entry = approvals.get(id)
    if (!entry || now() > entry.expiresAt) {
      approvals.delete(id)
      return new Response(
        approvalHtml(
          "Link expired",
          "<p>This pairing link is no longer valid. Click Connect in the extension again.</p>",
        ),
        {
          status: 410,
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      )
    }

    let presented = url.searchParams.get("token") ?? ""
    let decision: string | undefined
    if (request.method === "POST") {
      const form = await request.formData().catch(() => undefined)
      if (!form) return new Response("bad request", { status: 400 })
      presented = String(form.get("token") ?? "")
      decision = String(form.get("decision") ?? "")
    }
    if (!presented || !sameSecret(presented, entry.token)) {
      return new Response("forbidden", { status: 403 })
    }

    if (request.method === "GET") {
      return new Response(pairPage(id, entry.token), {
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    }

    if (decision === "deny") {
      send(entry.socket, { t: "pair-denied" })
      approvals.delete(id)
      return new Response(
        approvalHtml(
          "Request denied",
          '<p class="ok">The extension was not connected. You can close this tab.</p>',
        ),
        { headers: { "content-type": "text/html; charset=utf-8" } },
      )
    }

    if (decision !== "allow") return new Response("bad request", { status: 400 })

    await issueToken(entry.socket)
    approvals.delete(id)
    return new Response(
      approvalHtml(
        "Connected",
        '<p class="ok">Tabsmith is connected. You can close this tab.</p><script>setTimeout(()=>window.close(),1200)</script>',
      ),
      { headers: { "content-type": "text/html; charset=utf-8" } },
    )
  }

  const issuePairing = (): PairingCode => {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0")
    pairing = { code, expiresAt: now() + PAIRING_TTL_MS }
    return pairing
  }

  const dispatch = <T>(method: string, params?: unknown, timeoutMs?: number): Promise<T> => {
    const socket = authedSocket
    if (!socket) return Promise.reject(new Error("browser bridge: extension not connected"))
    const capability = requiredCapability(method, params)
    if (capability && !extension?.capabilities?.includes(capability)) {
      return Promise.reject(staleExtensionError(capability, extension))
    }
    const id = `r${++sequence}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`browser bridge: ${method} timed out`))
      }, timeoutMs ?? requestTimeoutMs)
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer, socket })
      send(socket, { t: "req", id, method, params })
    })
  }

  const json = (payload: unknown, status = 200) => Response.json(payload, { status })

  const handleControl = async (request: Request): Promise<Response> => {
    const controlToken = options.controlToken
    if (!controlToken) return new Response("not found", { status: 404 })
    if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405)
    const header = request.headers.get("authorization") ?? ""
    const presented = header.startsWith("Bearer ") ? header.slice(7) : ""
    if (!presented || !sameSecret(presented, controlToken))
      return json({ ok: false, error: "unauthorized" }, 401)
    if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) {
      return json({ ok: false, error: "unsupported media type" }, 415)
    }

    let body: Record<string, unknown>
    try {
      const parsed: unknown = await request.json()
      if (!isRecord(parsed)) return json({ ok: false, error: "bad request" }, 400)
      body = parsed
    } catch {
      return json({ ok: false, error: "bad request" }, 400)
    }

    if (body.op === "status") {
      return json({
        ok: true,
        result: {
          port: server?.port ?? options.port,
          connected: authedSocket !== undefined,
          paired: token !== undefined,
          ...(extension === undefined ? {} : { extension }),
          events: events.slice(-6),
        },
      })
    }

    if (body.op === "pair") return json({ ok: true, result: issuePairing() })

    if (body.op === "request") {
      const method = typeof body.method === "string" ? body.method : ""
      if (!FORWARDABLE.has(method))
        return json({ ok: false, error: `method not allowed: ${method}` }, 400)
      try {
        return json({ ok: true, result: await dispatch(method, body.params) })
      } catch (error) {
        return json({ ok: false, error: describe(error) })
      }
    }

    return json({ ok: false, error: "unknown op" }, 400)
  }

  return {
    get port() {
      return server?.port ?? options.port
    },
    get connected() {
      return authedSocket !== undefined
    },
    get paired() {
      return token !== undefined
    },
    get extension() {
      return extension
    },
    get events() {
      return [...events]
    },

    async start() {
      if (server) return
      try {
        server = Bun.serve<SocketData>({
          hostname: "127.0.0.1",
          port: options.port,
          fetch(request, srv) {
            const url = new URL(request.url)
            if (url.pathname.startsWith("/pair/")) return handlePairPage(request, url)
            if (url.pathname === "/rpc") return handleControl(request)
            if (url.pathname !== "/ws") return new Response("not found", { status: 404 })
            const origin = request.headers.get("origin") ?? ""
            if (origin !== options.extensionOrigin)
              return new Response("forbidden", { status: 403 })
            if (srv.upgrade(request, { data: { authed: false, lastSeen: now() } })) return undefined
            return new Response("upgrade failed", { status: 400 })
          },
          websocket: {
            open(socket) {
              record("extension socket opened")
              setTimeout(() => {
                if (!socket.data.authed) closeUnauthenticated(socket, "authentication timeout")
              }, authTimeoutMs)
            },
            message: handleMessage,
            close(socket) {
              record("extension socket closed")
              for (const [id, entry] of approvals) {
                if (entry.socket === socket) approvals.delete(id)
              }
              if (socket !== authedSocket) return
              authedSocket = undefined
              extension = undefined
              failPending(new Error("browser bridge: extension disconnected"))
            },
          },
        })
      } catch (error) {
        throw new Error(
          `browser bridge: cannot listen on 127.0.0.1:${options.port} (${describe(error)})`,
        )
      }
      heartbeat = setInterval(() => {
        const socket = authedSocket
        if (!socket) return
        if (now() - socket.data.lastSeen > staleMs) {
          try {
            socket.close(1001, "stale")
          } catch {
            // WebSocket teardown can race with close; no recovery is needed.
          }
          return
        }
        send(socket, { t: "ping" })
      }, heartbeatMs)
      heartbeat.unref?.()
      log(`listening on 127.0.0.1:${server.port}`)
    },

    async stop() {
      if (heartbeat) {
        clearInterval(heartbeat)
        heartbeat = undefined
      }
      approvals.clear()
      failPending(new Error("browser bridge: stopped"))
      const socket = authedSocket
      authedSocket = undefined
      extension = undefined
      if (socket) {
        try {
          socket.close(1001, "bridge stopped")
        } catch {
          // WebSocket teardown can race with close; no recovery is needed.
        }
      }
      const running = server
      server = undefined
      if (running) await running.stop(true)
    },

    pair: issuePairing,
    request: dispatch,
  }
}
