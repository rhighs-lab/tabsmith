import { cdp, ensureAttached, evaluate, runInPage } from "./cdp.js"
import { settlePage, waitForLoad } from "./settle.js"

export async function captureText(tabId) {
  const current = await chrome.tabs.get(tabId).catch(() => null)
  const text = await evaluate(
    tabId,
    `(() => { const body = document.body; if (!body) return ""; return String(body.innerText || "").slice(0, 12000) })()`,
  )
  return { title: current?.title ?? "", url: current?.url ?? "", text: text ?? "" }
}

export async function captureScreenshot(tabId) {
  const shot = await cdp(tabId, "Page.captureScreenshot", { format: "png" })
  return { tabId, data: shot.data }
}

export async function captureSnapshot(tabId) {
  return runInPage(tabId, "snapshot")
}

export async function observeTab(tabId, mode, options = {}) {
  if (!mode || mode === "none") return undefined
  if (mode !== "snapshot" && mode !== "text" && mode !== "screenshot") {
    throw new Error(`invalid observe mode: ${mode}`)
  }
  await waitForLoad(tabId)
  await ensureAttached(tabId)
  if (options.settle !== false) {
    await settlePage(tabId, { maxWaitMs: options.maxWaitMs ?? 2000 })
  }
  if (mode === "snapshot") {
    return { kind: "snapshot", ...(await captureSnapshot(tabId)) }
  }
  if (mode === "text") {
    return { kind: "text", ...(await captureText(tabId)) }
  }
  return { kind: "screenshot", ...(await captureScreenshot(tabId)) }
}
