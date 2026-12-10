import { delay, ensureAttached, evaluate, injectedScript } from "./cdp.js"
import { assertNoPendingDialog, currentDialogOutcome, hasPendingDialog } from "./dialogs.js"
import { observeTab } from "./observe.js"
import { waitForCondition } from "./settle.js"

const VALID_DIRECTIONS = new Set(["up", "down", "left", "right", "top", "bottom"])

async function resolveExpr(target) {
  const resolver = await injectedScript("resolve")
  return `(${resolver})(${JSON.stringify(target)})`
}

export async function trySelectOption(tabId, target, desiredValue) {
  if (!target || typeof desiredValue !== "string") {
    return { isSelect: false }
  }
  const finderExpr = await resolveExpr(target)
  const outcome = await evaluate(
    tabId,
    `(() => {
      const found = ${finderExpr}
      const el = found ? found.el : null
      if (!el || el.tagName !== "SELECT") return { isSelect: false }
      const raw = ${JSON.stringify(desiredValue)}
      const wanted = raw.trim().toLowerCase()
      const options = Array.from(el.options || [])
      let match = options.find((opt) => opt.value === raw)
      if (!match) match = options.find((opt) => String(opt.text || "").trim() === raw.trim())
      if (!match) {
        match = options.find(
          (opt) =>
            String(opt.value || "").toLowerCase() === wanted ||
            String(opt.text || "").trim().toLowerCase() === wanted,
        )
      }
      if (!match) {
        const preview = options
          .slice(0, 10)
          .map((opt) => opt.text ? opt.text.trim() + " (" + opt.value + ")" : opt.value)
          .join(", ")
        return { isSelect: true, error: "option not found: " + JSON.stringify(raw) + " — available: " + preview }
      }
      if (typeof el.focus === "function") el.focus()
      el.value = match.value
      match.selected = true
      el.dispatchEvent(new Event("input", { bubbles: true }))
      el.dispatchEvent(new Event("change", { bubbles: true }))
      return {
        isSelect: true,
        value: String(el.value ?? ""),
        label: String(match.text || "").trim(),
      }
    })()`,
  )
  if (outcome?.error) {
    throw new Error(outcome.error)
  }
  return outcome ?? { isSelect: false }
}

export async function scrollAction(tab, params, target) {
  const tabId = tab.id
  await ensureAttached(tabId)
  assertNoPendingDialog(tabId)

  const direction =
    typeof params?.direction === "string" && params.direction.trim().length > 0
      ? params.direction.trim().toLowerCase()
      : null
  if (direction && !VALID_DIRECTIONS.has(direction)) {
    throw new Error(
      `invalid scroll direction: ${direction} (use up, down, left, right, top, or bottom)`,
    )
  }
  const intoView = params?.intoView === true || (Boolean(target) && !direction)
  const amount =
    typeof params?.amount === "number" && Number.isFinite(params.amount) && params.amount > 0
      ? Math.round(params.amount)
      : 600
  const finderExpr = target ? await resolveExpr(target) : "null"

  const metrics = await evaluate(
    tabId,
    `(() => {
      const direction = ${JSON.stringify(direction)}
      const amount = ${amount}
      const intoView = ${intoView ? "true" : "false"}
      const hasTarget = ${target ? "true" : "false"}
      let el = null
      let frames = []
      if (hasTarget) {
        const found = ${finderExpr}
        if (!found || !found.el) return { error: "scroll target not found — take a fresh snapshot" }
        el = found.el
        frames = found.frames || []
      }
      if (intoView && el) {
        el.scrollIntoView({ block: "center", inline: "center" })
        for (const frame of frames) frame.scrollIntoView({ block: "center", inline: "center" })
      }
      const isScrollable = (node) =>
        Boolean(node) &&
        (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1)
      if (direction) {
        if (el && isScrollable(el)) {
          if (direction === "down") el.scrollBy({ top: amount })
          else if (direction === "up") el.scrollBy({ top: -amount })
          else if (direction === "right") el.scrollBy({ left: amount })
          else if (direction === "left") el.scrollBy({ left: -amount })
          else if (direction === "top") el.scrollTo({ top: 0 })
          else if (direction === "bottom") el.scrollTo({ top: el.scrollHeight })
          return {
            container: el.tagName.toLowerCase() + (el.id ? "#" + el.id : ""),
            scrollX: Math.round(el.scrollLeft),
            scrollY: Math.round(el.scrollTop),
            maxScrollX: Math.max(0, Math.round(el.scrollWidth - el.clientWidth)),
            maxScrollY: Math.max(0, Math.round(el.scrollHeight - el.clientHeight)),
            viewportWidth: Math.round(el.clientWidth),
            viewportHeight: Math.round(el.clientHeight),
          }
        }
        const doc = document.scrollingElement || document.documentElement || document.body
        if (direction === "down") window.scrollBy({ top: amount })
        else if (direction === "up") window.scrollBy({ top: -amount })
        else if (direction === "right") window.scrollBy({ left: amount })
        else if (direction === "left") window.scrollBy({ left: -amount })
        else if (direction === "top") window.scrollTo({ top: 0 })
        else if (direction === "bottom") window.scrollTo({ top: doc ? doc.scrollHeight : 999999 })
      }
      const doc = document.scrollingElement || document.documentElement || document.body
      return {
        scrollX: Math.round(window.scrollX || 0),
        scrollY: Math.round(window.scrollY || 0),
        maxScrollX: Math.max(0, Math.round((doc ? doc.scrollWidth : 0) - window.innerWidth)),
        maxScrollY: Math.max(0, Math.round((doc ? doc.scrollHeight : 0) - window.innerHeight)),
        viewportWidth: Math.round(window.innerWidth),
        viewportHeight: Math.round(window.innerHeight),
      }
    })()`,
  )
  if (metrics?.error) {
    throw new Error(metrics.error)
  }
  await delay(40)
  if (params?.waitFor && !hasPendingDialog(tabId)) {
    await waitForCondition(tabId, params.waitFor)
  }
  const dialog = currentDialogOutcome(tabId)
  const observation = dialog?.pending ? undefined : await observeTab(tabId, params?.observe)
  return {
    tabId,
    ...(direction ? { direction } : {}),
    ...(intoView ? { intoView: true } : {}),
    ...metrics,
    ...(dialog ? { dialog } : {}),
    ...(observation ? { observation } : {}),
  }
}
