import {
  cdp,
  delay,
  ensureAttached,
  evaluate,
  injectedScript,
  runInPage,
  withClipboardLock,
} from "./cdp.js"
import { trySelectOption } from "./controls.js"
import {
  assertNoPendingDialog,
  currentDialogOutcome,
  hasPendingDialog,
  raceWithPendingDialog,
  withDialogPolicy,
} from "./dialogs.js"
import { dispatchKeyChord } from "./keys.js"
import { observeTab } from "./observe.js"
import { waitForCondition, waitForLoad } from "./settle.js"

const REF_PATTERN = /^e\d{1,4}$/

const cleanLabel = (source) => `String(${source}).split(" ").filter(Boolean).join(" ").slice(0, 60)`

export function extractTarget(params) {
  const preferInput = Boolean(params?.preferInput)
  if (typeof params?.ref === "string") {
    if (!REF_PATTERN.test(params.ref)) {
      throw new Error("invalid ref — take a fresh snapshot")
    }
    return { ref: params.ref, preferInput }
  }
  if (typeof params?.selector === "string") {
    return { selector: params.selector, preferInput }
  }
  if (typeof params?.targetText === "string" && params.targetText.trim().length > 0) {
    return { text: params.targetText, preferInput }
  }
  if (typeof params?.smartTarget === "string" && params.smartTarget.trim().length > 0) {
    return { smart: params.smartTarget, preferInput }
  }
  return null
}

async function resolveExpression(target) {
  const resolver = await injectedScript("resolve")
  return `(${resolver})(${JSON.stringify(target)})`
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

async function checkHitAtPoint(tabId, x, y, target) {
  const finderExpr = target ? await resolveExpression(target) : "null"
  const expression = `(() => {
    const deepElementFromPoint = (doc, px, py) => {
      let cur = doc.elementFromPoint(px, py)
      let ox = px
      let oy = py
      let guard = 0
      while (cur && guard < 12) {
        guard += 1
        if (cur.shadowRoot && cur.shadowRoot.elementFromPoint) {
          const inner = cur.shadowRoot.elementFromPoint(ox, oy)
          if (!inner || inner === cur) break
          cur = inner
          continue
        }
        if (cur.tagName === "IFRAME" || cur.tagName === "FRAME") {
          try {
            if (!cur.contentDocument) break
            const r = cur.getBoundingClientRect()
            ox = ox - r.left - (cur.clientLeft || 0)
            oy = oy - r.top - (cur.clientTop || 0)
            const inner = cur.contentDocument.elementFromPoint(ox, oy)
            if (!inner) break
            cur = inner
            continue
          } catch {
            break
          }
        }
        break
      }
      return cur
    }
    const hit = deepElementFromPoint(document, ${x}, ${y})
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
    if (!${target ? "true" : "false"}) return { hitElement }
    const found = ${finderExpr}
    const el = found ? found.el : null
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
    return { x: Math.round(params.x), y: Math.round(params.y), label: "coordinates", target: null }
  }
  const target = extractTarget(params)
  if (!target) {
    throw new Error("pointer needs x/y, a ref from snapshot, or a selector")
  }
  const finderExpr = await resolveExpression(target)

  const point = await evaluate(
    tabId,
    `(async () => {
      const found = ${finderExpr}
      if (!found || !found.el) return null
      const el = found.el
      const frames = found.frames || []
      const box = () => {
        let ox = 0
        let oy = 0
        for (const frame of frames) {
          const fr = frame.getBoundingClientRect()
          ox += fr.left + (frame.clientLeft || 0)
          oy += fr.top + (frame.clientTop || 0)
        }
        const r = el.getBoundingClientRect()
        return {
          left: r.left + ox,
          top: r.top + oy,
          right: r.right + ox,
          bottom: r.bottom + oy,
          width: r.width,
          height: r.height,
        }
      }
      let rect = box()
      const inView =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.top >= 0 &&
        rect.left >= 0 &&
        rect.bottom <= window.innerHeight &&
        rect.right <= window.innerWidth
      if (!inView) {
        el.scrollIntoView({ block: "center", inline: "center" })
        for (const frame of frames) frame.scrollIntoView({ block: "center", inline: "center" })
        await new Promise((resolve) => setTimeout(resolve, 60))
        rect = box()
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
  if (!point) {
    throw new Error("target not found — take a fresh snapshot")
  }
  return { ...point, target }
}

async function focusTarget(tabId, target) {
  if (!target) {
    return true
  }
  const finderExpr = await resolveExpression(target)
  return Boolean(
    await evaluate(
      tabId,
      `(() => { const found = ${finderExpr}; if (!found || !found.el) return false; if (typeof found.el.focus === "function") found.el.focus(); return true })()`,
    ),
  )
}

async function selectElementContents(tabId, target) {
  const finderExpr = target ? await resolveExpression(target) : "null"
  const expression = `(() => {
    const found = ${finderExpr}
    const el = found ? found.el : document.activeElement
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
      const doc = el.ownerDocument || document
      const range = doc.createRange()
      range.selectNodeContents(el)
      const sel = (doc.defaultView || window).getSelection()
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

async function readFieldValue(tabId, target) {
  const finderExpr = target ? await resolveExpression(target) : "null"
  const expression = `(() => {
    const found = ${finderExpr}
    const el = found ? found.el : document.activeElement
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

async function runWithOptionalClipboard(tabId, useClipboard, action) {
  if (!useClipboard) {
    return action()
  }
  return withClipboardLock(async () => {
    const currentTab = await chrome.tabs.get(tabId).catch(() => null)
    const [previousActive] = await chrome.tabs.query({
      active: true,
      windowId: currentTab?.windowId,
    })
    const switched = Boolean(previousActive && previousActive.id !== tabId)
    if (switched) {
      await chrome.tabs.update(tabId, { active: true })
      await delay(40)
    }
    try {
      return await action()
    } finally {
      if (switched && previousActive?.id !== undefined) {
        await chrome.tabs.update(previousActive.id, { active: true }).catch(() => false)
      }
    }
  })
}

export async function pointerAction(tab, params) {
  return runWithOptionalClipboard(tab.id, params?.clipboard === true, () =>
    executePointerAction(tab, params),
  )
}

async function executePointerAction(tab, params) {
  const tabId = tab.id
  return withDialogPolicy(tabId, params?.dialog, params?.dialogPrompt, async () => {
    await ensureAttached(tabId)
    assertNoPendingDialog(tabId)
    const point = await resolvePoint(tabId, params)
    const useCursor = params?.cursor !== false
    const urlBefore = (await chrome.tabs.get(tabId).catch(() => tab))?.url ?? ""

    const cursorShown = useCursor ? await moveCursor(tabId, point.x, point.y, point.label) : false
    if (cursorShown) {
      await delay(420)
    }
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y })

    const rawClickCount = typeof params?.clickCount === "number" ? Math.round(params.clickCount) : 1
    const clickCount = Math.max(1, Math.min(3, rawClickCount))
    const shouldClick = Boolean(params?.click) || clickCount > 1
    const hasText = typeof params?.text === "string"

    if (hasText && point.target) {
      const selectOutcome = await trySelectOption(tabId, point.target, params.text)
      if (selectOutcome.isSelect) {
        if (params?.waitFor && !hasPendingDialog(tabId)) {
          await waitForCondition(tabId, params.waitFor)
        }
        const dialog = currentDialogOutcome(tabId)
        const observation = dialog?.pending ? undefined : await observeTab(tabId, params?.observe)
        return {
          tabId,
          x: point.x,
          y: point.y,
          clicked: false,
          target: point.label,
          value: selectOutcome.value,
          selectedLabel: selectOutcome.label,
          ...(dialog ? { dialog } : {}),
          ...(observation ? { observation } : {}),
        }
      }
    }

    let clicked = false
    let hitInfo = null
    let dialogInterrupted = false
    if (shouldClick) {
      hitInfo = await checkHitAtPoint(tabId, point.x, point.y, point.target)
      if (cursorShown) {
        await rippleCursor(tabId, point.x, point.y)
      }
      for (let step = 1; step <= clickCount; step += 1) {
        const down = await raceWithPendingDialog(
          tabId,
          cdp(tabId, "Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: point.x,
            y: point.y,
            button: "left",
            clickCount: step,
          }),
        )
        if (down.interrupted) {
          dialogInterrupted = true
          break
        }
        await delay(useCursor ? 40 : 15)
        const up = await raceWithPendingDialog(
          tabId,
          cdp(tabId, "Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: point.x,
            y: point.y,
            button: "left",
            clickCount: step,
          }),
        )
        if (up.interrupted) {
          dialogInterrupted = true
          break
        }
        if (step < clickCount) {
          await delay(25)
        }
      }
      clicked = true
      if (!dialogInterrupted) {
        await delay(useCursor ? 150 : 20)
        if (!hasPendingDialog(tabId)) {
          await waitForLoad(tabId)
        }
      }
    }

    if (dialogInterrupted || hasPendingDialog(tabId)) {
      const dialog = currentDialogOutcome(tabId)
      return {
        tabId,
        x: point.x,
        y: point.y,
        clicked,
        ...(clicked && clickCount > 1 ? { clickCount } : {}),
        target: point.label,
        ...(hitInfo && typeof hitInfo.hitTarget === "boolean"
          ? { hitTarget: hitInfo.hitTarget }
          : {}),
        ...(hitInfo?.hitElement ? { hitElement: hitInfo.hitElement } : {}),
        ...(dialog ? { dialog } : {}),
      }
    }

    let value
    if (params?.replace === true) {
      if (!clicked && point.target) {
        await focusTarget(tabId, point.target)
      }
      const selected = await selectElementContents(tabId, point.target)
      if (selected) {
        await dispatchKeyChord(tabId, "Backspace")
      }
      if (hasText && params.text.length > 0) {
        await cdp(tabId, "Input.insertText", { text: params.text })
      }
      value = await readFieldValue(tabId, point.target)
    } else if (hasText && params.text.length > 0) {
      if (!clicked && point.target) {
        await focusTarget(tabId, point.target)
      }
      await cdp(tabId, "Input.insertText", { text: params.text })
      value = await readFieldValue(tabId, point.target)
    }

    if (params?.waitFor && !hasPendingDialog(tabId)) {
      await waitForCondition(tabId, params.waitFor)
    }

    const dialog = currentDialogOutcome(tabId)
    const observation = dialog?.pending ? undefined : await observeTab(tabId, params?.observe)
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
      ...(hitInfo && typeof hitInfo.hitTarget === "boolean"
        ? { hitTarget: hitInfo.hitTarget }
        : {}),
      ...(hitInfo?.hitElement ? { hitElement: hitInfo.hitElement } : {}),
      ...(dialog ? { dialog } : {}),
      ...(observation ? { observation } : {}),
    }
  })
}

export async function keyAction(tab, params) {
  const tabId = tab.id
  return withDialogPolicy(tabId, params?.dialog, params?.dialogPrompt, async () => {
    await ensureAttached(tabId)
    assertNoPendingDialog(tabId)
    const target = extractTarget(params)
    if (target) {
      const focused = await focusTarget(tabId, target)
      if (!focused) {
        throw new Error("target not found — take a fresh snapshot")
      }
    }
    const urlBefore = (await chrome.tabs.get(tabId).catch(() => tab))?.url ?? ""
    const repeat = typeof params?.repeat === "number" ? params.repeat : 1
    const dispatched = await raceWithPendingDialog(
      tabId,
      dispatchKeyChord(tabId, params?.key, repeat),
    )
    if (dispatched.interrupted || hasPendingDialog(tabId)) {
      const dialog = currentDialogOutcome(tabId)
      return {
        tabId,
        key: params?.key,
        repeat: Math.max(1, Math.min(20, Math.round(repeat || 1))),
        urlChanged: false,
        url: urlBefore,
        ...(dialog ? { dialog } : {}),
      }
    }
    const parsed = dispatched.value
    await delay(20)
    if (!hasPendingDialog(tabId)) {
      await waitForLoad(tabId)
    }
    if (params?.waitFor && !hasPendingDialog(tabId)) {
      await waitForCondition(tabId, params.waitFor)
    }
    const dialog = currentDialogOutcome(tabId)
    const observation = dialog?.pending ? undefined : await observeTab(tabId, params?.observe)
    const urlAfter = (await chrome.tabs.get(tabId).catch(() => tab))?.url ?? urlBefore
    return {
      tabId,
      key: params?.key,
      code: parsed.code,
      modifiers: parsed.modifiers,
      repeat: Math.max(1, Math.min(20, Math.round(repeat || 1))),
      urlChanged: urlAfter !== urlBefore,
      url: urlAfter,
      ...(dialog ? { dialog } : {}),
      ...(observation ? { observation } : {}),
    }
  })
}

export async function uploadAction(tab, params) {
  const tabId = tab.id
  const files = Array.isArray(params?.files)
    ? params.files.filter((f) => typeof f === "string")
    : []
  if (files.length === 0) {
    throw new Error("upload needs at least one file path")
  }
  await waitForLoad(tabId)
  await ensureAttached(tabId)
  const target = extractTarget(params) ?? { selector: 'input[type="file"]' }
  const finderExpr = await resolveExpression(target)

  await cdp(tabId, "DOM.getDocument", { depth: -1, pierce: true })
  const evaluated = await cdp(tabId, "Runtime.evaluate", {
    expression: `(() => {
      const found = ${finderExpr}
      const el = found ? found.el : null
      if (!el) return null
      if (el.tagName === "INPUT" && String(el.type).toLowerCase() === "file") return el
      if (el.tagName === "LABEL" && el.control && el.control.type === "file") return el.control
      const nested = el.querySelector && el.querySelector('input[type="file"]')
      return nested || null
    })()`,
    returnByValue: false,
  })
  const objectId = evaluated.result?.objectId
  if (!objectId) {
    throw new Error("file input not found — take a fresh snapshot or pass a selector")
  }

  try {
    const { nodeId } = await cdp(tabId, "DOM.requestNode", { objectId })
    if (!nodeId) {
      throw new Error("could not resolve file input DOM node")
    }
    await cdp(tabId, "DOM.setFileInputFiles", { nodeId, files })
  } finally {
    await cdp(tabId, "Runtime.releaseObject", { objectId }).catch(() => false)
  }

  await delay(30)
  if (params?.waitFor) {
    await waitForCondition(tabId, params.waitFor)
  }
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
  const target = extractTarget(params)
  if (!target) {
    throw new Error("copy needs a ref from snapshot or a selector")
  }
  const finderExpr = await resolveExpression(target)
  const found = await evaluate(
    tabId,
    `(() => {
      const hit = ${finderExpr}
      const el = hit ? hit.el : null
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
  if (!found) {
    throw new Error("target not found — take a fresh snapshot")
  }
  return { tabId, value: found.value }
}
