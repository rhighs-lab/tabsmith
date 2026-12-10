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
  options: {
    readonly urls?: readonly string[] | undefined
    readonly active?: boolean | undefined
    readonly keepOpen?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const shared = {
      ...sessionField(state),
      ...(options.active === undefined ? {} : { active: options.active }),
      ...(options.keepOpen === undefined ? {} : { keepOpen: options.keepOpen }),
    }
    const urls = options.urls?.filter((item) => item.trim().length > 0)
    if (urls && urls.length > 0) {
      const response = await state.channel.request<{ tabs?: OpenedTab[] }>("tabs.open", {
        urls,
        ...shared,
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
      ...shared,
    })
    const group = tab.groupId != null ? ` in group ${tab.groupId}` : ""
    return ok(`Opened tab [${tab.id ?? "?"}] ${tab.url ?? url ?? "about:blank"}${group}`, { tab })
  } catch (error) {
    return fail(`Cannot open a tab: ${describe(error)}`, error)
  }
}

export const close = async (
  state: ToolState,
  input: {
    readonly tabId?: number | undefined
    readonly tabIds?: readonly number[] | undefined
    readonly all?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const response = await state.channel.request<{ closed?: number[] }>("tabs.close", {
      ...sessionField(state),
      ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
      ...(input.tabIds && input.tabIds.length > 0 ? { tabIds: input.tabIds } : {}),
      ...(input.all === true ? { all: true } : {}),
    })
    const closed = response.closed ?? []
    if (closed.length === 0) {
      return ok("No tabs closed.", { closed: [] })
    }
    const ids = closed.map((id) => `[${id}]`).join(", ")
    return ok(`Closed ${closed.length} tab(s): ${ids}`, { closed })
  } catch (error) {
    return fail(`Cannot close tab(s): ${describe(error)}`, error)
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
        if (!entry.ok) {
          return entry
        }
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
    readonly selector?: string | undefined
    readonly maxChars?: number | undefined
    readonly waitFor?: WaitForInput | undefined
    readonly reveal?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const limit = options.maxChars ?? 6000
    const params = {
      tabId,
      ...sessionField(state),
      ...(options.tabIds && options.tabIds.length > 0 ? { tabIds: options.tabIds } : {}),
      ...(options.selector === undefined ? {} : { selector: options.selector }),
      ...(options.maxChars === undefined ? {} : { maxChars: options.maxChars }),
      ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
    }
    if (options.tabIds && options.tabIds.length > 0) {
      const raw = await state.channel.request<{ results?: MultiTabEntry<TextPayload>[] }>(
        "page.text",
        params,
        requestTimeoutFor(options.waitFor),
      )
      const results = (raw.results ?? []).map((entry) => {
        if (!entry.ok) {
          return entry
        }
        const redacted = options.reveal === true ? entry : redactTextPayload(entry)
        return { ...entry, ...redacted }
      })
      const blocks = results.map((entry) =>
        entry.ok
          ? `=== Tab [${entry.tabId}] ===\n${formatText(entry, limit)}`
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
    return ok(formatText(result, limit), {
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
    if (!result.data) {
      return ok("Screenshot returned no data.", { tabId: result.tabId })
    }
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
