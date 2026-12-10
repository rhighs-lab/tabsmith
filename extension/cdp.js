export const attached = new Set()

const inflightByTab = new Map()
const MAX_REQUEST_AGE_MS = 5_000

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
  if (!map || map.size === 0) return 0
  const cutoff = Date.now() - MAX_REQUEST_AGE_MS
  for (const [id, started] of map) {
    if (started < cutoff) map.delete(id)
  }
  return map.size
}

export function cdp(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params)
}

export async function ensureAttached(tabId) {
  if (attached.has(tabId)) return
  try {
    await chrome.debugger.attach({ tabId }, "1.3")
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!message.includes("Another debugger is already attached")) {
      throw new Error(`cannot attach to tab ${tabId}: ${message}`)
    }
  }
  attached.add(tabId)
  try {
    await cdp(tabId, "Network.enable", {})
  } catch {
    return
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
  if (!response.ok) throw new Error(`injected script ${name} failed (${response.status})`)
  return response.text()
}

export async function runInPage(tabId, name) {
  return evaluate(tabId, await injectedScript(name))
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId
  if (typeof tabId !== "number") return
  if (method === "Network.requestWillBeSent") {
    const type = params?.type
    if (type === "Fetch" || type === "XHR") {
      tabInflight(tabId).set(params.requestId, Date.now())
    }
    return
  }
  if (method === "Network.responseReceived") {
    if (params?.response?.mimeType === "text/event-stream") {
      inflightByTab.get(tabId)?.delete(params.requestId)
    }
    return
  }
  if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
    inflightByTab.get(tabId)?.delete(params.requestId)
    return
  }
  if (method === "Page.frameNavigated" && !params?.frame?.parentId) {
    inflightByTab.delete(tabId)
  }
})

chrome.debugger.onDetach.addListener((source) => {
  if (typeof source.tabId === "number") {
    attached.delete(source.tabId)
    inflightByTab.delete(source.tabId)
  }
})

chrome.tabs.onRemoved.addListener((tabId) => {
  attached.delete(tabId)
  inflightByTab.delete(tabId)
})
