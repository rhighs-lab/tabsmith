;(target) => {
  const REF_PATTERN = /^e\d{1,4}$/

  const unwrapControl = (found, preferInput) => {
    if (!found?.el) {
      return null
    }
    if (preferInput && found.el.tagName === "LABEL" && found.el.control) {
      return { el: found.el.control, frames: found.frames }
    }
    return found
  }

  const queryDeep = (root, selector, frames = []) => {
    try {
      const direct = root.querySelector(selector)
      if (direct) {
        return { el: direct, frames }
      }
    } catch {
      return null
    }
    const nodes = root.querySelectorAll ? root.querySelectorAll("*") : []
    for (const node of nodes) {
      if (node.shadowRoot) {
        const hit = queryDeep(node.shadowRoot, selector, frames)
        if (hit) {
          return hit
        }
      }
      if (node.tagName === "IFRAME" || node.tagName === "FRAME") {
        try {
          if (node.contentDocument) {
            const hit = queryDeep(node.contentDocument, selector, [...frames, node])
            if (hit) {
              return hit
            }
          }
        } catch {}
      }
    }
    return null
  }

  const findByTextDeep = (root, needle, preferInput, frames = []) => {
    const wanted = needle.trim().toLowerCase()
    const matches = []
    const walk = (nodeRoot, curFrames) => {
      const nodes = nodeRoot.querySelectorAll ? nodeRoot.querySelectorAll("*") : []
      for (const el of nodes) {
        if (
          el.closest &&
          (el.closest("[data-tabsmith-cursor]") || el.closest("[data-tabsmith-annotate]"))
        ) {
          continue
        }
        const rect = el.getBoundingClientRect()
        if (rect.width >= 4 && rect.height >= 4) {
          const text = String(
            el.textContent ||
              el.getAttribute("aria-label") ||
              el.getAttribute("placeholder") ||
              el.getAttribute("title") ||
              el.getAttribute("name") ||
              "",
          )
            .trim()
            .split(/\s+/)
            .join(" ")
            .toLowerCase()
          if (text && (text === wanted || text.includes(wanted))) {
            const tag = el.tagName.toLowerCase()
            const inputBonus =
              preferInput &&
              (tag === "input" || tag === "textarea" || tag === "select" || tag === "label")
                ? 1
                : 0
            matches.push({
              el,
              frames: curFrames,
              inputBonus,
              exact: text === wanted,
              len: text.length,
            })
          }
        }
        if (el.shadowRoot) {
          walk(el.shadowRoot, curFrames)
        }
        if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
          try {
            if (el.contentDocument) {
              walk(el.contentDocument, [...curFrames, el])
            }
          } catch {}
        }
      }
    }
    walk(root, frames)
    if (matches.length === 0) {
      return null
    }
    matches.sort(
      (a, b) => b.inputBonus - a.inputBonus || Number(b.exact) - Number(a.exact) || a.len - b.len,
    )
    return unwrapControl({ el: matches[0].el, frames: matches[0].frames }, preferInput)
  }

  const preferInput = Boolean(target.preferInput)
  if (typeof target.ref === "string") {
    const cached = window.__tabsmithRefs?.get(target.ref)
    if (cached?.el?.isConnected) {
      return unwrapControl(cached, preferInput)
    }
    return unwrapControl(queryDeep(document, `[data-tabsmith-ref="${target.ref}"]`), preferInput)
  }
  if (typeof target.selector === "string") {
    return unwrapControl(queryDeep(document, target.selector), preferInput)
  }
  if (typeof target.text === "string" && target.text.trim().length > 0) {
    return findByTextDeep(document, target.text, preferInput)
  }
  if (typeof target.smart === "string" && target.smart.trim().length > 0) {
    const raw = target.smart.trim()
    if (REF_PATTERN.test(raw)) {
      const cached = window.__tabsmithRefs?.get(raw)
      if (cached?.el?.isConnected) {
        return unwrapControl(cached, preferInput)
      }
      const byRef = queryDeep(document, `[data-tabsmith-ref="${raw}"]`)
      if (byRef) {
        return unwrapControl(byRef, preferInput)
      }
    }
    const bySelector = queryDeep(document, raw)
    if (bySelector) {
      return unwrapControl(bySelector, preferInput)
    }
    return findByTextDeep(document, raw, preferInput)
  }
  return null
}
