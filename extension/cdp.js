import { clearDialogState, hasPendingDialog, onDialogClosed, onDialogOpening } from "./dialogs.js"
import {
  clearTelemetry,
  recordConsoleApi,
  recordException,
  recordNetworkFailed,
  recordNetworkFinished,
  recordNetworkRequest,
  recordNetworkResponse,
} from "./telemetry.js"

export const attached = new Set()

const inflightByTab = new Map()
const activeOpsByTab = new Map()
const idleTimersByTab = new Map()
const pendingDetachByTab = new Map()
const MAX_REQUEST_AGE_MS = 5_000
let idleDetachMs = 60_000
let clipboardTail = Promise.resolve()

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function setIdleDetachMs(ms) {
  if (typeof ms === "number" && Number.isFinite(ms) && ms >= 50) {
    idleDetachMs = Math.round(ms)
    for (const tabId of attached) {
      scheduleIdleDetach(tabId)
    }
  }
}

export function getIdleDetachMs() {
  return idleDetachMs
}

function clearIdleTimer(tabId) {
  const timer = idleTimersByTab.get(tabId)
  if (timer) {
    clearTimeout(timer)
    idleTimersByTab.delete(tabId)
  }
}

export async function detachTab(tabId, force = false) {
  clearIdleTimer(tabId)
  if (!force && (activeOpsByTab.get(tabId) ?? 0) > 0) {
    return
  }
  const existing = pendingDetachByTab.get(tabId)
  if (existing) {
    return existing
  }
  if (!attached.has(tabId)) {
    return
  }
  attached.delete(tabId)
  inflightByTab.delete(tabId)
  const task = chrome.debugger
    .detach({ tabId })
    .catch(() => undefined)
    .finally(() => {
      pendingDetachByTab.delete(tabId)
    })
  pendingDetachByTab.set(tabId, task)
  return task
}

export async function detachAllTabs() {
  const ids = [...attached]
  await Promise.all(ids.map((id) => detachTab(id, true)))
  return ids.length
}

function scheduleIdleDetach(tabId) {
  clearIdleTimer(tabId)
  if (!attached.has(tabId)) {
    return
  }
  if ((activeOpsByTab.get(tabId) ?? 0) > 0) {
    return
  }
  if (hasPendingDialog(tabId)) {
    return
  }
  const timer = setTimeout(() => {
    idleTimersByTab.delete(tabId)
    if ((activeOpsByTab.get(tabId) ?? 0) === 0) {
      void detachTab(tabId)
    }
  }, idleDetachMs)
  idleTimersByTab.set(tabId, timer)
}

export function beginTabWork(tabId) {
  clearIdleTimer(tabId)
  activeOpsByTab.set(tabId, (activeOpsByTab.get(tabId) ?? 0) + 1)
}

export function endTabWork(tabId) {
  const next = Math.max(0, (activeOpsByTab.get(tabId) ?? 1) - 1)
  if (next === 0) {
    activeOpsByTab.delete(tabId)
    scheduleIdleDetach(tabId)
  } else {
    activeOpsByTab.set(tabId, next)
  }
}

export function withClipboardLock(fn) {
  const run = clipboardTail.then(fn, fn)
  clipboardTail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function tabInflight(tabId) {
  let map = inflightByTab.get(tabId)
  if (!map) {
    map = new Map()
    inflightByTab.set(tabId, map)
  }
  return map
}

export function clearInflight(tabId) {
  inflightByTab.delete(tabId)
}

export function inflightCount(tabId) {
  const map = inflightByTab.get(tabId)
  if (!map || map.size === 0) {
    return 0
  }
  const cutoff = Date.now() - MAX_REQUEST_AGE_MS
  for (const [id, started] of map) {
    if (started < cutoff) {
      map.delete(id)
    }
  }
  return map.size
}

export function cdp(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params)
}

export async function ensureAttached(tabId) {
  clearIdleTimer(tabId)
  const detaching = pendingDetachByTab.get(tabId)
  if (detaching) {
    await detaching
  }
  if (attached.has(tabId)) {
    return
  }
  try {
    await chrome.debugger.attach({ tabId }, "1.3")
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!message.includes("Another debugger is already attached")) {
      throw new Error(`cannot attach to tab ${tabId}: ${message}`)
    }
  }
  attached.add(tabId)
  await cdp(tabId, "Page.enable", {}).catch(() => false)
  await cdp(tabId, "Runtime.enable", {}).catch(() => false)
  await cdp(tabId, "Network.enable", {}).catch(() => false)
  await cdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => false)
  if ((activeOpsByTab.get(tabId) ?? 0) === 0) {
    scheduleIdleDetach(tabId)
  }
}

export async function evaluate(tabId, expression, awaitPromise = false) {
  const result = await cdp(tabId, "Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
  })
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails
    throw new Error(detail.exception?.description ?? detail.text ?? "page evaluation failed")
  }
  return result.result?.value
}

export async function injectedScript(name) {
  const response = await fetch(chrome.runtime.getURL(`injected/${name}.js`), { cache: "no-store" })
  if (!response.ok) {
    throw new Error(`injected script ${name} failed (${response.status})`)
  }
  return (await response.text()).replace(/^\s*;+/, "")
}

export async function runInPage(tabId, name) {
  return evaluate(tabId, await injectedScript(name))
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId
  if (typeof tabId !== "number") {
    return
  }
  if (method === "Runtime.consoleAPICalled") {
    recordConsoleApi(tabId, params)
    return
  }
  if (method === "Runtime.exceptionThrown") {
    recordException(tabId, params)
    return
  }
  if (method === "Network.requestWillBeSent") {
    recordNetworkRequest(tabId, params)
    const type = params?.type
    if (type === "Fetch" || type === "XHR") {
      tabInflight(tabId).set(params.requestId, Date.now())
    }
    return
  }
  if (method === "Network.responseReceived") {
    recordNetworkResponse(tabId, params)
    if (params?.response?.mimeType === "text/event-stream") {
      inflightByTab.get(tabId)?.delete(params.requestId)
    }
    return
  }
  if (method === "Network.loadingFinished") {
    recordNetworkFinished(tabId, params)
    inflightByTab.get(tabId)?.delete(params.requestId)
    return
  }
  if (method === "Network.loadingFailed") {
    recordNetworkFailed(tabId, params)
    inflightByTab.get(tabId)?.delete(params.requestId)
    return
  }
  if (method === "Page.javascriptDialogOpening") {
    onDialogOpening(tabId, params, cdp)
    return
  }
  if (method === "Page.javascriptDialogClosed") {
    onDialogClosed(tabId)
    scheduleIdleDetach(tabId)
    return
  }
  if (method === "Page.frameNavigated" && !params?.frame?.parentId) {
    inflightByTab.delete(tabId)
  }
})

chrome.debugger.onDetach.addListener((source) => {
  if (typeof source.tabId === "number") {
    clearIdleTimer(source.tabId)
    attached.delete(source.tabId)
    inflightByTab.delete(source.tabId)
    clearDialogState(source.tabId, true)
  }
})

chrome.tabs.onRemoved.addListener((tabId) => {
  clearIdleTimer(tabId)
  attached.delete(tabId)
  inflightByTab.delete(tabId)
  activeOpsByTab.delete(tabId)
  clearDialogState(tabId, false)
  clearTelemetry(tabId)
})
