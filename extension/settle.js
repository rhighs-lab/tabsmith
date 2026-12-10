import { delay, evaluate, inflightCount } from "./cdp.js"
import { assertNoPendingDialog, hasPendingDialog, raceWithPendingDialog } from "./dialogs.js"

const DEFAULT_LOAD_TIMEOUT_MS = 8_000
const DEFAULT_WAIT_TIMEOUT_MS = 8_000
const DEFAULT_QUIET_MS = 120
const DEFAULT_SETTLE_MAX_MS = 2_000
const POLL_STEP_MS = 50

export async function waitForLoad(tabId, timeoutMs = DEFAULT_LOAD_TIMEOUT_MS) {
  if (hasPendingDialog(tabId)) {
    return true
  }
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (tab?.status === "complete") {
    return true
  }
  const outcome = await raceWithPendingDialog(tabId, waitForNextComplete(tabId, timeoutMs))
  return outcome.interrupted ? false : Boolean(outcome.value)
}

export function waitForNextComplete(tabId, timeoutMs = DEFAULT_LOAD_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener)
      resolve(false)
    }, timeoutMs)
    const listener = (id, info) => {
      if (id !== tabId || info.status !== "complete") {
        return
      }
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(listener)
      resolve(true)
    }
    chrome.tabs.onUpdated.addListener(listener)
  })
}

export function isSameDocumentNavigation(currentUrl, nextUrl) {
  try {
    const before = new URL(currentUrl)
    const after = new URL(nextUrl)
    return (
      before.origin === after.origin &&
      before.pathname === after.pathname &&
      before.search === after.search &&
      before.hash !== after.hash
    )
  } catch {
    return false
  }
}

async function waitForDomQuiet(tabId, quietMs, capMs) {
  const expression = `new Promise((resolve) => {
    const quietMs = ${Math.max(20, Math.round(quietMs))}
    const capMs = ${Math.max(40, Math.round(capMs))}
    const root = document.documentElement || document
    let settled = false
    let observer
    let quietTimer
    let capTimer
    const finish = (ok) => {
      if (settled) return
      settled = true
      if (quietTimer) clearTimeout(quietTimer)
      if (capTimer) clearTimeout(capTimer)
      if (observer) observer.disconnect()
      resolve(ok)
    }
    const schedule = () => {
      if (quietTimer) clearTimeout(quietTimer)
      quietTimer = setTimeout(() => finish(true), quietMs)
    }
    capTimer = setTimeout(() => finish(false), capMs)
    if (root && typeof MutationObserver === "function") {
      observer = new MutationObserver((records) => {
        for (const rec of records) {
          const node = rec.target && rec.target.nodeType === 1 ? rec.target : rec.target?.parentElement
          if (node && typeof node.closest === "function" && node.closest("[data-tabsmith-cursor]")) continue
          schedule()
          return
        }
      })
      observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true })
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", schedule, { once: true })
    } else {
      schedule()
    }
  })`
  return evaluate(tabId, expression, true)
}

export async function settlePage(tabId, options = {}) {
  const quietMs = options.quietMs ?? DEFAULT_QUIET_MS
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_SETTLE_MAX_MS
  const deadline = Date.now() + maxWaitMs

  while (Date.now() < deadline) {
    if (hasPendingDialog(tabId)) {
      return false
    }
    while (inflightCount(tabId) > 0 && Date.now() < deadline) {
      if (hasPendingDialog(tabId)) {
        return false
      }
      await delay(POLL_STEP_MS)
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0 || hasPendingDialog(tabId)) {
      return false
    }
    try {
      const quietRun = waitForDomQuiet(tabId, quietMs, remaining).catch(() => false)
      const outcome = await raceWithPendingDialog(
        tabId,
        Promise.race([quietRun, delay(remaining + 80).then(() => false)]),
      )
      if (outcome.interrupted) {
        return false
      }
      if (inflightCount(tabId) === 0) {
        return Boolean(outcome.value)
      }
    } catch {
      const stillLeft = deadline - Date.now()
      if (stillLeft <= 0 || hasPendingDialog(tabId)) {
        return false
      }
      await delay(Math.min(100, stillLeft))
    }
  }
  return false
}

export function normalizeWaitFor(raw) {
  if (raw === undefined || raw === null) {
    return null
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) {
      return null
    }
    return { any: trimmed, timeoutMs: DEFAULT_WAIT_TIMEOUT_MS }
  }
  if (typeof raw !== "object") {
    return null
  }
  const selector =
    typeof raw.selector === "string" && raw.selector.trim() ? raw.selector.trim() : undefined
  const text = typeof raw.text === "string" && raw.text.length > 0 ? raw.text : undefined
  const url = typeof raw.url === "string" && raw.url.trim() ? raw.url.trim() : undefined
  if (!selector && !text && !url) {
    return null
  }
  const timeoutMs =
    typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
      ? Math.min(Math.round(raw.timeoutMs), 120_000)
      : DEFAULT_WAIT_TIMEOUT_MS
  return { selector, text, url, timeoutMs }
}

export function urlMatchesPattern(actual, pattern) {
  const regexMatch = /^\/(.+)\/([a-z]*)$/.exec(pattern)
  if (regexMatch) {
    try {
      return new RegExp(regexMatch[1], regexMatch[2]).test(actual)
    } catch {
      return actual.includes(pattern)
    }
  }
  if (pattern.includes("*")) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")
    return new RegExp(escaped).test(actual)
  }
  return actual.includes(pattern)
}

function describeWaitFor(spec) {
  const parts = []
  if (spec.selector) {
    parts.push(`selector ${JSON.stringify(spec.selector)}`)
  }
  if (spec.text) {
    parts.push(`text ${JSON.stringify(spec.text)}`)
  }
  if (spec.url) {
    parts.push(`url matching ${JSON.stringify(spec.url)}`)
  }
  if (spec.any) {
    parts.push(`selector or text ${JSON.stringify(spec.any)}`)
  }
  return parts.join(" and ")
}

async function checkDomCondition(tabId, spec) {
  const expression = `(() => {
    const selector = ${JSON.stringify(spec.selector ?? null)}
    const text = ${JSON.stringify(spec.text ?? null)}
    const any = ${JSON.stringify(spec.any ?? null)}
    if (selector) {
      let found = false
      try {
        found = Boolean(document.querySelector(selector))
      } catch {
        throw new Error("invalid waitFor selector: " + selector)
      }
      if (!found) return false
    }
    if (text) {
      const bodyText = document.body ? String(document.body.innerText || "") : ""
      if (!bodyText.includes(text)) return false
    }
    if (any) {
      let bySelector = false
      try {
        bySelector = Boolean(document.querySelector(any))
      } catch {
        bySelector = false
      }
      if (bySelector) return true
      const bodyText = document.body ? String(document.body.innerText || "") : ""
      return bodyText.includes(any)
    }
    return true
  })()`
  return Boolean(await evaluate(tabId, expression))
}

export async function waitForCondition(tabId, rawWaitFor) {
  const spec = normalizeWaitFor(rawWaitFor)
  if (!spec) {
    return null
  }
  const started = Date.now()
  const deadline = started + spec.timeoutMs
  let lastUrl = ""

  while (Date.now() < deadline) {
    assertNoPendingDialog(tabId)
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    lastUrl = tab?.url ?? lastUrl
    const urlOk = spec.url ? urlMatchesPattern(lastUrl, spec.url) : true
    if (urlOk) {
      if (!spec.selector && !spec.text && !spec.any) {
        return { matched: true, elapsedMs: Date.now() - started }
      }
      try {
        const outcome = await raceWithPendingDialog(tabId, checkDomCondition(tabId, spec))
        if (outcome.interrupted) {
          assertNoPendingDialog(tabId)
        }
        if (outcome.value) {
          return { matched: true, elapsedMs: Date.now() - started }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (
          message.includes("invalid waitFor selector:") ||
          (message.includes("JavaScript") && message.includes("dialog is open"))
        ) {
          throw error
        }
      }
    }
    await delay(Math.min(80, Math.max(10, deadline - Date.now())))
  }

  throw new Error(
    `waitFor timed out after ${spec.timeoutMs}ms waiting for ${describeWaitFor(spec)} (current url: ${lastUrl || "unknown"})`,
  )
}
