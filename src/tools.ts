import { chmod, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { bestEffort } from "./best-effort.ts"
import { isStaleExtension } from "./bridge.ts"
import type { PromiseBrowserChannel } from "./channel.ts"
import { defaultCursor } from "./config.ts"
import {
  buildObservedContent,
  formatSnapshot,
  formatText,
  type ObservationPayload,
  type SnapshotPayload,
  type ToolContentPart,
} from "./format.ts"
import { redactObservation, redactSecrets, redactSnapshot, redactTextPayload } from "./redact.ts"
import { validateUploadFiles } from "./upload.ts"

export type ObserveMode = "none" | "snapshot" | "text" | "screenshot"

export {
  type BatchStepInput,
  type BatchTargetInput,
  batch,
  type FillFieldInput,
  fill,
} from "./tools-batch.ts"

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
  readonly content: ToolContentPart[]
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
  options: {
    readonly waitFor?: WaitForInput | undefined
    readonly reveal?: boolean | undefined
    readonly scope?: string | undefined
    readonly filter?: string | undefined
    readonly limit?: number | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const raw = await state.channel.request<SnapshotPayload>(
      "page.snapshot",
      {
        tabId,
        ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
        ...(options.scope === undefined ? {} : { scope: options.scope }),
        ...(options.filter === undefined ? {} : { filter: options.filter }),
        ...(options.limit === undefined ? {} : { limit: options.limit }),
      },
      requestTimeoutFor(options.waitFor),
    )
    const result = options.reveal === true ? raw : redactSnapshot(raw)
    return ok(formatSnapshot(result), { ...result })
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
    clickCount?: number | undefined
    text?: string | undefined
    replace?: boolean | undefined
    cursor?: boolean | undefined
    waitFor?: WaitForInput | undefined
    observe?: ObserveMode | undefined
    reveal?: boolean | undefined
  },
): Promise<ToolResult> => {
  try {
    const payload = {
      ...input,
      cursor: input.cursor ?? defaultCursor(),
    }
    const raw = await state.channel.request<{
      tabId?: number
      x?: number
      y?: number
      clicked?: boolean
      clickCount?: number
      target?: string
      value?: string
      urlChanged?: boolean
      url?: string
      hitTarget?: boolean
      hitElement?: string
      observation?: ObservationPayload
    }>("page.pointer", payload, requestTimeoutFor(input.waitFor))
    const reveal = input.reveal === true
    const result = reveal
      ? raw
      : {
          ...raw,
          ...(raw.target === undefined ? {} : { target: redactSecrets(raw.target) }),
          ...(raw.value === undefined ? {} : { value: redactSecrets(raw.value) }),
          ...(raw.hitElement === undefined ? {} : { hitElement: redactSecrets(raw.hitElement) }),
          ...(raw.observation === undefined
            ? {}
            : { observation: redactObservation(raw.observation) }),
        }
    const action = result.clicked
      ? result.clickCount === 2
        ? "Double-clicked"
        : result.clickCount === 3
          ? "Triple-clicked"
          : "Clicked"
      : "Moved the pointer to"
    const target = result.target ? ` — ${result.target}` : ""
    const lines = [`${action} (${result.x}, ${result.y}) on tab [${result.tabId ?? "?"}]${target}`]
    if (result.value !== undefined) {
      lines.push(`value: ${JSON.stringify(result.value)}`)
    }
    if (result.clicked && result.urlChanged) {
      lines.push(`url changed: ${result.url ?? ""}`)
    }
    if (result.clicked && result.hitTarget === false) {
      lines.push(
        `warning: click landed on ${result.hitElement ?? "a different element"} instead of the resolved target`,
      )
    }
    return {
      content: buildObservedContent(lines.join("\n"), result.observation),
      metadata: { result },
    }
  } catch (error) {
    return fail(`Cannot move the pointer: ${describe(error)}`, error)
  }
}

export const key = async (
  state: ToolState,
  input: {
    readonly tabId?: number | undefined
    readonly key: string
    readonly repeat?: number | undefined
    readonly ref?: string | undefined
    readonly selector?: string | undefined
    readonly waitFor?: WaitForInput | undefined
    readonly observe?: ObserveMode | undefined
    readonly reveal?: boolean | undefined
  },
): Promise<ToolResult> => {
  try {
    const raw = await state.channel.request<{
      tabId?: number
      key?: string
      code?: string
      repeat?: number
      urlChanged?: boolean
      url?: string
      observation?: ObservationPayload
    }>("page.key", input, requestTimeoutFor(input.waitFor))
    const result =
      input.reveal === true || raw.observation === undefined
        ? raw
        : { ...raw, observation: redactObservation(raw.observation) }
    const repeatSuffix = (result.repeat ?? 1) > 1 ? ` x${result.repeat}` : ""
    const lines = [
      `Pressed ${result.key ?? input.key}${repeatSuffix} on tab [${result.tabId ?? "?"}]`,
    ]
    if (result.urlChanged) lines.push(`url changed: ${result.url ?? ""}`)
    return {
      content: buildObservedContent(lines.join("\n"), result.observation),
      metadata: { result },
    }
  } catch (error) {
    return fail(`Cannot press key: ${describe(error)}`, error)
  }
}

export const upload = async (
  state: ToolState,
  input: {
    readonly tabId?: number | undefined
    readonly ref?: string | undefined
    readonly selector?: string | undefined
    readonly files: readonly string[]
    readonly waitFor?: WaitForInput | undefined
    readonly observe?: ObserveMode | undefined
    readonly reveal?: boolean | undefined
  },
): Promise<ToolResult> => {
  try {
    const files = await validateUploadFiles(input.files)
    const raw = await state.channel.request<{
      tabId?: number
      files?: string[]
      count?: number
      observation?: ObservationPayload
    }>(
      "page.upload",
      {
        tabId: input.tabId,
        ref: input.ref,
        selector: input.selector,
        files,
        ...(input.waitFor === undefined ? {} : { waitFor: input.waitFor }),
        ...(input.observe === undefined ? {} : { observe: input.observe }),
      },
      requestTimeoutFor(input.waitFor),
    )
    const result =
      input.reveal === true || raw.observation === undefined
        ? raw
        : { ...raw, observation: redactObservation(raw.observation) }
    const names = (result.files ?? []).join(", ")
    const summary = `Uploaded ${result.count ?? files.length} file(s) (${names}) on tab [${result.tabId ?? "?"}]`
    return {
      content: buildObservedContent(summary, result.observation),
      metadata: { result },
    }
  } catch (error) {
    return fail(`Cannot upload file(s): ${describe(error)}`, error)
  }
}

export const text = async (
  state: ToolState,
  tabId: number | undefined,
  options: {
    readonly waitFor?: WaitForInput | undefined
    readonly reveal?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const raw = await state.channel.request<{ title?: string; url?: string; text?: string }>(
      "page.text",
      {
        tabId,
        ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
      },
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

export const navigate = async (
  state: ToolState,
  tabId: number | undefined,
  url: string | undefined,
  options: {
    readonly waitFor?: WaitForInput | undefined
    readonly observe?: ObserveMode | undefined
    readonly reveal?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const raw = await state.channel.request<{
      tabId?: number
      url?: string
      loaded?: boolean
      settled?: boolean
      observation?: ObservationPayload
    }>(
      "page.navigate",
      {
        tabId,
        url,
        ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
        ...(options.observe === undefined ? {} : { observe: options.observe }),
      },
      requestTimeoutFor(options.waitFor),
    )
    const result =
      options.reveal === true || raw.observation === undefined
        ? raw
        : { ...raw, observation: redactObservation(raw.observation) }
    const suffix = result.loaded === false ? " (still loading)" : ""
    const summary = `Navigated tab [${result.tabId ?? "?"}] to ${result.url ?? url ?? "?"}${suffix}`
    return {
      content: buildObservedContent(summary, result.observation),
      metadata: { result },
    }
  } catch (error) {
    return fail(`Cannot navigate: ${describe(error)}`, error)
  }
}

export const copyRaw = async (
  state: ToolState,
  input: {
    readonly tabId?: number | undefined
    readonly ref?: string | undefined
    readonly selector?: string | undefined
  },
): Promise<{ readonly tabId?: number; readonly value: string }> => {
  const result = await state.channel.request<{ tabId?: number; value?: string }>("page.copy", input)
  return {
    ...(result.tabId === undefined ? {} : { tabId: result.tabId }),
    value: result.value ?? "",
  }
}

export const copy = async (
  state: ToolState,
  input: {
    readonly tabId?: number | undefined
    readonly ref?: string | undefined
    readonly selector?: string | undefined
    readonly out: string
  },
): Promise<ToolResult> => {
  try {
    const trimmed = input.out.trim()
    if (!trimmed)
      return ok("Cannot copy value: destination file path is required.", {
        error: "destination file path is required",
      })
    const fetched = await copyRaw(state, {
      tabId: input.tabId,
      ref: input.ref,
      selector: input.selector,
    })
    const target = path.resolve(trimmed)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, fetched.value, { mode: 0o600 })
    await bestEffort("tightening copied secret file permissions", () => chmod(target, 0o600))
    const bytes = Buffer.byteLength(fetched.value, "utf8")
    const length = fetched.value.length
    return ok(
      `Copied ${bytes} byte(s) (${length} char(s)) from tab [${fetched.tabId ?? "?"}] to ${target} (mode 0600)`,
      { tabId: fetched.tabId, path: target, length, bytes },
    )
  } catch (error) {
    return fail(`Cannot copy value: ${describe(error)}`, error)
  }
}

export const screenshot = async (
  state: ToolState,
  tabId: number | undefined,
  options: {
    readonly waitFor?: WaitForInput | undefined
    readonly annotate?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const result = await state.channel.request<{
      tabId?: number
      data?: string
      annotated?: boolean
    }>(
      "page.screenshot",
      {
        tabId,
        ...(options.waitFor === undefined ? {} : { waitFor: options.waitFor }),
        ...(options.annotate === undefined ? {} : { annotate: options.annotate }),
      },
      requestTimeoutFor(options.waitFor),
    )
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
