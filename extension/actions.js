import { cdp, delay, ensureAttached, evaluate, runInPage } from "./cdp.js"
import { dispatchKeyChord } from "./keys.js"
import { observeTab } from "./observe.js"
import { waitForCondition, waitForLoad } from "./settle.js"

const REF_PATTERN = /^e\d{1,4}$/

const cleanLabel = (source) => `String(${source}).split(" ").filter(Boolean).join(" ").slice(0, 60)`

export function buildFinder(params) {
  if (typeof params?.ref === "string") {
    if (!REF_PATTERN.test(params.ref)) throw new Error("invalid ref — take a fresh snapshot")
    return `document.querySelector('[data-tabsmith-ref="${params.ref}"]')`
  }
  if (typeof params?.selector === "string") {
    return `document.querySelector(${JSON.stringify(params.selector)})`
  }
  return null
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

async function checkHitAtPoint(tabId, x, y, finder) {
  const expression = `(() => {
    const hit = document.elementFromPoint(${x}, ${y})
    const describe = (node) => {
      if (!node || node.nodeType !== 1) return null
      const tag = node.tagName.toLowerCase()
      const id = node.id ? "#" + node.id : ""
      const isPassword = tag === "input" && String(node.type || "").toLowerCase() === "password"
      const valueText = isPassword ? "" : node.value
      const label = String(node.innerText || valueText || node.getAttribute("aria-label") || "")
        .trim()
        .split(/\\s+/)
        .join(" ")
        .slice(0, 48)
      return label ? tag + id + ' "' + label + '"' : tag + id
    }
    const hitElement = describe(hit)
    if (!${finder ? "true" : "false"}) return { hitElement }
    const el = ${finder ?? "null"}
    if (!el) return { hitTarget: false, hitElement }
    const matched = Boolean(
      hit &&
        (hit === el ||
          el.contains(hit) ||
          (hit.tagName === "LABEL" && hit.control === el)),
    )
    return { hitTarget: matched, hitElement }
  })()`
  try {
    return await evaluate(tabId, expression)
  } catch {
    return null
  }
}

export async function resolvePoint(tabId, params) {
  if (typeof params?.x === "number" && typeof params?.y === "number") {
    return { x: Math.round(params.x), y: Math.round(params.y), label: "coordinates", finder: null }
  }
  const finder = buildFinder(params)
  if (!finder) throw new Error("pointer needs x/y, a ref from snapshot, or a selector")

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
      const isPassword =
        el.tagName === "INPUT" && String(el.type || el.getAttribute("type") || "").toLowerCase() === "password"
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
        label: ${cleanLabel('el.innerText || (isPassword ? "" : el.value) || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.tagName || ""')},
      }
    })()`,
    true,
  )
  if (!point) throw new Error("target not found — take a fresh snapshot")
  return { ...point, finder }
}

async function selectElementContents(tabId, finder) {
  const expression = `(() => {
    const el = ${finder ?? "document.activeElement"}
    if (!el || el === document.body) return false
    if (typeof el.focus === "function") el.focus()
    const tag = el.tagName ? el.tagName.toLowerCase() : ""
    if (tag === "input" || tag === "textarea") {
      if (typeof el.select === "function") {
        el.select()
      } else if (typeof el.setSelectionRange === "function") {
        el.setSelectionRange(0, String(el.value ?? "").length)
      }
      return true
    }
    if (el.isContentEditable) {
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = window.getSelection()
      if (sel) {
        sel.removeAllRanges()
        sel.addRange(range)
      }
      return true
    }
    return false
  })()`
  return Boolean(await evaluate(tabId, expression))
}

async function readFieldValue(tabId, finder) {
  const expression = `(() => {
    const el = ${finder ?? "document.activeElement"}
    if (!el) return null
    const tag = el.tagName ? el.tagName.toLowerCase() : ""
    if (tag === "input") {
      const type = String(el.type || el.getAttribute("type") || "").toLowerCase()
      if (type === "password") return null
      return String(el.value ?? "")
    }
    if (tag === "textarea" || tag === "select") return String(el.value ?? "")
    if (el.isContentEditable) return String(el.innerText ?? el.textContent ?? "")
    return null
  })()`
  try {
    return await evaluate(tabId, expression)
  } catch {
    return null
  }
}

export async function pointerAction(tab, params) {
  const tabId = tab.id
  await ensureAttached(tabId)
  const point = await resolvePoint(tabId, params)
  const useCursor = params?.cursor !== false
  const urlBefore = (await chrome.tabs.get(tabId).catch(() => tab))?.url ?? ""

  const cursorShown = useCursor ? await moveCursor(tabId, point.x, point.y, point.label) : false
  if (cursorShown) await delay(420)
  await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y })

  const rawClickCount = typeof params?.clickCount === "number" ? Math.round(params.clickCount) : 1
  const clickCount = Math.max(1, Math.min(3, rawClickCount))
  const shouldClick = Boolean(params?.click) || clickCount > 1

  let clicked = false
  let hitInfo = null
  if (shouldClick) {
    hitInfo = await checkHitAtPoint(tabId, point.x, point.y, point.finder)
    if (cursorShown) await rippleCursor(tabId, point.x, point.y)
    for (let step = 1; step <= clickCount; step += 1) {
      await cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: step,
      })
      await delay(useCursor ? 40 : 15)
      await cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: step,
      })
      if (step < clickCount) await delay(25)
    }
    clicked = true
    await delay(useCursor ? 150 : 20)
    await waitForLoad(tabId)
  }

  let value
  const hasText = typeof params?.text === "string"
  if (params?.replace === true) {
    if (!clicked && point.finder) {
      await evaluate(tabId, `(() => { const el = ${point.finder}; if (el && typeof el.focus === "function") el.focus() })()`)
    }
    const selected = await selectElementContents(tabId, point.finder)
    if (selected) await dispatchKeyChord(tabId, "Backspace")
    if (hasText && params.text.length > 0) {
      await cdp(tabId, "Input.insertText", { text: params.text })
    }
    value = await readFieldValue(tabId, point.finder)
  } else if (hasText && params.text.length > 0) {
    if (!clicked && point.finder) {
      await evaluate(tabId, `(() => { const el = ${point.finder}; if (el && typeof el.focus === "function") el.focus() })()`)
    }
    await cdp(tabId, "Input.insertText", { text: params.text })
    value = await readFieldValue(tabId, point.finder)
  }

  if (params?.waitFor) {
    await waitForCondition(tabId, params.waitFor)
  }

  const observation = await observeTab(tabId, params?.observe)
  const urlAfter = (await chrome.tabs.get(tabId).catch(() => tab))?.url ?? urlBefore
  const urlChanged = clicked ? urlAfter !== urlBefore : undefined

  return {
    tabId,
    x: point.x,
    y: point.y,
    clicked,
    ...(clicked && clickCount > 1 ? { clickCount } : {}),
    target: point.label,
    ...(typeof value === "string" ? { value } : {}),
    ...(clicked ? { urlChanged, url: urlAfter } : {}),
    ...(hitInfo && typeof hitInfo.hitTarget === "boolean" ? { hitTarget: hitInfo.hitTarget } : {}),
    ...(hitInfo && hitInfo.hitElement ? { hitElement: hitInfo.hitElement } : {}),
    ...(observation ? { observation } : {}),
  }
}

export async function keyAction(tab, params) {
  const tabId = tab.id
  await ensureAttached(tabId)
  const finder = buildFinder(params)
  if (finder) {
    const focused = await evaluate(
      tabId,
      `(() => { const el = ${finder}; if (!el) return false; if (typeof el.focus === "function") el.focus(); return true })()`,
    )
    if (!focused) throw new Error("target not found — take a fresh snapshot")
  }
  const urlBefore = (await chrome.tabs.get(tabId).catch(() => tab))?.url ?? ""
  const repeat = typeof params?.repeat === "number" ? params.repeat : 1
  const parsed = await dispatchKeyChord(tabId, params?.key, repeat)
  await delay(20)
  await waitForLoad(tabId)
  if (params?.waitFor) await waitForCondition(tabId, params.waitFor)
  const observation = await observeTab(tabId, params?.observe)
  const urlAfter = (await chrome.tabs.get(tabId).catch(() => tab))?.url ?? urlBefore
  return {
    tabId,
    key: params?.key,
    code: parsed.code,
    modifiers: parsed.modifiers,
    repeat: Math.max(1, Math.min(20, Math.round(repeat || 1))),
    urlChanged: urlAfter !== urlBefore,
    url: urlAfter,
    ...(observation ? { observation } : {}),
  }
}

export async function uploadAction(tab, params) {
  const tabId = tab.id
  const files = Array.isArray(params?.files) ? params.files.filter((f) => typeof f === "string") : []
  if (files.length === 0) throw new Error("upload needs at least one file path")
  await waitForLoad(tabId)
  await ensureAttached(tabId)
  const finder = buildFinder(params) ?? `document.querySelector('input[type="file"]')`

  await cdp(tabId, "DOM.getDocument", { depth: -1, pierce: true })
  const evaluated = await cdp(tabId, "Runtime.evaluate", {
    expression: `(() => {
      const el = ${finder}
      if (!el) return null
      if (el.tagName === "INPUT" && String(el.type).toLowerCase() === "file") return el
      if (el.tagName === "LABEL" && el.control && el.control.type === "file") return el.control
      const nested = el.querySelector && el.querySelector('input[type="file"]')
      return nested || null
    })()`,
    returnByValue: false,
  })
  const objectId = evaluated.result?.objectId
  if (!objectId) throw new Error("file input not found — take a fresh snapshot or pass a selector")

  try {
    const { nodeId } = await cdp(tabId, "DOM.requestNode", { objectId })
    if (!nodeId) throw new Error("could not resolve file input DOM node")
    await cdp(tabId, "DOM.setFileInputFiles", { nodeId, files })
  } finally {
    await cdp(tabId, "Runtime.releaseObject", { objectId }).catch(() => false)
  }

  await delay(30)
  if (params?.waitFor) await waitForCondition(tabId, params.waitFor)
  const observation = await observeTab(tabId, params?.observe)
  return {
    tabId,
    files: files.map((file) => file.split("/").pop() ?? file),
    count: files.length,
    ...(observation ? { observation } : {}),
  }
}

export async function copyElementValue(tab, params) {
  const tabId = tab.id
  await waitForLoad(tabId)
  await ensureAttached(tabId)
  const finder = buildFinder(params)
  if (!finder) throw new Error("copy needs a ref from snapshot or a selector")
  const found = await evaluate(
    tabId,
    `(() => {
      const el = ${finder}
      if (!el) return null
      const tag = el.tagName.toLowerCase()
      if (tag === "input" || tag === "textarea" || tag === "select") {
        return { value: String(el.value ?? "") }
      }
      const clip = el.getAttribute("data-clipboard-text")
      if (clip !== null) return { value: String(clip) }
      const text = String(el.innerText ?? el.textContent ?? "")
      if (text.length > 0) return { value: text }
      const attr = el.getAttribute("value") ?? el.getAttribute("aria-label") ?? ""
      return { value: String(attr) }
    })()`,
  )
  if (!found) throw new Error("target not found — take a fresh snapshot")
  return { tabId, value: found.value }
}
