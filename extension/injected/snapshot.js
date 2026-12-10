;(() => {
  const SELECTOR = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "[role=button]",
    "[role=link]",
    "[role=tab]",
    "[role=menuitem]",
    "[contenteditable=true]",
    "summary",
  ].join(",")

  const clean = (value) =>
    String(value ?? "")
      .trim()
      .split(/\s+/)
      .join(" ")
      .slice(0, 80)

  const elements = []
  let index = 0
  for (const el of document.querySelectorAll(SELECTOR)) {
    if (index >= 150) break
    const rect = el.getBoundingClientRect()
    if (rect.width < 4 || rect.height < 4) continue
    const style = getComputedStyle(el)
    if (style.visibility === "hidden" || style.display === "none") continue
    if (el.closest("[data-tabsmith-cursor]")) continue

    index += 1
    const ref = `e${index}`
    el.setAttribute("data-tabsmith-ref", ref)

    const tag = el.tagName.toLowerCase()
    const type = el.getAttribute("type")
    const isPassword = tag === "input" && (type || el.type || "").toLowerCase() === "password"
    const valueText = isPassword ? "" : el.value
    const entry = {
      ref,
      tag,
      text: clean(
        el.innerText ||
          valueText ||
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.getAttribute("title") ||
          el.getAttribute("alt"),
      ),
    }
    if (type) entry.type = type
    if (el.href) entry.href = el.href
    if (rect.bottom < 0 || rect.top > innerHeight) entry.offscreen = true
    elements.push(entry)
  }

  return { title: document.title, url: location.href, elements }
})()
