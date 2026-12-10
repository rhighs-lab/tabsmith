import { attached, cdp, clearInflight, delay, ensureAttached, evaluate, runInPage } from "./cdp.js"
import {
  isSameDocumentNavigation,
  settlePage,
  waitForCondition,
  waitForLoad,
  waitForNextComplete,
} from "./settle.js"

const DEFAULT_PORT = 47389
const RECONNECT_ALARM = "tabsmith-browser-reconnect"
const GROUP_TITLE = "Tabsmith"
const REF_PATTERN = /^e\d{1,4}$/

let socket = null
let pendingPairCode = null
let reconnectDelay = 1000
let connecting = false
let lastAgentTabId = null
let status = { phase: "idle", paired: false, connected: false, error: null, bridgePort: DEFAULT_PORT }

async function settings() {
  const stored = await chrome.storage.local.get(["port", "token"])
  const port = typeof stored.port === "number" && stored.port > 0 && stored.port < 65536 ? stored.port : DEFAULT_PORT
  const token = typeof stored.token === "string" && stored.token.length > 0 ? stored.token : null
  return { port, token }
}

function publish(patch) {
  status = { ...status, ...patch }
}

function send(payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload))
    return true
  }
  return false
}

function hello() {
  send({
    t: "hello",
    version: chrome.runtime.getManifest().version,
    browser: navigator.userAgent,
    capabilities: ["page.text", "page.navigate", "page.pointer.selector", "page.screenshot"],
  })
}

async function connect() {
  if (connecting) return
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return
  connecting = true
  try {
    await openSocket()
  } finally {
    connecting = false
  }
}

async function openSocket() {
  const { port, token } = await settings()
  publish({ bridgePort: port, phase: "connecting", error: null, paired: Boolean(token) })

  let ws
  try {
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  } catch (error) {
    publish({ phase: "error", connected: false, error: String(error) })
    return
  }
  socket = ws

  ws.onopen = () => {
    reconnectDelay = 1000
    publish({ connected: true, phase: token ? "connected" : "unpaired", error: null })
    if (pendingPairCode) {
      const code = pendingPairCode
      pendingPairCode = null
      send({ t: "pair", code })
      return
    }
    if (token) send({ t: "auth", token })
  }

  ws.onmessage = async (event) => {
    let message
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    switch (message.t) {
      case "ping":
        send({ t: "pong" })
        return
      case "pong":
        return
      case "auth-ok":
        publish({ paired: true, phase: "connected", error: null })
        hello()
        return
      case "pair-ok":
        await chrome.storage.local.set({ token: message.token })
        publish({ paired: true, phase: "connected", error: null })
        hello()
        return
      case "pair-url":
        publish({ phase: "pairing", error: null })
        await chrome.tabs.create({ url: message.url })
        return
      case "pair-denied":
        publish({ phase: "unpaired", paired: false, error: "pairing denied" })
        return
      case "auth-fail":
        publish({ phase: "error", connected: false, paired: false, error: message.reason ?? "authentication failed" })
        return
      case "req": {
        try {
          const result = await handleRequest(message.method, message.params)
          send({ t: "res", id: message.id, ok: true, result })
        } catch (error) {
          send({ t: "res", id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      default:
        return
    }
  }

  ws.onclose = () => {
    if (socket !== ws) return
    socket = null
    publish({ connected: false, phase: status.paired ? "unpaired" : "error" })
    scheduleReconnect()
  }

  ws.onerror = () => {
    if (socket !== ws) return
    publish({ error: "bridge unreachable — is tabsmith running?" })
  }
}

function scheduleReconnect() {
  setTimeout(() => {
    void connect()
  }, reconnectDelay)
  reconnectDelay = Math.min(reconnectDelay * 2, 30_000)
}

async function pair(code) {
  const trimmed = String(code ?? "").trim()
  if (!trimmed) throw new Error("pairing code is required")
  if (socket && socket.readyState === WebSocket.OPEN) {
    send({ t: "pair", code: trimmed })
    return
  }
  pendingPairCode = trimmed
  await connect()
}

async function waitForOpen(timeoutMs = 5_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (socket && socket.readyState === WebSocket.OPEN) return
    await delay(100)
  }
  throw new Error("bridge did not open")
}

async function requestApproval() {
  await connect()
  await waitForOpen()
  send({ t: "pair-request" })
}

async function resolveTab(tabId) {
  if (typeof tabId === "number") {
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (!tab) throw new Error(`tab ${tabId} not found`)
    return tab
  }
  if (lastAgentTabId !== null) {
    const tab = await chrome.tabs.get(lastAgentTabId).catch(() => null)
    if (tab) return tab
    lastAgentTabId = null
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (!active) throw new Error("no active tab to act on")
  return active
}

async function ensureGroup(windowId, tabId) {
  const groups = await chrome.tabGroups.query({ windowId })
  const existing = groups.find((group) => group.title === GROUP_TITLE)
  if (existing) {
    await chrome.tabs.group({ tabIds: [tabId], groupId: existing.id })
    return existing.id
  }
  const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } })
  await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "yellow", collapsed: false })
  return groupId
}

async function moveCursor(tabId, x, y, label) {
  try {
    await runInPage(tabId, "cursor")
    await evaluate(
      tabId,
      `window.__tabsmithCursor && window.__tabsmithCursor.move(${x}, ${y}, ${JSON.stringify(label ?? "")})`,
    )
    return true
  } catch {
    return false
  }
}

async function rippleCursor(tabId, x, y) {
  try {
    await evaluate(tabId, `window.__tabsmithCursor && window.__tabsmithCursor.ripple(${x}, ${y})`)
  } catch {
    return false
  }
  return true
}

async function pointer(params) {
  const tab = await resolveTab(params?.tabId)
  const tabId = tab.id
  await ensureAttached(tabId)
  const point = await resolvePoint(tabId, params)
  const useCursor = params?.cursor !== false

  const cursorShown = useCursor ? await moveCursor(tabId, point.x, point.y, point.label) : false
  if (cursorShown) await delay(420)
  await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y })

  let clicked = false
  if (params?.click) {
    if (cursorShown) await rippleCursor(tabId, point.x, point.y)
    await cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    })
    await delay(useCursor ? 40 : 15)
    await cdp(tabId, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    })
    clicked = true
    await delay(useCursor ? 150 : 20)
    await waitForLoad(tabId)
  }

  if (typeof params?.text === "string" && params.text.length > 0) {
    await cdp(tabId, "Input.insertText", { text: params.text })
  }

  if (params?.waitFor) {
    await waitForCondition(tabId, params.waitFor)
  }

  return { tabId, x: point.x, y: point.y, clicked, target: point.label }
}

const cleanLabel = (source) => `String(${source}).split(" ").filter(Boolean).join(" ").slice(0, 60)`

async function resolvePoint(tabId, params) {
  if (typeof params?.x === "number" && typeof params?.y === "number") {
    return { x: Math.round(params.x), y: Math.round(params.y), label: "coordinates" }
  }

  let finder
  if (typeof params?.ref === "string") {
    if (!REF_PATTERN.test(params.ref)) throw new Error("invalid ref — take a fresh snapshot")
    finder = `document.querySelector('[data-tabsmith-ref="${params.ref}"]')`
  } else if (typeof params?.selector === "string") {
    finder = `document.querySelector(${JSON.stringify(params.selector)})`
  } else {
    throw new Error("pointer needs x/y, a ref from snapshot, or a selector")
  }

  const point = await evaluate(
    tabId,
    `(async () => {
      const el = ${finder}
      if (!el) return null
      let rect = el.getBoundingClientRect()
      const inView =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.top >= 0 &&
        rect.left >= 0 &&
        rect.bottom <= window.innerHeight &&
        rect.right <= window.innerWidth
      if (!inView) {
        el.scrollIntoView({ block: "center", inline: "center" })
        await new Promise((resolve) => setTimeout(resolve, 60))
        rect = el.getBoundingClientRect()
      }
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
        label: ${cleanLabel('el.innerText || el.value || el.getAttribute("aria-label") || el.tagName || ""')},
      }
    })()`,
    true,
  )
  if (!point) throw new Error("target not found — take a fresh snapshot")
  return point
}

async function snapshot(params) {
  const tab = await resolveTab(params?.tabId)
  const tabId = tab.id
  await waitForLoad(tabId)
  await ensureAttached(tabId)
  if (params?.settle !== false) await settlePage(tabId, { maxWaitMs: 1500 })
  if (params?.waitFor) await waitForCondition(tabId, params.waitFor)
  return runInPage(tabId, "snapshot")
}

async function handleRequest(method, params) {
  switch (method) {
    case "status":
      return {
        version: chrome.runtime.getManifest().version,
        browser: navigator.userAgent,
        port: status.bridgePort,
        attached: [...attached],
      }
    case "tabs.list": {
      const tabs = await chrome.tabs.query({})
      return tabs.map((tab) => ({
        id: tab.id,
        windowId: tab.windowId,
        active: tab.active,
        pinned: tab.pinned,
        groupId: tab.groupId,
        title: tab.title,
        url: tab.url,
      }))
    }
    case "tabs.open": {
      const raw = typeof params?.url === "string" && params.url.trim() ? params.url.trim() : "about:blank"
      const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
      const tab = await chrome.tabs.create({ url, active: params?.active !== false })
      lastAgentTabId = tab.id ?? null
      if (tab.id !== undefined) await waitForLoad(tab.id)
      let groupId = null
      try {
        groupId = await ensureGroup(tab.windowId, tab.id)
      } catch {
        groupId = null
      }
      return { id: tab.id, windowId: tab.windowId, url: tab.url ?? url, active: tab.active, groupId }
    }
    case "tabs.group": {
      const tab = await resolveTab(params?.tabId)
      const groupId = await ensureGroup(tab.windowId, tab.id)
      return { tabId: tab.id, groupId }
    }
    case "page.snapshot":
      return snapshot(params)
    case "page.pointer":
      return pointer(params)
    case "page.text": {
      const tab = await resolveTab(params?.tabId)
      await waitForLoad(tab.id)
      await ensureAttached(tab.id)
      if (params?.settle !== false) await settlePage(tab.id, { maxWaitMs: 1500 })
      if (params?.waitFor) await waitForCondition(tab.id, params.waitFor)
      const current = await chrome.tabs.get(tab.id).catch(() => tab)
      const text = await evaluate(
        tab.id,
        `(() => { const body = document.body; if (!body) return ""; return String(body.innerText || "").slice(0, 12000) })()`,
      )
      return { title: current.title ?? "", url: current.url ?? "", text: text ?? "" }
    }
    case "page.navigate": {
      const tab = await resolveTab(params?.tabId)
      const raw = String(params?.url ?? "").trim()
      if (!raw) throw new Error("navigate needs a url")
      const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
      await ensureAttached(tab.id).catch(() => false)
      clearInflight(tab.id)
      const sameDoc = isSameDocumentNavigation(tab.url ?? "", url)
      const waitComplete =
        sameDoc || (tab.url === url && url === "about:blank")
          ? null
          : waitForNextComplete(tab.id)
      await chrome.tabs.update(tab.id, { url })
      const loaded = waitComplete ? await waitComplete : true
      await ensureAttached(tab.id)
      const settled = await settlePage(tab.id, { maxWaitMs: 2500 })
      if (params?.waitFor) await waitForCondition(tab.id, params.waitFor)
      const updated = await chrome.tabs.get(tab.id).catch(() => tab)
      return { tabId: tab.id, url: updated.url ?? url, loaded, settled }
    }
    case "page.screenshot": {
      const tab = await resolveTab(params?.tabId)
      await waitForLoad(tab.id)
      await ensureAttached(tab.id)
      if (params?.settle !== false) await settlePage(tab.id, { maxWaitMs: 1500 })
      if (params?.waitFor) await waitForCondition(tab.id, params.waitFor)
      const shot = await cdp(tab.id, "Page.captureScreenshot", { format: "png" })
      return { tabId: tab.id, data: shot.data }
    }
    case "extension.reload":
      setTimeout(() => chrome.runtime.reload(), 50)
      return { reloading: true }
    default:
      throw new Error(`unknown method: ${method}`)
  }
}

chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) void connect()
})
chrome.runtime.onStartup.addListener(() => void connect())
chrome.runtime.onInstalled.addListener(() => void connect())

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") return false
  switch (message.type) {
    case "status":
      if (!socket) void connect()
      sendResponse(status)
      return false
    case "pair":
      pair(message.code)
        .then(() => sendResponse({ ok: true, status }))
        .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      return true
    case "pair-request":
      requestApproval()
        .then(() => sendResponse({ ok: true, status }))
        .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      return true
    case "reconnect":
      try {
        socket?.close()
      } catch {
        socket = null
      }
      socket = null
      void connect()
      sendResponse({ ok: true })
      return false
    case "forget":
      chrome.storage.local.remove("token").then(() => {
        publish({ paired: false })
        sendResponse({ ok: true })
      })
      return true
    default:
      return false
  }
})

void connect()
