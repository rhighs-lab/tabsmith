export type ToolContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string }

export type SnapshotElement = {
  readonly ref?: string
  readonly tag?: string
  readonly role?: string
  readonly type?: string
  readonly text?: string
  readonly value?: string
  readonly href?: string
  readonly offscreen?: boolean
  readonly checked?: boolean
  readonly selected?: boolean
  readonly disabled?: boolean
  readonly expanded?: boolean
  readonly focused?: boolean
  readonly rect?: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
}

export type SnapshotPayload = {
  readonly title?: string
  readonly url?: string
  readonly elements?: readonly SnapshotElement[]
  readonly truncated?: boolean
  readonly total?: number
}

export type TextPayload = {
  readonly title?: string
  readonly url?: string
  readonly text?: string
}

export type DialogPayload = {
  readonly type?: string
  readonly message?: string
  readonly url?: string
  readonly defaultPrompt?: string
  readonly pending?: boolean
  readonly handled?: boolean
  readonly action?: string
  readonly promptText?: string
}

export type ObservationPayload =
  | ({ readonly kind: "snapshot" } & SnapshotPayload)
  | ({ readonly kind: "text" } & TextPayload)
  | { readonly kind: "screenshot"; readonly tabId?: number; readonly data?: string }

export const formatSnapshot = (result: SnapshotPayload): string => {
  const elements = result.elements ?? []
  const lines = elements.map((element) => {
    const parts = [`[${element.ref ?? "?"}]`, element.tag ?? "?"]
    if (element.role) {
      parts.push(`role=${element.role}`)
    }
    if (element.type) {
      parts.push(`(${element.type})`)
    }
    if (element.text) {
      parts.push(`"${element.text}"`)
    }
    if (element.value !== undefined && element.value !== "" && element.value !== element.text) {
      parts.push(`value="${element.value}"`)
    }
    const flags: string[] = []
    if (element.checked) {
      flags.push("checked")
    }
    if (element.selected) {
      flags.push("selected")
    }
    if (element.disabled) {
      flags.push("disabled")
    }
    if (element.expanded !== undefined) {
      flags.push(element.expanded ? "expanded" : "collapsed")
    }
    if (element.focused) {
      flags.push("focused")
    }
    if (flags.length > 0) {
      parts.push(`[${flags.join(",")}]`)
    }
    if (element.href) {
      parts.push(`— ${element.href}`)
    }
    if (element.rect) {
      parts.push(
        `@${element.rect.x},${element.rect.y} ${element.rect.width}x${element.rect.height}`,
      )
    }
    if (element.offscreen) {
      parts.push("(offscreen)")
    }
    return parts.join(" ")
  })
  const countLine =
    result.truncated && typeof result.total === "number"
      ? `${elements.length} of ${result.total} element(s) (truncated — use scope or filter):`
      : `${elements.length} element(s):`
  return [`${result.title ?? "(untitled)"} — ${result.url ?? ""}`, countLine, ...lines].join("\n")
}

export const formatText = (result: TextPayload, limit = 6000): string => {
  const body = (result.text ?? "").trim()
  const clipped =
    body.length > limit
      ? `${body.slice(0, limit)}\n…(${body.length - limit} more characters)`
      : body
  return [`${result.title ?? "(untitled)"} — ${result.url ?? ""}`, "", clipped || "(no text)"].join(
    "\n",
  )
}

export const formatDialogLine = (dialog: DialogPayload): string => {
  const kind = dialog.type ?? "dialog"
  const state = dialog.pending
    ? "pending — call browser_dialog to accept or dismiss"
    : dialog.handled
      ? `${dialog.action ?? "handled"}`
      : "open"
  const promptPart =
    dialog.promptText !== undefined
      ? ` prompt=${JSON.stringify(dialog.promptText)}`
      : dialog.defaultPrompt
        ? ` default=${JSON.stringify(dialog.defaultPrompt)}`
        : ""
  return `dialog (${kind}, ${state}): ${JSON.stringify(dialog.message ?? "")}${promptPart}`
}

export const buildObservedContent = (
  summary: string,
  observation: ObservationPayload | undefined,
): ToolContentPart[] => {
  if (!observation) {
    return [{ type: "text", text: summary }]
  }
  if (observation.kind === "snapshot") {
    return [{ type: "text", text: `${summary}\n\n${formatSnapshot(observation)}` }]
  }
  if (observation.kind === "text") {
    return [{ type: "text", text: `${summary}\n\n${formatText(observation)}` }]
  }
  const parts: ToolContentPart[] = [{ type: "text", text: summary }]
  if (observation.data) {
    parts.push({ type: "image", data: observation.data, mimeType: "image/png" })
  }
  return parts
}
