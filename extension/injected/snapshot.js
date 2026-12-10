;(options = {}) => {
  const CORE_SELECTOR = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "label",
    "[contenteditable=true]",
    '[contenteditable=""]',
    "[role=button]",
    "[role=link]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=menuitemcheckbox]",
    "[role=menuitemradio]",
    "[role=option]",
    "[role=combobox]",
    "[role=checkbox]",
    "[role=radio]",
    "[role=switch]",
    "[role=listbox]",
    "[role=treeitem]",
    '[tabindex]:not([tabindex="-1"])',
  ].join(",")

  const STRUCTURAL_TAGS = new Set([
    "html",
    "body",
    "main",
    "form",
    "section",
    "article",
    "header",
    "footer",
    "nav",
    "ul",
    "ol",
    "table",
    "tbody",
    "thead",
    "tr",
  ])

  const CHECKABLE_ROLES = new Set([
    "checkbox",
    "radio",
    "switch",
    "menuitemcheckbox",
    "menuitemradio",
  ])

  const clean = (value, max = 80) =>
    String(value ?? "")
      .trim()
      .split(/\s+/)
      .join(" ")
      .slice(0, max)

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

  const labelByIds = (doc, ids) => {
    if (!ids) {
      return ""
    }
    const parts = []
    for (const id of String(ids).trim().split(/\s+/)) {
      const target = doc.getElementById ? doc.getElementById(id) : null
      if (target) {
        const text = clean(target.textContent || target.textContent || "")
        if (text) {
          parts.push(text)
        }
      }
    }
    return parts.join(" ")
  }

  const nearestLabel = (el, doc) => {
    if (el.labels && el.labels.length > 0) {
      const text = clean(
        Array.from(el.labels)
          .map((item) => item.textContent || item.textContent || "")
          .join(" "),
      )
      if (text) {
        return text
      }
    }
    if (el.id && doc.querySelector) {
      try {
        const linked = doc.querySelector(`label[for="${CSS.escape(el.id)}"]`)
        if (linked) {
          const text = clean(linked.textContent || linked.textContent || "")
          if (text) {
            return text
          }
        }
      } catch {
        return ""
      }
    }
    const parentLabel = el.closest ? el.closest("label") : null
    if (parentLabel && parentLabel !== el) {
      const text = clean(parentLabel.textContent || parentLabel.textContent || "")
      if (text) {
        return text
      }
    }
    return ""
  }

  const fallbackRowHint = (el) => {
    const svgTitle = el.querySelector ? el.querySelector("svg title") : null
    if (svgTitle?.textContent) {
      return clean(svgTitle.textContent)
    }
    const img = el.querySelector ? el.querySelector("img[alt]") : null
    if (img?.getAttribute("alt")) {
      return clean(img.getAttribute("alt"))
    }
    const row = el.closest ? el.closest("tr, [role=row], li") : null
    if (row && row !== el) {
      const rowText = clean(row.textContent || row.textContent || "", 48)
      if (rowText) {
        return `${el.tagName.toLowerCase()} (${rowText})`
      }
    }
    return ""
  }

  const labelFor = (el, doc, isPassword) => {
    const aria = clean(el.getAttribute("aria-label"))
    if (aria) {
      return aria
    }
    const labelled = clean(labelByIds(doc, el.getAttribute("aria-labelledby")))
    if (labelled) {
      return labelled
    }
    const tag = el.tagName.toLowerCase()
    const visible = clean(el.textContent)
    if (visible) {
      return visible
    }
    if (!isPassword && (tag === "input" || tag === "textarea")) {
      const type = String(el.type || el.getAttribute("type") || "").toLowerCase()
      if (type !== "checkbox" && type !== "radio") {
        const val = clean(el.value)
        if (val) {
          return val
        }
      }
    }
    if (tag === "select" && el.selectedOptions && el.selectedOptions.length > 0) {
      const opt = clean(el.selectedOptions[0]?.textContent || "")
      if (opt) {
        return opt
      }
    }
    const associated = nearestLabel(el, doc)
    if (associated) {
      return associated
    }
    const attrs =
      el.getAttribute("placeholder") ||
      el.getAttribute("title") ||
      el.getAttribute("alt") ||
      el.getAttribute("name") ||
      el.getAttribute("data-testid") ||
      el.getAttribute("data-test-id") ||
      el.getAttribute("data-cy")
    const fromAttr = clean(attrs)
    if (fromAttr) {
      return fromAttr
    }
    return fallbackRowHint(el)
  }

  const isInteractive = (el, style, rect, viewArea) => {
    if (el.matches?.(CORE_SELECTOR)) {
      return true
    }
    if (el.hasAttribute("onclick") || typeof el.onclick === "function") {
      return true
    }
    if (style.cursor === "pointer") {
      const tag = el.tagName.toLowerCase()
      if (STRUCTURAL_TAGS.has(tag)) {
        return false
      }
      if (viewArea > 0 && rect.width * rect.height > viewArea * 0.5) {
        return false
      }
      if (el.querySelector?.(CORE_SELECTOR)) {
        return false
      }
      return true
    }
    return false
  }

  const computeFrameOffset = (frames) => {
    let x = 0
    let y = 0
    for (const frame of frames) {
      const r = frame.getBoundingClientRect()
      x += r.left + (frame.clientLeft || 0)
      y += r.top + (frame.clientTop || 0)
    }
    return { x, y }
  }

  const scopeSelector =
    typeof options.scope === "string" && options.scope.trim() ? options.scope.trim() : null
  const filterText =
    typeof options.filter === "string" && options.filter.trim()
      ? options.filter.trim().toLowerCase()
      : null
  const rawLimit = typeof options.limit === "number" ? Math.round(options.limit) : 200
  const limit = Math.max(1, Math.min(500, rawLimit))

  let startNode = document
  let startFrames = []
  if (scopeSelector) {
    const found = queryDeep(document, scopeSelector)
    if (!found) {
      throw new Error(`scope selector not found: ${scopeSelector}`)
    }
    startNode = found.el
    startFrames = found.frames
  }

  const refs = new Map()
  const seen = new WeakSet()
  const elements = []
  let total = 0
  const viewArea = window.innerWidth * window.innerHeight

  const consider = (el, rootNode, doc, win, frames, offsetX, offsetY) => {
    if (el?.nodeType !== 1 || seen.has(el)) {
      return
    }
    seen.add(el)
    if (el.hasAttribute("data-tabsmith-cursor") || el.hasAttribute("data-tabsmith-annotate")) {
      return
    }
    if (
      el.closest &&
      (el.closest("[data-tabsmith-cursor]") || el.closest("[data-tabsmith-annotate]"))
    ) {
      return
    }

    const rect = el.getBoundingClientRect()
    const style = win.getComputedStyle(el)
    if (
      rect.width >= 4 &&
      rect.height >= 4 &&
      style.visibility !== "hidden" &&
      style.display !== "none" &&
      style.opacity !== "0" &&
      isInteractive(el, style, rect, viewArea)
    ) {
      const tag = el.tagName.toLowerCase()
      const type = el.getAttribute("type")
      const role = el.getAttribute("role")
      const lowerType = String(type || el.type || "").toLowerCase()
      const isPassword = tag === "input" && lowerType === "password"
      const text = labelFor(el, doc, isPassword)
      let value
      if (!isPassword) {
        if (
          tag === "input" &&
          lowerType !== "checkbox" &&
          lowerType !== "radio" &&
          lowerType !== "button" &&
          lowerType !== "submit"
        ) {
          const val = clean(el.value)
          if (val) {
            value = val
          }
        } else if (tag === "textarea") {
          const val = clean(el.value)
          if (val) {
            value = val
          }
        } else if (tag === "select") {
          const val = clean(el.value)
          if (val) {
            value = val
          }
        }
      }

      const haystack = [text, value, tag, role, type, el.href]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
      if (!filterText || haystack.includes(filterText)) {
        total += 1
        if (elements.length < limit) {
          const ref = `e${elements.length + 1}`
          el.setAttribute("data-tabsmith-ref", ref)
          refs.set(ref, { el, frames })

          const boxX = Math.round(rect.left + offsetX)
          const boxY = Math.round(rect.top + offsetY)
          const boxW = Math.round(rect.width)
          const boxH = Math.round(rect.height)
          const entry = {
            ref,
            tag,
            text,
            rect: { x: boxX, y: boxY, width: boxW, height: boxH },
          }
          if (role) {
            entry.role = role
          }
          if (type) {
            entry.type = type
          }
          if (value !== undefined) {
            entry.value = value
          }
          if (el.href) {
            entry.href = el.href
          }

          const isCheckable =
            (tag === "input" && (lowerType === "checkbox" || lowerType === "radio")) ||
            (role !== null && CHECKABLE_ROLES.has(role))
          if (isCheckable) {
            const ariaChecked = el.getAttribute("aria-checked")
            entry.checked = ariaChecked !== null ? ariaChecked === "true" : Boolean(el.checked)
          }
          const ariaSelected = el.getAttribute("aria-selected")
          if (ariaSelected === "true" || el.selected === true) {
            entry.selected = true
          }
          if (el.disabled === true || el.getAttribute("aria-disabled") === "true") {
            entry.disabled = true
          }
          const ariaExpanded = el.getAttribute("aria-expanded")
          if (ariaExpanded !== null) {
            entry.expanded = ariaExpanded === "true"
          } else if (
            tag === "summary" &&
            el.parentElement &&
            el.parentElement.tagName === "DETAILS"
          ) {
            entry.expanded = Boolean(el.parentElement.open)
          }
          if (rootNode.activeElement === el || doc.activeElement === el) {
            entry.focused = true
          }
          if (
            boxY + boxH < 0 ||
            boxY > window.innerHeight ||
            boxX + boxW < 0 ||
            boxX > window.innerWidth
          ) {
            entry.offscreen = true
          }
          elements.push(entry)
        }
      }
    }

    if (el.shadowRoot) {
      walkRoot(el.shadowRoot, doc, win, frames, offsetX, offsetY)
    }
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      try {
        const childDoc = el.contentDocument
        const childWin = el.contentWindow
        if (childDoc && childWin) {
          const nextOffsetX = offsetX + rect.left + (el.clientLeft || 0)
          const nextOffsetY = offsetY + rect.top + (el.clientTop || 0)
          walkRoot(childDoc, childDoc, childWin, [...frames, el], nextOffsetX, nextOffsetY)
        }
      } catch {
        return
      }
    }
  }

  const walkRoot = (rootNode, doc, win, frames, offsetX, offsetY) => {
    const list = rootNode.querySelectorAll ? rootNode.querySelectorAll("*") : []
    for (const child of list) {
      consider(child, rootNode, doc, win, frames, offsetX, offsetY)
    }
  }

  const startDoc = startNode.ownerDocument || document
  const startWin = startDoc.defaultView || window
  const startOffset = computeFrameOffset(startFrames)
  if (startNode.nodeType === 1) {
    consider(
      startNode,
      startNode.getRootNode ? startNode.getRootNode() : startDoc,
      startDoc,
      startWin,
      startFrames,
      startOffset.x,
      startOffset.y,
    )
  }
  walkRoot(startNode, startDoc, startWin, startFrames, startOffset.x, startOffset.y)

  window.__tabsmithRefs = refs
  return {
    title: document.title,
    url: location.href,
    elements,
    total,
    ...(total > elements.length ? { truncated: true } : {}),
  }
}
