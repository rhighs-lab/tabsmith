import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createBridge } from "../src/bridge.ts"

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const PORT = Number(process.env.E2E_PORT ?? 47389)
const EXTENSION_DIR = fileURLToPath(new URL("../extension", import.meta.url))
const EXTENSION_ID = "moobnapcoklddmjmhbgpmpibpmjfimdd"

const log = (...args) => console.log("[e2e]", ...args)

async function waitFor(fn, { timeoutMs = 20_000, intervalMs = 200, label = "condition" } = {}) {
  const started = Date.now()
  for (;;) {
    const value = await fn().catch(() => undefined)
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

class Cdp {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    socket.addEventListener("message", (event) => {
      let message
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (!message.id || !this.pending.has(message.id)) return
      const { resolve, reject } = this.pending.get(message.id)
      this.pending.delete(message.id)
      if (message.error) reject(new Error(`${message.error.code}: ${message.error.message}`))
      else resolve(message.result)
    })
  }

  static async connect(url) {
    const socket = new WebSocket(url)
    const cdp = new Cdp(socket)
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true })
      socket.addEventListener("error", () => reject(new Error("cdp connect failed")), { once: true })
    })
    return cdp
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  close() {
    try {
      this.socket.close()
    } catch {
      return
    }
  }
}

const profile = await mkdtemp(join(tmpdir(), "scb-e2e-"))
const fixtureServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === "/trusted-types") {
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><title>Trusted Types</title></head><body>
          <button id="tt-btn">Trusted click</button>
          <div id="tt-out">waiting</div>
          <script>
            document.getElementById("tt-btn").addEventListener("click", () => {
              document.getElementById("tt-out").textContent = "clicked-under-trusted-types"
            })
          </script>
        </body></html>`,
        {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "require-trusted-types-for 'script'",
          },
        },
      )
    }
    if (pathname === "/broken-overlay") {
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><title>Broken Overlay</title></head><body>
          <button id="bo-btn">Overlay fail click</button>
          <div id="bo-out">waiting</div>
          <script>
            Element.prototype.attachShadow = () => { throw new Error("shadow DOM blocked") }
            document.getElementById("bo-btn").addEventListener("click", () => {
              document.getElementById("bo-out").textContent = "clicked-despite-overlay-error"
            })
          </script>
        </body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      )
    }
    return new Response("not found", { status: 404 })
  },
})
const fixtureUrl = `http://127.0.0.1:${fixtureServer.port}`
const bridge = createBridge({
  port: PORT,
  extensionOrigin: `chrome-extension://${EXTENSION_ID}`,
  log: (message) => log("bridge:", message),
})
await bridge.start()
log(`bridge listening on 127.0.0.1:${bridge.port}`)

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
)
process.once("exit", () => {
  try {
    chrome.kill("SIGKILL")
  } catch {
    return
  }
})
chrome.stderr.on("data", (chunk) => {
  const line = String(chunk).trim()
  if (line) log("chrome:", line)
})

let cdp
try {
  const portFile = join(profile, "DevToolsActivePort")
  const raw = await waitFor(() => readFile(portFile, "utf8"), { label: "DevToolsActivePort" })
  const debugPort = raw.split("\n")[0]
  const version = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()
  cdp = await Cdp.connect(version.webSocketDebuggerUrl)
  log(`chrome ${version.Browser}, debug port ${debugPort}`)

  const loaded = await cdp.send("Extensions.loadUnpacked", { path: EXTENSION_DIR })
  log(`loaded extension ${loaded.id}`)
  if (loaded.id !== EXTENSION_ID) throw new Error(`extension id mismatch: ${loaded.id} != ${EXTENSION_ID}`)

  const popupUrl = `chrome-extension://${EXTENSION_ID}/popup.html`
  const { targetId } = await cdp.send("Target.createTarget", { url: popupUrl })
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true })
  await waitFor(
    async () =>
      (await cdp.send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }, sessionId)).result
        .value === "complete",
    { label: "popup load" },
  )

  if (bridge.port !== 47389) {
    await cdp.send(
      "Runtime.evaluate",
      { expression: `chrome.storage.local.set({ port: ${bridge.port} })`, awaitPromise: true, returnByValue: true },
      sessionId,
    )
    await cdp.send(
      "Runtime.evaluate",
      { expression: `chrome.runtime.sendMessage({ type: "reconnect" })`, awaitPromise: true, returnByValue: true },
      sessionId,
    )
  }

  const response = await cdp.send(
    "Runtime.evaluate",
    {
      expression: `chrome.runtime.sendMessage({ type: "pair-request" })`,
      awaitPromise: true,
      returnByValue: true,
    },
    sessionId,
  )
  log("popup pair-request response:", JSON.stringify(response.result?.value))

  const pairTarget = await waitFor(
    async () => {
      const { targetInfos } = await cdp.send("Target.getTargets")
      return targetInfos.find((target) => target.url.includes("/pair/"))
    },
    { label: "pair approval page" },
  )
  const pairUrl = pairTarget.url
  log(`pair approval page ${pairUrl}`)
  const approvalPage = await fetch(pairUrl)
  if (!approvalPage.ok) throw new Error(`pair page returned ${approvalPage.status}`)
  const token = new URL(pairUrl).searchParams.get("token")
  if (!token) throw new Error("pair URL has no token")
  const approved = await fetch(pairUrl, {
    method: "POST",
    body: new URLSearchParams({ token, decision: "allow" }),
  })
  if (!approved.ok) throw new Error(`pair approval returned ${approved.status}`)
  log("approved through the local page")

  await waitFor(() => Promise.resolve(bridge.paired && bridge.connected), { label: "paired connection" })
  log("bridge reports paired + connected")

  const status = await bridge.request("status")
  log("extension status:", JSON.stringify(status))

  const tab = await bridge.request("tabs.open", { url: "example.com" })
  log("opened tab:", JSON.stringify(tab))
  if (typeof tab.groupId !== "number") throw new Error(`tab was not grouped (groupId=${tab.groupId})`)

  const snapshot = await bridge.request("page.snapshot", { tabId: tab.id })
  log(`snapshot: ${snapshot.elements.length} element(s)`)
  const link = snapshot.elements.find((element) => element.tag === "a")
  if (!link) throw new Error("no link found on example.com")

  const moved = await bridge.request("page.pointer", { tabId: tab.id, ref: link.ref })
  log("pointer:", JSON.stringify(moved))
  if (typeof moved.x !== "number" || typeof moved.y !== "number") throw new Error("pointer returned no coordinates")

  const page = await bridge.request("page.text", { tabId: tab.id })
  log(`page text: ${String(page.text).slice(0, 60).replaceAll("\n", " ")}…`)

  await bridge.request("page.navigate", { tabId: tab.id, url: `${fixtureUrl}/trusted-types` })
  const ttSnap = await bridge.request("page.snapshot", { tabId: tab.id })
  const ttBtn = ttSnap.elements.find((element) => element.text.includes("Trusted click"))
  if (!ttBtn) throw new Error("trusted-types button not found in snapshot")
  await bridge.request("page.pointer", { tabId: tab.id, ref: ttBtn.ref, click: true })
  const ttText = await bridge.request("page.text", { tabId: tab.id })
  if (!String(ttText.text).includes("clicked-under-trusted-types")) {
    throw new Error(`trusted-types click did not fire: ${ttText.text}`)
  }
  log("trusted-types click ok")

  await bridge.request("page.navigate", { tabId: tab.id, url: `${fixtureUrl}/broken-overlay` })
  const boSnap = await bridge.request("page.snapshot", { tabId: tab.id })
  const boBtn = boSnap.elements.find((element) => element.text.includes("Overlay fail click"))
  if (!boBtn) throw new Error("broken-overlay button not found in snapshot")
  await bridge.request("page.pointer", { tabId: tab.id, ref: boBtn.ref, click: true })
  const boText = await bridge.request("page.text", { tabId: tab.id })
  if (!String(boText.text).includes("clicked-despite-overlay-error")) {
    throw new Error(`click failed when cursor overlay threw: ${boText.text}`)
  }
  log("broken-overlay click ok")

  console.log("\nE2E OK")
} finally {
  cdp?.close()
  chrome.kill("SIGKILL")
  await fixtureServer.stop(true)
  await bridge.stop()
  await rm(profile, { recursive: true, force: true })
}
