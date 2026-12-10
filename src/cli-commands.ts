import { readFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { bestEffort } from "./best-effort.ts"
import { isStaleExtension } from "./bridge.ts"
import { asPromiseChannel, createBrowserChannel, type PromiseBrowserChannel } from "./channel.ts"
import { type ParsedArgs, stringFlag, usage } from "./cli-args.ts"
import {
  bridgePort,
  diskExtensionVersion,
  EXTENSION_ORIGIN,
  stateFile,
  storageFile,
} from "./config.ts"
import { createFileStorage } from "./storage.ts"
import type { ToolResult } from "./tools.ts"
import * as browser from "./tools.ts"

const TOKEN_KEY = "extension-token"
const log = (message: string) => console.error(`[tabsmith] ${message}`)
const run = Effect.runPromise

export const openChannel = async (): Promise<PromiseBrowserChannel> => {
  const storage = createFileStorage(storageFile())
  return asPromiseChannel(
    await run(
      createBrowserChannel({
        port: bridgePort(),
        extensionOrigin: EXTENSION_ORIGIN,
        stateFile: stateFile(),
        location: process.cwd(),
        log,
        readExtensionToken: async () => {
          const stored = await storage.get(TOKEN_KEY)
          return typeof stored === "string" && stored.length > 0 ? stored : undefined
        },
        onToken: async (value: string) => {
          await storage.set(TOKEN_KEY, value)
        },
      }),
    ),
  )
}

export const textOf = (result: ToolResult): string =>
  result.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")

export const errorOf = (result: ToolResult): string | undefined =>
  typeof result.metadata.error === "string" ? result.metadata.error : undefined

export const printResult = (result: ToolResult, json: boolean): number => {
  const error = errorOf(result)
  if (json) {
    console.log(JSON.stringify({ ...result.metadata, content: result.content }, null, 2))
  } else {
    console.log(textOf(result))
  }
  if (error !== undefined) {
    console.error(`error: ${error}`)
  }
  return error === undefined ? 0 : 1
}

export const failCommand = (message: string): number => {
  console.error(message)
  console.error(usage)
  return 1
}

export const withTool = async (
  json: boolean,
  action: (state: browser.ToolState) => Promise<ToolResult>,
): Promise<number> => {
  const channel = await openChannel()
  try {
    return printResult(await action({ channel }), json)
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

const writeOptionalImages = async (
  result: ToolResult,
  flags: ParsedArgs["flags"],
  tabId: number | undefined,
): Promise<string[]> => {
  const images = result.content.filter((part) => part.type === "image")
  if (images.length === 0) {
    return []
  }
  const out = stringFlag(flags, "out")
  if (out === "-" && images.length === 1 && images[0]) {
    process.stdout.write(Buffer.from(images[0].data, "base64"))
    return ["-"]
  }
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-").replace("T", "-")
  const written: string[] = []
  for (let i = 0; i < images.length; i += 1) {
    const image = images[i]
    if (!image) {
      continue
    }
    const fallback =
      images.length === 1
        ? `tabsmith-${tabId ?? "active"}-${stamp}.png`
        : `tabsmith-${i + 1}-${stamp}.png`
    const target =
      out !== undefined && images.length > 1
        ? path.resolve(out.replace(/(\.png)?$/, `-${i + 1}.png`))
        : path.resolve(out ?? fallback)
    await Bun.write(target, Buffer.from(image.data, "base64"))
    written.push(target)
  }
  return written
}

export const withObservedTool = async (
  json: boolean,
  flags: ParsedArgs["flags"],
  tabId: number | undefined,
  action: (state: browser.ToolState) => Promise<ToolResult>,
): Promise<number> => {
  const channel = await openChannel()
  try {
    const result = await action({ channel })
    if (json) {
      return printResult(result, true)
    }
    const error = errorOf(result)
    if (error !== undefined) {
      return printResult(result, false)
    }
    const written = await writeOptionalImages(result, flags, tabId)
    if (written.length === 1 && written[0] === "-") {
      return 0
    }
    const suffix = written.map((file) => `wrote ${file}`).join("\n")
    console.log(suffix ? `${textOf(result)}\n${suffix}` : textOf(result))
    return 0
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

export const printStatus = async (json: boolean) => {
  const channel = await openChannel()
  try {
    const value = await channel.status()
    const diskVersion = diskExtensionVersion()
    const loadedVersion = value.extension?.versionName ?? value.extension?.version
    const stale = value.connected && isStaleExtension(value.extension, diskVersion)
    if (json) {
      console.log(
        JSON.stringify(
          {
            ...value,
            diskVersion,
            stale,
            ...(loadedVersion === undefined ? {} : { loadedVersion }),
          },
          null,
          2,
        ),
      )
      return
    }
    console.log(`mode: ${value.mode}`)
    console.log(`port: ${value.port}`)
    console.log(`extension: ${value.connected ? "connected" : "not connected"}`)
    console.log(`paired: ${value.paired ? "yes" : "no"}`)
    if (loadedVersion) {
      console.log(`extension loaded version: ${loadedVersion}`)
    }
    console.log(`extension disk version: ${diskVersion}`)
    if (stale) {
      console.log(
        `stale: loaded ${loadedVersion ?? "unknown"} != disk ${diskVersion} — run tabsmith extension reload or reload at chrome://extensions`,
      )
    }
    if (value.mode === "unavailable") {
      console.log("hint: start the service with tabsmith service start (or tabsmith mcp)")
    } else if (!value.paired) {
      console.log("hint: run tabsmith pair or click Connect in Tabsmith Browser Bridge")
    } else if (!value.connected) {
      console.log("hint: check Chrome is open and click Reconnect in Tabsmith Browser Bridge")
    }
    if (value.error) {
      console.log(`error: ${value.error}`)
    }
    for (const event of value.events.slice(-6)) {
      console.log(`event: ${event}`)
    }
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

export const runPair = async () => {
  const channel = await openChannel()
  try {
    const { code, expiresAt } = await channel.pair()
    const seconds = Math.max(0, Math.round((expiresAt - Date.now()) / 1000))
    console.log(`Pairing code: ${code}`)
    console.log(
      `Valid for ${seconds}s. Open the Tabsmith Browser Bridge extension, paste it, and click Pair.`,
    )
    for (let i = 0; i < seconds; i += 1) {
      const value = await channel.status()
      if (value.connected && value.paired) {
        console.log("Paired. The extension is connected.")
        return
      }
      await Bun.sleep(1000)
    }
    console.log("Pairing code expired before the extension connected.")
    process.exitCode = 1
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

export const runCopy = async (
  flags: ParsedArgs["flags"],
  tabId: number | undefined,
  json: boolean,
): Promise<number> => {
  const ref = stringFlag(flags, "ref")
  const selector = stringFlag(flags, "selector")
  if (ref === undefined && selector === undefined) {
    return failCommand("copy needs --ref or --selector")
  }
  const out = stringFlag(flags, "out")
  if (out !== undefined && out !== "-") {
    return withTool(json, (state) => browser.copy(state, { tabId, ref, selector, out }))
  }
  const channel = await openChannel()
  try {
    const fetched = await browser.copyRaw({ channel }, { tabId, ref, selector })
    process.stdout.write(fetched.value)
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`Cannot copy value: ${message}`)
    return 1
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

export const reloadExtension = async (json: boolean): Promise<number> => {
  const channel = await openChannel()
  try {
    await channel.request("extension.reload")
    let reconnected = false
    const deadline = Date.now() + 5_000
    await Bun.sleep(250)
    while (Date.now() < deadline) {
      const current = await channel.status()
      if (current.connected) {
        reconnected = true
        break
      }
      await Bun.sleep(150)
    }
    if (json) {
      console.log(JSON.stringify({ ok: true, reconnected }, null, 2))
    } else {
      console.log(
        reconnected
          ? "Reloaded Tabsmith Browser Bridge and reconnected."
          : "Triggered Tabsmith Browser Bridge reload (reconnecting in background).",
      )
    }
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (json) {
      console.log(JSON.stringify({ ok: false, error: message }, null, 2))
    } else {
      console.error(`Cannot reload the extension: ${message}`)
    }
    return 1
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

export const parseJsonSteps = async (
  flags: ParsedArgs["flags"],
): Promise<browser.BatchStepInput[]> => {
  const file = stringFlag(flags, "file")
  const raw =
    file !== undefined
      ? file === "-"
        ? await new Response(Bun.stdin.stream()).text()
        : await readFile(path.resolve(file), "utf8")
      : stringFlag(flags, "steps")
  if (raw === undefined) {
    throw new Error("batch needs --steps <json> or --file <path|->")
  }
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) {
    throw new Error("batch steps must be a JSON array")
  }
  return parsed as browser.BatchStepInput[]
}

export const parseFillFields = (
  flags: ParsedArgs["flags"],
  positionals: readonly string[],
): browser.FillFieldInput[] => {
  const raw = stringFlag(flags, "fields")
  if (raw !== undefined) {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      throw new Error("fill --fields must be a JSON array")
    }
    return parsed as browser.FillFieldInput[]
  }
  if (positionals.length === 0) {
    throw new Error("fill needs --fields <json> or target=value pairs")
  }
  return positionals.map((entry) => {
    const idx = entry.indexOf("=")
    if (idx <= 0) {
      throw new Error(`fill argument must be target=value: ${entry}`)
    }
    return { target: entry.slice(0, idx), value: entry.slice(idx + 1) }
  })
}
