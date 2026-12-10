import { copyElementValue, keyAction, pointerAction, uploadAction } from "./actions.js"
import { runBatch, runFill } from "./batch.js"
import { attached, clearInflight, delay, ensureAttached } from "./cdp.js"
import { captureScreenshot, captureSnapshot, captureText, observeTab } from "./observe.js"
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

async function navigateTab(tab, params) {
  const raw = String(params?.url ?? "").trim()
  if (!raw) throw new Error("navigate needs a url")
  const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
  await ensureAttached(tab.id).catch(() => false)
  clearInflight(tab.id)
  const sameDoc = isSameDocumentNavigation(tab.url ?? "", url)
  const waitComplete =
    sameDoc || (tab.url === url && url === "about:blank") ? null : waitForNextComplete(tab.id)
  await chrome.tabs.update(tab.id, { url })
  const loaded = waitComplete ? await waitComplete : true
  await ensureAttached(tab.id)
  const settled = await settlePage(tab.id, { maxWaitMs: 2500 })
  if (params?.waitFor) await waitForCondition(tab.id, params.waitFor)
  const observation = await observeTab(tab.id, params?.observe, { settle: false })
  const updated = await chrome.tabs.get(tab.id).catch(() => tab)
  return {
    tabId: tab.id,
    url: updated.url ?? url,
    loaded,
    settled,
    ...(observation ? { observation } : {}),
  }
}

async function snapshot(params) {
  const tab = await resolveTab(params?.tabId)
  const tabId = tab.id
  await waitForLoad(tabId)
  await ensureAttached(tabId)
  if (params?.settle !== false) await settlePage(tabId, { maxWaitMs: 1500 })
  if (params?.waitFor) await waitForCondition(tabId, params.waitFor)
  return captureSnapshot(tabId, params ?? {})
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
      return pointerAction(await resolveTab(params?.tabId), params)
    case "page.key":
      return keyAction(await resolveTab(params?.tabId), params)
    case "page.upload":
      return uploadAction(await resolveTab(params?.tabId), params)
    case "page.batch":
      return runBatch(await resolveTab(params?.tabId), params, navigateTab)
    case "page.fill":
      return runFill(await resolveTab(params?.tabId), params, navigateTab)
    case "page.text": {
      const tab = await resolveTab(params?.tabId)
      await waitForLoad(tab.id)
      await ensureAttached(tab.id)
      if (params?.settle !== false) await settlePage(tab.id, { maxWaitMs: 1500 })
      if (params?.waitFor) await waitForCondition(tab.id, params.waitFor)
      return captureText(tab.id)
    }
    case "page.navigate":
      return navigateTab(await resolveTab(params?.tabId), params)
    case "page.copy":
      return copyElementValue(await resolveTab(params?.tabId), params)
    case "page.screenshot": {
      const tab = await resolveTab(params?.tabId)
      await waitForLoad(tab.id)
      await ensureAttached(tab.id)
      if (params?.settle !== false) await settlePage(tab.id, { maxWaitMs: 1500 })
      if (params?.waitFor) await waitForCondition(tab.id, params.waitFor)
      return captureScreenshot(tab.id, { annotate: params?.annotate === true })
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
