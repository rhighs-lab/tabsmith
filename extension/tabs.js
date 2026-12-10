import { beginTabWork, endTabWork } from "./cdp.js"
import { waitForLoad } from "./settle.js"

const GROUP_TITLE = "Tabsmith"

const tabQueues = new Map()
const sessionTabs = new Map()
let lastCliTabId = null

export function withTabLock(tabId, fn) {
  const previous = tabQueues.get(tabId) ?? Promise.resolve()
  const run = previous.then(async () => {
    beginTabWork(tabId)
    try {
      return await fn()
    } finally {
      endTabWork(tabId)
    }
  })
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  tabQueues.set(tabId, tail)
  void tail.then(() => {
    if (tabQueues.get(tabId) === tail) tabQueues.delete(tabId)
  })
  return run
}

export function recordSessionTab(sessionId, tabId) {
  if (typeof tabId !== "number") return
  if (typeof sessionId === "string" && sessionId.length > 0) {
    let set = sessionTabs.get(sessionId)
    if (!set) {
      set = new Set()
      sessionTabs.set(sessionId, set)
    }
    set.add(tabId)
    return
  }
  lastCliTabId = tabId
}

export async function resolveTab(tabId, sessionId) {
  if (typeof tabId === "number") {
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (!tab) throw new Error(`tab ${tabId} not found`)
    return tab
  }

  if (typeof sessionId === "string" && sessionId.length > 0) {
    const set = sessionTabs.get(sessionId)
    if (set && set.size > 0) {
      const live = []
      for (const id of [...set]) {
        const tab = await chrome.tabs.get(id).catch(() => null)
        if (tab) live.push(tab)
        else set.delete(id)
      }
      if (live.length === 1) return live[0]
      if (live.length > 1) {
        const ids = live.map((item) => item.id).join(", ")
        throw new Error(`session has multiple agent tabs (${ids}); pass an explicit tabId`)
      }
    }
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
    if (!active) throw new Error("no active tab to act on")
    return active
  }

  if (lastCliTabId !== null) {
    const tab = await chrome.tabs.get(lastCliTabId).catch(() => null)
    if (tab) return tab
    lastCliTabId = null
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (!active) throw new Error("no active tab to act on")
  return active
}

export async function ensureGroup(windowId, tabId) {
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

function normalizeUrl(rawInput) {
  const raw = typeof rawInput === "string" && rawInput.trim() ? rawInput.trim() : "about:blank"
  return /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
}

async function openOneTab(rawUrl, options) {
  const url = normalizeUrl(rawUrl)
  const tab = await chrome.tabs.create({ url, active: options.active })
  recordSessionTab(options.sessionId, tab.id)
  if (tab.id !== undefined) await waitForLoad(tab.id)
  let groupId = null
  try {
    groupId = await ensureGroup(tab.windowId, tab.id)
  } catch {
    groupId = null
  }
  const updated = tab.id !== undefined ? await chrome.tabs.get(tab.id).catch(() => tab) : tab
  return {
    id: tab.id,
    windowId: tab.windowId,
    url: updated?.url || tab.url || url,
    active: tab.active,
    groupId,
  }
}

export async function openTabs(params) {
  const sessionId = typeof params?.sessionId === "string" ? params.sessionId : undefined
  if (Array.isArray(params?.urls) && params.urls.length > 0) {
    const urls = params.urls.map((item) => String(item))
    const tabs = await Promise.all(
      urls.map((rawUrl, index) =>
        openOneTab(rawUrl, {
          sessionId,
          active: params?.active === true ? index === urls.length - 1 : false,
        }),
      ),
    )
    return { tabs }
  }
  return openOneTab(params?.url, {
    sessionId,
    active: params?.active !== false,
  })
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (lastCliTabId === tabId) lastCliTabId = null
  for (const [sid, set] of sessionTabs) {
    set.delete(tabId)
    if (set.size === 0) sessionTabs.delete(sid)
  }
})
