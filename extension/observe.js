import { cdp, ensureAttached, evaluate, injectedScript } from "./cdp.js"
import { settlePage, waitForLoad } from "./settle.js"

export async function captureText(tabId, options = {}) {
  const current = await chrome.tabs.get(tabId).catch(() => null)
  const rawMax =
    typeof options.maxChars === "number" && Number.isFinite(options.maxChars)
      ? Math.round(options.maxChars)
      : 12_000
  const maxChars = Math.max(100, Math.min(50_000, rawMax))
  const selector =
    typeof options.selector === "string" && options.selector.trim().length > 0
      ? options.selector.trim()
      : null
  let found
  if (selector) {
    const resolver = await injectedScript("resolve")
    found = await evaluate(
      tabId,
      `(() => {
        const hit = (${resolver})(${JSON.stringify({ selector })})
        if (!hit || !hit.el) return { error: "selector not found: " + ${JSON.stringify(selector)} }
        const full = String(hit.el.innerText ?? hit.el.textContent ?? "")
        return { text: full.slice(0, ${maxChars}), totalLength: full.length, truncated: full.length > ${maxChars} }
      })()`,
    )
    if (found?.error) {
      throw new Error(found.error)
    }
  } else {
    found = await evaluate(
      tabId,
      `(() => {
        const body = document.body
        if (!body) return { text: "", totalLength: 0, truncated: false }
        const full = String(body.innerText || "")
        return { text: full.slice(0, ${maxChars}), totalLength: full.length, truncated: full.length > ${maxChars} }
      })()`,
    )
  }
  return {
    title: current?.title ?? "",
    url: current?.url ?? "",
    text: found?.text ?? "",
    ...(selector ? { selector } : {}),
    ...(typeof found?.totalLength === "number" ? { totalLength: found.totalLength } : {}),
    ...(found?.truncated === true ? { truncated: true } : {}),
  }
}

async function mountAnnotations(tabId, elements) {
  const items = elements
    .filter((item) => item.rect && !item.offscreen)
    .map((item) => ({ ref: item.ref, x: item.rect.x, y: item.rect.y }))
  await evaluate(
    tabId,
    `(() => {
      const existing = document.querySelector("[data-tabsmith-annotate]")
      if (existing) existing.remove()
      const host = document.createElement("div")
      host.setAttribute("data-tabsmith-annotate", "")
      host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;pointer-events:none"
      for (const item of ${JSON.stringify(items)}) {
        const tag = document.createElement("div")
        tag.textContent = item.ref
        tag.style.cssText =
          "position:fixed;background:#ef6642;color:#111;font:700 10px/1 monospace;padding:2px 4px;border-radius:3px;box-shadow:0 1px 2px rgba(0,0,0,.4)"
        tag.style.left = Math.max(0, item.x) + "px"
        tag.style.top = Math.max(0, item.y - 12) + "px"
        host.appendChild(tag)
      }
      document.documentElement.appendChild(host)
    })()`,
  )
}

async function clearAnnotations(tabId) {
  await evaluate(
    tabId,
    `(() => { const existing = document.querySelector("[data-tabsmith-annotate]"); if (existing) existing.remove() })()`,
  ).catch(() => false)
}

export async function captureScreenshot(tabId, options = {}) {
  if (options.annotate === true) {
    const snap = await captureSnapshot(tabId, {})
    try {
      await mountAnnotations(tabId, snap.elements ?? [])
      const shot = await cdp(tabId, "Page.captureScreenshot", { format: "png" })
      return { tabId, data: shot.data, annotated: true, elements: (snap.elements ?? []).length }
    } finally {
      await clearAnnotations(tabId)
    }
  }
  const shot = await cdp(tabId, "Page.captureScreenshot", { format: "png" })
  return { tabId, data: shot.data }
}

export async function captureSnapshot(tabId, options = {}) {
  const script = await injectedScript("snapshot")
  const payload = {
    ...(typeof options.scope === "string" ? { scope: options.scope } : {}),
    ...(typeof options.filter === "string" ? { filter: options.filter } : {}),
    ...(typeof options.limit === "number" ? { limit: options.limit } : {}),
  }
  return evaluate(tabId, `(${script})(${JSON.stringify(payload)})`)
}

export async function observeTab(tabId, mode, options = {}) {
  if (!mode || mode === "none") {
    return undefined
  }
  if (mode !== "snapshot" && mode !== "text" && mode !== "screenshot") {
    throw new Error(`invalid observe mode: ${mode}`)
  }
  await waitForLoad(tabId)
  await ensureAttached(tabId)
  if (options.settle !== false) {
    await settlePage(tabId, { maxWaitMs: options.maxWaitMs ?? 2000 })
  }
  if (mode === "snapshot") {
    return { kind: "snapshot", ...(await captureSnapshot(tabId, options)) }
  }
  if (mode === "text") {
    return { kind: "text", ...(await captureText(tabId)) }
  }
  return { kind: "screenshot", ...(await captureScreenshot(tabId, options)) }
}
