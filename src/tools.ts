import { isStaleExtension } from "./bridge.ts"
import type { PromiseBrowserChannel } from "./channel.ts"
import { defaultCursor } from "./config.ts"

export type WaitForInput =
  | string
  | {
      readonly selector?: string | undefined
      readonly text?: string | undefined
      readonly url?: string | undefined
      readonly timeoutMs?: number | undefined
    }

export const requestTimeoutFor = (waitFor?: WaitForInput): number | undefined => {
  if (waitFor === undefined) return undefined
  if (typeof waitFor === "string") return 20_000
  const wait = waitFor.timeoutMs ?? 8_000
  return Math.min(120_000, Math.max(15_000, wait + 10_000))
}

export type ToolState = {
  readonly channel: PromiseBrowserChannel
}

export type ToolResult = {
  readonly content: Array<
    | { readonly type: "text"; readonly text: string }
    | { readonly type: "image"; readonly data: string; readonly mimeType: string }
  >
  readonly metadata: Record<string, unknown>
}

type TabSummary = {
  readonly id?: number
  readonly windowId?: number
  readonly active?: boolean
  readonly groupId?: number
  readonly title?: string
  readonly url?: string
}

type SnapshotElement = {
  readonly ref?: string
  readonly tag?: string
  readonly type?: string
  readonly text?: string
  readonly href?: string
  readonly offscreen?: boolean
}

const ok = (text: string, metadata: Record<string, unknown> = {}): ToolResult => ({
  content: [{ type: "text", text }],
  metadata,
})

const fail = (text: string, error: unknown): ToolResult =>
  ok(text, { error: error instanceof Error ? error.message : String(error) })

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const status = async (state: ToolState): Promise<ToolResult> => {
  try {
    const value = await state.channel.status()
    const lines: string[] = []
    if (value.mode === "owner") lines.push(`bridge: listening on 127.0.0.1:${value.port}`)
    if (value.mode === "proxy") {
      const owner = value.owner ? ` (pid ${value.owner.pid})` : ""
      lines.push(`bridge: shared instance on 127.0.0.1:${value.port}${owner}`)
    }
    if (value.mode === "unavailable")
      lines.push(`bridge: unavailable — ${value.error ?? "no bridge owner"}`)
    if (value.mode !== "unavailable" && value.error) lines.push(`error: ${value.error}`)
    lines.push(`extension: ${value.connected ? "connected" : "not connected"}`)
    lines.push(`paired: ${value.paired ? "yes" : "no"}`)
    if (value.extension?.version) lines.push(`extension version: ${value.extension.version}`)
    if (value.connected && isStaleExtension(value.extension)) {
      lines.push("extension is stale — reload Tabsmith Browser Bridge at chrome://extensions")
    }
    const recent = value.events.slice(-6)
    if (recent.length > 0) lines.push("", "recent activity:", ...recent)
    return ok(lines.join("\n"), {
      mode: value.mode,
      port: value.port,
      connected: value.connected,
      paired: value.paired,
      ...(value.owner === undefined ? {} : { owner: value.owner }),
      ...(value.error === undefined ? {} : { error: value.error }),
      ...(value.extension === undefined ? {} : { extension: value.extension }),
    })
  } catch (error) {
    return fail(`Cannot read the bridge status: ${describe(error)}`, error)
  }
}

export const pair = async (state: ToolState): Promise<ToolResult> => {
  try {
    const value = await state.channel.status()
    if (value.mode === "unavailable") {
      const message = value.error ?? "the browser bridge is unavailable"
      return ok(`Cannot pair: ${message}`, { error: message })
    }
    const result = await state.channel.pair()
    const seconds = Math.max(0, Math.round((result.expiresAt - Date.now()) / 1000))
    const lines = [
      `Pairing code: ${result.code} (valid for ${seconds}s)`,
      "",
      "Open the Tabsmith Browser Bridge extension in Chrome, paste the code, and click Pair.",
    ]
    if (value.connected) lines.push("An extension is already connected; pairing will replace it.")
    return ok(lines.join("\n"), { code: result.code, expiresAt: result.expiresAt })
  } catch (error) {
    return fail(`Cannot pair: ${describe(error)}`, error)
  }
}

export const tabs = async (state: ToolState): Promise<ToolResult> => {
  try {
    const list = await state.channel.request<TabSummary[]>("tabs.list")
    if (list.length === 0) return ok("No open tabs.", { tabs: [] })
    const lines = list.map((tab) => {
      const mark = tab.active ? "*" : " "
      const group = tab.groupId !== undefined && tab.groupId !== -1 ? ` {group:${tab.groupId}}` : ""
      return `${mark} [${tab.id ?? "?"}]${group} ${tab.title ?? "(untitled)"} — ${tab.url ?? "(url hidden)"}`
    })
    return ok(`${list.length} tab(s) (* = active):\n${lines.join("\n")}`, { tabs: list })
  } catch (error) {
    return fail(`Cannot list tabs: ${describe(error)}`, error)
  }
}

export const open = async (state: ToolState, url: string | undefined): Promise<ToolResult> => {
  try {
    const tab = await state.channel.request<{
      id?: number
      url?: string
      windowId?: number
      groupId?: number | null
    }>("tabs.open", { url })
    const group = tab.groupId != null ? ` in group ${tab.groupId}` : ""
    return ok(`Opened tab [${tab.id ?? "?"}] ${tab.url ?? url ?? "about:blank"}${group}`, { tab })
  } catch (error) {
    return fail(`Cannot open a tab: ${describe(error)}`, error)
  }
}

export const group = async (state: ToolState, tabId: number | undefined): Promise<ToolResult> => {
  try {
    const result = await state.channel.request<{ tabId?: number; groupId?: number }>("tabs.group", {
      tabId,
    })
    return ok(
      `Tab [${result.tabId ?? "?"}] is now in the Tabsmith group (${result.groupId ?? "?"})`,
      { result },
    )
  } catch (error) {
    return fail(`Cannot group the tab: ${describe(error)}`, error)
  }
}

export const snapshot = async (
  state: ToolState,
  tabId: number | undefined,
  options: { readonly waitFor?: WaitForInput | undefined } = {},
): Promise<ToolResult> => {
  try {
    const result = await state.channel.request<{
      title?: string
      url?: string
      elements?: SnapshotElement[]
    }>(
      "page.snapshot",
      { tabId, ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }) },
      requestTimeoutFor(options.waitFor),
    )
    const elements = result.elements ?? []
    const lines = elements.map((element) => {
      const parts = [`[${element.ref ?? "?"}]`, element.tag ?? "?"]
      if (element.type) parts.push(`(${element.type})`)
      if (element.text) parts.push(`"${element.text}"`)
      if (element.href) parts.push(`— ${element.href}`)
      if (element.offscreen) parts.push("(offscreen)")
      return parts.join(" ")
    })
    return ok(
      [
        `${result.title ?? "(untitled)"} — ${result.url ?? ""}`,
        `${elements.length} element(s):`,
        ...lines,
      ].join("\n"),
      { ...result },
    )
  } catch (error) {
    return fail(`Cannot snapshot the page: ${describe(error)}`, error)
  }
}

export const pointer = async (
  state: ToolState,
  input: {
    tabId?: number | undefined
    ref?: string | undefined
    selector?: string | undefined
    x?: number | undefined
    y?: number | undefined
    click?: boolean | undefined
    text?: string | undefined
    cursor?: boolean | undefined
    waitFor?: WaitForInput | undefined
  },
): Promise<ToolResult> => {
  try {
    const payload = {
      ...input,
      cursor: input.cursor ?? defaultCursor(),
    }
    const result = await state.channel.request<{
      tabId?: number
      x?: number
      y?: number
      clicked?: boolean
      target?: string
    }>("page.pointer", payload, requestTimeoutFor(input.waitFor))
    const action = result.clicked ? "Clicked" : "Moved the pointer to"
    const target = result.target ? ` — ${result.target}` : ""
    return ok(`${action} (${result.x}, ${result.y}) on tab [${result.tabId ?? "?"}]${target}`, {
      result,
    })
  } catch (error) {
    return fail(`Cannot move the pointer: ${describe(error)}`, error)
  }
}

export const text = async (
  state: ToolState,
  tabId: number | undefined,
  options: { readonly waitFor?: WaitForInput | undefined } = {},
): Promise<ToolResult> => {
  try {
    const result = await state.channel.request<{ title?: string; url?: string; text?: string }>(
      "page.text",
      {
        tabId,
        ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
      },
      requestTimeoutFor(options.waitFor),
    )
    const body = (result.text ?? "").trim()
    const clipped =
      body.length > 6000 ? `${body.slice(0, 6000)}\n…(${body.length - 6000} more characters)` : body
    return ok(
      [`${result.title ?? "(untitled)"} — ${result.url ?? ""}`, "", clipped || "(no text)"].join(
        "\n",
      ),
      {
        title: result.title,
        url: result.url,
        length: body.length,
      },
    )
  } catch (error) {
    return fail(`Cannot read the page text: ${describe(error)}`, error)
  }
}

export const navigate = async (
  state: ToolState,
  tabId: number | undefined,
  url: string | undefined,
  options: { readonly waitFor?: WaitForInput | undefined } = {},
): Promise<ToolResult> => {
  try {
    const result = await state.channel.request<{
      tabId?: number
      url?: string
      loaded?: boolean
      settled?: boolean
    }>(
      "page.navigate",
      {
        tabId,
        url,
        ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
      },
      requestTimeoutFor(options.waitFor),
    )
    const suffix = result.loaded === false ? " (still loading)" : ""
    return ok(`Navigated tab [${result.tabId ?? "?"}] to ${result.url ?? url ?? "?"}${suffix}`, {
      result,
    })
  } catch (error) {
    return fail(`Cannot navigate: ${describe(error)}`, error)
  }
}

export const screenshot = async (
  state: ToolState,
  tabId: number | undefined,
  options: { readonly waitFor?: WaitForInput | undefined } = {},
): Promise<ToolResult> => {
  try {
    const result = await state.channel.request<{ tabId?: number; data?: string }>(
      "page.screenshot",
      {
        tabId,
        ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
      },
      requestTimeoutFor(options.waitFor),
    )
    if (!result.data) return ok("Screenshot returned no data.", { tabId: result.tabId })
    return {
      content: [
        { type: "text", text: `Screenshot of tab [${result.tabId ?? "?"}].` },
        { type: "image", data: result.data, mimeType: "image/png" },
      ],
      metadata: { tabId: result.tabId },
    }
  } catch (error) {
    return fail(`Cannot take a screenshot: ${describe(error)}`, error)
  }
}
