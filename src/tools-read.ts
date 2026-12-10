import {
  formatSnapshot,
  formatText,
  type SnapshotPayload,
  type TextPayload,
  type ToolContentPart,
} from "./format.ts"
import { redactSnapshot, redactTextPayload } from "./redact.ts"
import { requestTimeoutFor, type ToolResult, type ToolState, type WaitForInput } from "./tools.ts"

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

const ok = (text: string, metadata: Record<string, unknown> = {}): ToolResult => ({
  content: [{ type: "text", text }],
  metadata,
})

const fail = (text: string, error: unknown): ToolResult => ok(text, { error: describe(error) })

const sessionField = (state: ToolState) =>
  state.sessionId === undefined ? {} : { sessionId: state.sessionId }

type OpenedTab = {
  readonly id?: number
  readonly url?: string
  readonly windowId?: number
  readonly groupId?: number | null
}

type MultiTabEntry<T> =
  | ({ readonly tabId: number; readonly ok: true } & T)
  | { readonly tabId: number; readonly ok: false; readonly error?: string }

export const open = async (
  state: ToolState,
  url: string | undefined,
  options: { readonly urls?: readonly string[] | undefined } = {},
): Promise<ToolResult> => {
  try {
    const urls = options.urls?.filter((item) => item.trim().length > 0)
    if (urls && urls.length > 0) {
      const response = await state.channel.request<{ tabs?: OpenedTab[] }>("tabs.open", {
        urls,
        ...sessionField(state),
      })
      const tabs = response.tabs ?? []
      const lines = tabs.map((tab) => {
        const group = tab.groupId != null ? ` in group ${tab.groupId}` : ""
        return `Opened tab [${tab.id ?? "?"}] ${tab.url ?? "about:blank"}${group}`
      })
      return ok(lines.join("\n"), { tabs })
    }
    const tab = await state.channel.request<OpenedTab>("tabs.open", {
      url,
      ...sessionField(state),
    })
    const group = tab.groupId != null ? ` in group ${tab.groupId}` : ""
    return ok(`Opened tab [${tab.id ?? "?"}] ${tab.url ?? url ?? "about:blank"}${group}`, { tab })
  } catch (error) {
    return fail(`Cannot open a tab: ${describe(error)}`, error)
  }
}

export const snapshot = async (
  state: ToolState,
  tabId: number | undefined,
  options: {
    readonly tabIds?: readonly number[] | undefined
    readonly waitFor?: WaitForInput | undefined
    readonly reveal?: boolean | undefined
    readonly scope?: string | undefined
    readonly filter?: string | undefined
    readonly limit?: number | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const params = {
      tabId,
      ...sessionField(state),
      ...(options.tabIds && options.tabIds.length > 0 ? { tabIds: options.tabIds } : {}),
      ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
      ...(options.scope === undefined ? {} : { scope: options.scope }),
      ...(options.filter === undefined ? {} : { filter: options.filter }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }
    if (options.tabIds && options.tabIds.length > 0) {
      const raw = await state.channel.request<{ results?: MultiTabEntry<SnapshotPayload>[] }>(
        "page.snapshot",
        params,
        requestTimeoutFor(options.waitFor),
      )
      const results = (raw.results ?? []).map((entry) => {
        if (!entry.ok) return entry
        const redacted = options.reveal === true ? entry : redactSnapshot(entry)
        return { ...entry, ...redacted }
      })
      const blocks = results.map((entry) =>
        entry.ok
          ? `=== Tab [${entry.tabId}] ===\n${formatSnapshot(entry)}`
          : `=== Tab [${entry.tabId}] ===\nerror: ${entry.error ?? "snapshot failed"}`,
      )
      return ok(blocks.join("\n\n"), { results })
    }
    const raw = await state.channel.request<SnapshotPayload>(
      "page.snapshot",
      params,
      requestTimeoutFor(options.waitFor),
    )
    const result = options.reveal === true ? raw : redactSnapshot(raw)
    return ok(formatSnapshot(result), { ...result })
  } catch (error) {
    return fail(`Cannot snapshot the page: ${describe(error)}`, error)
  }
}

export const text = async (
  state: ToolState,
  tabId: number | undefined,
  options: {
    readonly tabIds?: readonly number[] | undefined
    readonly waitFor?: WaitForInput | undefined
    readonly reveal?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const params = {
      tabId,
      ...sessionField(state),
      ...(options.tabIds && options.tabIds.length > 0 ? { tabIds: options.tabIds } : {}),
      ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
    }
    if (options.tabIds && options.tabIds.length > 0) {
      const raw = await state.channel.request<{ results?: MultiTabEntry<TextPayload>[] }>(
        "page.text",
        params,
        requestTimeoutFor(options.waitFor),
      )
      const results = (raw.results ?? []).map((entry) => {
        if (!entry.ok) return entry
        const redacted = options.reveal === true ? entry : redactTextPayload(entry)
        return { ...entry, ...redacted }
      })
      const blocks = results.map((entry) =>
        entry.ok
          ? `=== Tab [${entry.tabId}] ===\n${formatText(entry)}`
          : `=== Tab [${entry.tabId}] ===\nerror: ${entry.error ?? "text read failed"}`,
      )
      return ok(blocks.join("\n\n"), { results })
    }
    const raw = await state.channel.request<TextPayload>(
      "page.text",
      params,
      requestTimeoutFor(options.waitFor),
    )
    const result = options.reveal === true ? raw : redactTextPayload(raw)
    const body = (result.text ?? "").trim()
    return ok(formatText(result), {
      title: result.title,
      url: result.url,
      length: body.length,
    })
  } catch (error) {
    return fail(`Cannot read the page text: ${describe(error)}`, error)
  }
}

export const screenshot = async (
  state: ToolState,
  tabId: number | undefined,
  options: {
    readonly tabIds?: readonly number[] | undefined
    readonly waitFor?: WaitForInput | undefined
    readonly annotate?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const params = {
      tabId,
      ...sessionField(state),
      ...(options.tabIds && options.tabIds.length > 0 ? { tabIds: options.tabIds } : {}),
      ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
      ...(options.annotate === undefined ? {} : { annotate: options.annotate }),
    }
    if (options.tabIds && options.tabIds.length > 0) {
      const raw = await state.channel.request<{
        results?: MultiTabEntry<{ readonly data?: string; readonly annotated?: boolean }>[]
      }>("page.screenshot", params, requestTimeoutFor(options.waitFor))
      const results = raw.results ?? []
      const content: ToolContentPart[] = []
      for (const entry of results) {
        if (!entry.ok) {
          content.push({
            type: "text",
            text: `Screenshot of tab [${entry.tabId}] failed: ${entry.error ?? "unknown error"}`,
          })
          continue
        }
        const note = entry.annotated ? " (annotated with snapshot refs)" : ""
        content.push({ type: "text", text: `Screenshot of tab [${entry.tabId}]${note}.` })
        if (entry.data) {
          content.push({ type: "image", data: entry.data, mimeType: "image/png" })
        }
      }
      return {
        content:
          content.length > 0 ? content : [{ type: "text", text: "No screenshots captured." }],
        metadata: {
          results: results.map((entry) =>
            entry.ok
              ? { tabId: entry.tabId, ok: true, ...(entry.annotated ? { annotated: true } : {}) }
              : entry,
          ),
        },
      }
    }
    const result = await state.channel.request<{
      tabId?: number
      data?: string
      annotated?: boolean
    }>("page.screenshot", params, requestTimeoutFor(options.waitFor))
    if (!result.data) return ok("Screenshot returned no data.", { tabId: result.tabId })
    const note = result.annotated ? " (annotated with snapshot refs)" : ""
    return {
      content: [
        { type: "text", text: `Screenshot of tab [${result.tabId ?? "?"}]${note}.` },
        { type: "image", data: result.data, mimeType: "image/png" },
      ],
      metadata: { tabId: result.tabId, ...(result.annotated ? { annotated: true } : {}) },
    }
  } catch (error) {
    return fail(`Cannot take a screenshot: ${describe(error)}`, error)
  }
}
