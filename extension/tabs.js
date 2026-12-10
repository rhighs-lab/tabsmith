import { beginTabWork, detachTab, endTabWork } from "./cdp.js"
import { waitForLoad } from "./settle.js"

const GROUP_TITLE = "Tabsmith"
const SESSION_TABS_KEY = "tabsmithSessionTabs"
const AGENT_TABS_KEY = "tabsmithAgentTabs"
const KEEP_OPEN_KEY = "tabsmithKeepOpenTabs"

const tabQueues = new Map()
const groupQueues = new Map()
const sessionTabs = new Map()
const agentTabs = new Set()
const keepOpenTabs = new Set()
let lastCliTabId = null
let hydrated = false
let hydrating = null

async function persistState() {
  if (!chrome.storage?.session) {
    return
  }
  const serializedSessions = {}
  for (const [sid, set] of sessionTabs) {
    if (set.size > 0) {
      serializedSessions[sid] = [...set]
    }
  }
  try {
    await chrome.storage.session.set({
      [SESSION_TABS_KEY]: serializedSessions,
      [AGENT_TABS_KEY]: [...agentTabs],
      [KEEP_OPEN_KEY]: [...keepOpenTabs],
    })
  } catch {
    return
  }
}

async function ensureHydrated() {
  if (hydrated) {
    return
  }
  if (hydrating) {
    return hydrating
  }
  hydrating = (async () => {
    try {
      if (!chrome.storage?.session) {
        return
      }
      const stored = await chrome.storage.session.get([
        SESSION_TABS_KEY,
        AGENT_TABS_KEY,
        KEEP_OPEN_KEY,
      ])
      const sessionsObj = stored[SESSION_TABS_KEY]
      if (sessionsObj && typeof sessionsObj === "object") {
        for (const [sid, ids] of Object.entries(sessionsObj)) {
          if (!Array.isArray(ids)) {
            continue
          }
          const set = sessionTabs.get(sid) ?? new Set()
          for (const id of ids) {
            if (typeof id === "number") {
              set.add(id)
            }
          }
          if (set.size > 0) {
            sessionTabs.set(sid, set)
          }
        }
      }
      if (Array.isArray(stored[AGENT_TABS_KEY])) {
        for (const id of stored[AGENT_TABS_KEY]) {
          if (typeof id === "number") {
            agentTabs.add(id)
          }
        }
      }
      if (Array.isArray(stored[KEEP_OPEN_KEY])) {
        for (const id of stored[KEEP_OPEN_KEY]) {
          if (typeof id === "number") {
            keepOpenTabs.add(id)
          }
        }
      }
    } catch {
      return
    } finally {
      hydrated = true
      hydrating = null
    }
  })()
  return hydrating
}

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
    if (tabQueues.get(tabId) === tail) {
      tabQueues.delete(tabId)
    }
  })
  return run
}

function withGroupLock(windowId, fn) {
  const previous = groupQueues.get(windowId) ?? Promise.resolve()
  const run = previous.then(fn, fn)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  groupQueues.set(windowId, tail)
  void tail.then(() => {
    if (groupQueues.get(windowId) === tail) {
      groupQueues.delete(windowId)
    }
  })
  return run
}

export async function recordSessionTab(sessionId, tabId, keepOpen = false) {
  await ensureHydrated()
  if (typeof tabId !== "number") {
    return
  }
  agentTabs.add(tabId)
  if (keepOpen) {
    keepOpenTabs.add(tabId)
  }
  if (typeof sessionId === "string" && sessionId.length > 0) {
    let set = sessionTabs.get(sessionId)
    if (!set) {
      set = new Set()
      sessionTabs.set(sessionId, set)
    }
    set.add(tabId)
  } else {
    lastCliTabId = tabId
  }
  await persistState()
}

export async function getOwnershipSets(sessionId) {
  await ensureHydrated()
  const owned =
    typeof sessionId === "string" && sessionId.length > 0
      ? new Set(sessionTabs.get(sessionId) ?? [])
      : new Set()
  return { agent: new Set(agentTabs), owned }
}

async function liveTabsForSession(sessionId) {
  await ensureHydrated()
  const set = sessionTabs.get(sessionId)
  if (!set || set.size === 0) {
    return []
  }
  const live = []
  let pruned = false
  for (const id of [...set]) {
    const tab = await chrome.tabs.get(id).catch(() => null)
    if (tab) {
      live.push(tab)
    } else {
      set.delete(id)
      agentTabs.delete(id)
      keepOpenTabs.delete(id)
      pruned = true
    }
  }
  if (set.size === 0) {
    sessionTabs.delete(sessionId)
  }
  if (pruned) {
    await persistState()
  }
  return live
}

export async function resolveTab(tabId, sessionId) {
  await ensureHydrated()
  if (typeof tabId === "number") {
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (!tab) {
      throw new Error(`tab ${tabId} not found`)
    }
    return tab
  }

  if (typeof sessionId === "string" && sessionId.length > 0) {
    const live = await liveTabsForSession(sessionId)
    if (live.length === 1) {
      return live[0]
    }
    if (live.length > 1) {
      const ids = live.map((item) => item.id).join(", ")
      throw new Error(`session has multiple agent tabs (${ids}); pass an explicit tabId`)
    }
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
    if (!active) {
      throw new Error("no active tab to act on")
    }
    return active
  }

  if (lastCliTabId !== null) {
    const tab = await chrome.tabs.get(lastCliTabId).catch(() => null)
    if (tab) {
      return tab
    }
    lastCliTabId = null
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (!active) {
    throw new Error("no active tab to act on")
  }
  return active
}

export function ensureGroup(windowId, tabId) {
  return withGroupLock(windowId, async () => {
    const groups = await chrome.tabGroups.query({ windowId })
    const existing = groups.find((group) => group.title === GROUP_TITLE)
    if (existing) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: existing.id })
      return existing.id
    }
    const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } })
    await chrome.tabGroups.update(groupId, {
      title: GROUP_TITLE,
      color: "yellow",
      collapsed: false,
    })
    return groupId
  })
}

function normalizeUrl(rawInput) {
  const raw = typeof rawInput === "string" && rawInput.trim() ? rawInput.trim() : "about:blank"
  return /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
}

async function openOneTab(rawUrl, options) {
  const url = normalizeUrl(rawUrl)
  const tab = await chrome.tabs.create({ url, active: options.active })
  await recordSessionTab(options.sessionId, tab.id, options.keepOpen)
  if (tab.id !== undefined) {
    await waitForLoad(tab.id)
  }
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
    keepOpen: options.keepOpen,
  }
}

export async function openTabs(params) {
  const sessionId = typeof params?.sessionId === "string" ? params.sessionId : undefined
  const keepOpen = params?.keepOpen === true
  const wantActive = params?.active === true
  if (Array.isArray(params?.urls) && params.urls.length > 0) {
    const urls = params.urls.map((item) => String(item))
    const tabs = await Promise.all(
      urls.map((rawUrl, index) =>
        openOneTab(rawUrl, {
          sessionId,
          keepOpen,
          active: wantActive && index === urls.length - 1,
        }),
      ),
    )
    return { tabs }
  }
  return openOneTab(params?.url, {
    sessionId,
    keepOpen,
    active: wantActive,
  })
}

async function removeTabIds(ids) {
  const unique = [...new Set(ids.filter((id) => typeof id === "number"))]
  const closed = []
  for (const id of unique) {
    await detachTab(id)
    try {
      await chrome.tabs.remove(id)
      closed.push(id)
    } catch {
    } finally {
      agentTabs.delete(id)
      keepOpenTabs.delete(id)
      if (lastCliTabId === id) {
        lastCliTabId = null
      }
      for (const [sid, set] of sessionTabs) {
        set.delete(id)
        if (set.size === 0) {
          sessionTabs.delete(sid)
        }
      }
    }
  }
  await persistState()
  return closed
}

export async function closeTabs(params) {
  await ensureHydrated()
  const sessionId = typeof params?.sessionId === "string" ? params.sessionId : undefined

  if (Array.isArray(params?.tabIds) && params.tabIds.length > 0) {
    const closed = await removeTabIds(params.tabIds.map((id) => Number(id)))
    return { closed }
  }
  if (typeof params?.tabId === "number") {
    const closed = await removeTabIds([params.tabId])
    return { closed }
  }
  if (params?.all === true) {
    if (sessionId) {
      const live = await liveTabsForSession(sessionId)
      const closed = await removeTabIds(live.map((tab) => tab.id))
      return { closed }
    }
    return { closed: await closeAllAgentTabs() }
  }
  if (sessionId) {
    const live = await liveTabsForSession(sessionId)
    if (live.length === 0) {
      return { closed: [] }
    }
    if (live.length === 1) {
      const closed = await removeTabIds([live[0].id])
      return { closed }
    }
    const ids = live.map((item) => item.id).join(", ")
    throw new Error(`session has multiple agent tabs (${ids}); pass tabId, tabIds, or all: true`)
  }
  if (lastCliTabId !== null) {
    const closed = await removeTabIds([lastCliTabId])
    return { closed }
  }
  throw new Error("close needs tabId, tabIds, or all: true")
}

export async function closeSessionTabs(sessionId) {
  await ensureHydrated()
  if (typeof sessionId !== "string" || !sessionId) {
    return { closed: [] }
  }
  const live = await liveTabsForSession(sessionId)
  const ephemeral = live.filter((tab) => !keepOpenTabs.has(tab.id)).map((tab) => tab.id)
  const closed = await removeTabIds(ephemeral)
  sessionTabs.delete(sessionId)
  await persistState()
  return { closed }
}

export async function closeAllAgentTabs() {
  await ensureHydrated()
  const ids = new Set(agentTabs)
  try {
    const groups = await chrome.tabGroups.query({ title: GROUP_TITLE })
    const groupIds = new Set(groups.map((group) => group.id))
    if (groupIds.size > 0) {
      const allTabs = await chrome.tabs.query({})
      for (const tab of allTabs) {
        if (typeof tab.id === "number" && groupIds.has(tab.groupId)) {
          ids.add(tab.id)
        }
      }
    }
  } catch {
    return removeTabIds([...ids])
  }
  return removeTabIds([...ids])
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (lastCliTabId === tabId) {
    lastCliTabId = null
  }
  agentTabs.delete(tabId)
  keepOpenTabs.delete(tabId)
  for (const [sid, set] of sessionTabs) {
    set.delete(tabId)
    if (set.size === 0) {
      sessionTabs.delete(sid)
    }
  }
  void persistState()
})
