((target) => {
  const queryDeep = (root, selector, frames = []) => {
    try {
      const direct = root.querySelector(selector)
      if (direct) return { el: direct, frames }
    } catch {
      return null
    }
    const nodes = root.querySelectorAll ? root.querySelectorAll("*") : []
    for (const node of nodes) {
      if (node.shadowRoot) {
        const hit = queryDeep(node.shadowRoot, selector, frames)
        if (hit) return hit
      }
      if (node.tagName === "IFRAME" || node.tagName === "FRAME") {
        try {
          if (node.contentDocument) {
            const hit = queryDeep(node.contentDocument, selector, [...frames, node])
            if (hit) return hit
          }
        } catch {
          continue
        }
      }
    }
    return null
  }

  const findByTextDeep = (root, needle, frames = []) => {
    const wanted = needle.trim().toLowerCase()
    const matches = []
    const walk = (nodeRoot, curFrames) => {
      const nodes = nodeRoot.querySelectorAll ? nodeRoot.querySelectorAll("*") : []
      for (const el of nodes) {
        if (el.closest && (el.closest("[data-tabsmith-cursor]") || el.closest("[data-tabsmith-annotate]"))) {
          continue
        }
        const rect = el.getBoundingClientRect()
        if (rect.width >= 4 && rect.height >= 4) {
          const text = String(el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || "")
            .trim()
            .split(/\s+/)
            .join(" ")
            .toLowerCase()
          if (text && (text === wanted || text.includes(wanted))) {
            matches.push({ el, frames: curFrames, exact: text === wanted, len: text.length })
          }
        }
        if (el.shadowRoot) walk(el.shadowRoot, curFrames)
        if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
          try {
            if (el.contentDocument) walk(el.contentDocument, [...curFrames, el])
          } catch {
            continue
          }
        }
      }
    }
    walk(root, frames)
    if (matches.length === 0) return null
    matches.sort((a, b) => Number(b.exact) - Number(a.exact) || a.len - b.len)
    return { el: matches[0].el, frames: matches[0].frames }
  }

  if (typeof target.ref === "string") {
    const cached = window.__tabsmithRefs?.get(target.ref)
    if (cached && cached.el && cached.el.isConnected) return cached
    return queryDeep(document, `[data-tabsmith-ref="${target.ref}"]`)
  }
  if (typeof target.selector === "string") {
    return queryDeep(document, target.selector)
  }
  if (typeof target.text === "string" && target.text.trim().length > 0) {
    return findByTextDeep(document, target.text)
  }
  return null
})
