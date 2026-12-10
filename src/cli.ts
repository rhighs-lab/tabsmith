#!/usr/bin/env bun
import { readFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { bestEffort } from "./best-effort.ts"
import { isStaleExtension } from "./bridge.ts"
import { asPromiseChannel, createBrowserChannel, type PromiseBrowserChannel } from "./channel.ts"
import {
  cursorFlag,
  numberFlag,
  numberListFlag,
  observeFlag,
  type ParsedArgs,
  parseArgs,
  stringFlag,
  usage,
  waitForFlags,
} from "./cli-args.ts"
import { runServiceCommand } from "./cli-service.ts"
import {
  bridgePort,
  diskExtensionVersion,
  EXTENSION_ORIGIN,
  extensionPath,
  stateFile,
  storageFile,
  VERSION,
} from "./config.ts"
import { startHttp, startStdio } from "./server.ts"
import { createFileStorage } from "./storage.ts"
import type { ToolResult } from "./tools.ts"
import * as browser from "./tools.ts"

const TOKEN_KEY = "extension-token"
const log = (message: string) => console.error(`[tabsmith] ${message}`)
const run = Effect.runPromise

const channelOptions = () => {
  const storage = createFileStorage(storageFile())
  return {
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
  }
}

const openChannel = async (): Promise<PromiseBrowserChannel> =>
  asPromiseChannel(await run(createBrowserChannel(channelOptions())))

const textOf = (result: ToolResult): string =>
  result.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")

const errorOf = (result: ToolResult): string | undefined =>
  typeof result.metadata.error === "string" ? result.metadata.error : undefined

const printResult = (result: ToolResult, json: boolean): number => {
  const error = errorOf(result)
  if (json) console.log(JSON.stringify({ ...result.metadata, content: result.content }, null, 2))
  else console.log(textOf(result))
  if (error !== undefined) console.error(`error: ${error}`)
  return error === undefined ? 0 : 1
}

const printStatus = async (json: boolean) => {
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
    if (loadedVersion) console.log(`extension loaded version: ${loadedVersion}`)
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
    if (value.error) console.log(`error: ${value.error}`)
    for (const event of value.events.slice(-6)) console.log(`event: ${event}`)
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

const pair = async () => {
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

const withTool = async (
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
  if (images.length === 0) return []
  const out = stringFlag(flags, "out")
  if (out === "-" && images.length === 1 && images[0]) {
    process.stdout.write(Buffer.from(images[0].data, "base64"))
    return ["-"]
  }
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-").replace("T", "-")
  const written: string[] = []
  for (let i = 0; i < images.length; i += 1) {
    const image = images[i]
    if (!image) continue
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

const withObservedTool = async (
  json: boolean,
  flags: ParsedArgs["flags"],
  tabId: number | undefined,
  action: (state: browser.ToolState) => Promise<ToolResult>,
): Promise<number> => {
  const channel = await openChannel()
  try {
    const result = await action({ channel })
    if (json) return printResult(result, true)
    const error = errorOf(result)
    if (error !== undefined) return printResult(result, false)
    const written = await writeOptionalImages(result, flags, tabId)
    if (written.length === 1 && written[0] === "-") return 0
    const suffix = written.map((file) => `wrote ${file}`).join("\n")
    console.log(suffix ? `${textOf(result)}\n${suffix}` : textOf(result))
    return 0
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

const screenshot = async (
  flags: ParsedArgs["flags"],
  tabId: number | undefined,
  tabIds: number[] | undefined,
) =>
  withObservedTool(false, flags, tabId, (state) =>
    browser.screenshot(state, tabId, {
      tabIds,
      annotate: flags.annotate === true,
      waitFor: waitForFlags(flags),
    }),
  )

const copyCommand = async (
  flags: ParsedArgs["flags"],
  tabId: number | undefined,
  json: boolean,
): Promise<number> => {
  const ref = stringFlag(flags, "ref")
  const selector = stringFlag(flags, "selector")
  if (ref === undefined && selector === undefined) {
    return fail("copy needs --ref or --selector")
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

const reloadExtension = async (json: boolean): Promise<number> => {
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
    if (json) console.log(JSON.stringify({ ok: false, error: message }, null, 2))
    else console.error(`Cannot reload the extension: ${message}`)
    return 1
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

const parseJsonSteps = async (flags: ParsedArgs["flags"]): Promise<browser.BatchStepInput[]> => {
  const file = stringFlag(flags, "file")
  const raw =
    file !== undefined
      ? file === "-"
        ? await new Response(Bun.stdin.stream()).text()
        : await readFile(path.resolve(file), "utf8")
      : stringFlag(flags, "steps")
  if (raw === undefined) throw new Error("batch needs --steps <json> or --file <path|->")
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error("batch steps must be a JSON array")
  return parsed as browser.BatchStepInput[]
}

const parseFillFields = (
  flags: ParsedArgs["flags"],
  positionals: readonly string[],
): browser.FillFieldInput[] => {
  const raw = stringFlag(flags, "fields")
  if (raw !== undefined) {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) throw new Error("fill --fields must be a JSON array")
    return parsed as browser.FillFieldInput[]
  }
  if (positionals.length === 0) {
    throw new Error("fill needs --fields <json> or target=value pairs")
  }
  return positionals.map((entry) => {
    const idx = entry.indexOf("=")
    if (idx <= 0) throw new Error(`fill argument must be target=value: ${entry}`)
    return { target: entry.slice(0, idx), value: entry.slice(idx + 1) }
  })
}

const fail = (message: string): number => {
  console.error(message)
  console.error(usage)
  return 1
}

const main = async () => {
  const command = process.argv[2] ?? "mcp"
  const { flags, positionals } = parseArgs(process.argv.slice(3))
  const json = flags.json === true
  const reveal = flags.reveal === true
  const tabId = numberFlag(flags, "tab")
  const tabIds = numberListFlag(flags, "tabs")

  switch (command) {
    case "mcp":
      if (flags.stdio === true) await startStdio()
      else await startHttp()
      return
    case "http":
      await startHttp()
      return
    case "stdio":
      await startStdio()
      return
    case "pair":
      await pair()
      return
    case "status":
      await printStatus(json)
      return
    case "tabs":
      process.exitCode = await withTool(json, (state) => browser.tabs(state))
      return
    case "open": {
      if (positionals.length === 0) {
        process.exitCode = fail("open needs at least one URL")
        return
      }
      process.exitCode = await withTool(json, (state) =>
        positionals.length > 1
          ? browser.open(state, undefined, { urls: positionals })
          : browser.open(state, positionals[0]),
      )
      return
    }
    case "group":
      process.exitCode = await withTool(json, (state) => browser.group(state, tabId))
      return
    case "snapshot":
      process.exitCode = await withTool(json, (state) =>
        browser.snapshot(state, tabId, {
          tabIds,
          scope: stringFlag(flags, "scope"),
          filter: stringFlag(flags, "filter"),
          limit: numberFlag(flags, "limit"),
          waitFor: waitForFlags(flags),
          reveal,
        }),
      )
      return
    case "text":
      process.exitCode = await withTool(json, (state) =>
        browser.text(state, tabId, { tabIds, waitFor: waitForFlags(flags), reveal }),
      )
      return
    case "copy":
      process.exitCode = await copyCommand(flags, tabId, json)
      return
    case "navigate": {
      const url = positionals[0]
      if (url === undefined) {
        process.exitCode = fail("navigate needs a URL")
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.navigate(state, tabId, url, {
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "pointer": {
      const ref = stringFlag(flags, "ref")
      const selector = stringFlag(flags, "selector")
      const x = numberFlag(flags, "x")
      const y = numberFlag(flags, "y")
      if (ref === undefined && selector === undefined && (x === undefined || y === undefined)) {
        process.exitCode = fail("pointer needs --ref, --selector, or both --x and --y")
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.pointer(state, {
          tabId,
          ref,
          selector,
          x,
          y,
          click: flags.click === true,
          clickCount: numberFlag(flags, "click-count"),
          clipboard: flags.clipboard === true,
          text: stringFlag(flags, "text"),
          replace: flags.replace === true,
          cursor: cursorFlag(flags),
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "key": {
      const chord = positionals[0]
      if (chord === undefined) {
        process.exitCode = fail("key needs a key name or chord (e.g. Enter, ArrowDown, Meta+A)")
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.key(state, {
          tabId,
          key: chord,
          repeat: numberFlag(flags, "repeat"),
          ref: stringFlag(flags, "ref"),
          selector: stringFlag(flags, "selector"),
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "upload": {
      if (positionals.length === 0) {
        process.exitCode = fail("upload needs at least one file path")
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.upload(state, {
          tabId,
          ref: stringFlag(flags, "ref"),
          selector: stringFlag(flags, "selector"),
          files: positionals,
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "batch": {
      let steps: browser.BatchStepInput[]
      try {
        steps = await parseJsonSteps(flags)
      } catch (error) {
        process.exitCode = fail(error instanceof Error ? error.message : String(error))
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.batch(state, {
          tabId,
          steps,
          observe: observeFlag(flags),
          cursor: cursorFlag(flags),
          timeoutMs: numberFlag(flags, "timeout"),
          reveal,
        }),
      )
      return
    }
    case "fill": {
      let fields: browser.FillFieldInput[]
      try {
        fields = parseFillFields(flags, positionals)
      } catch (error) {
        process.exitCode = fail(error instanceof Error ? error.message : String(error))
        return
      }
      const rawSubmit = flags.submit
      const submit =
        rawSubmit === true ? true : typeof rawSubmit === "string" ? rawSubmit : undefined
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.fill(state, {
          tabId,
          fields,
          submit,
          observe: observeFlag(flags),
          cursor: cursorFlag(flags),
          timeoutMs: numberFlag(flags, "timeout"),
          reveal,
        }),
      )
      return
    }
    case "screenshot":
      process.exitCode = await screenshot(flags, tabId, tabIds)
      return
    case "service":
      process.exitCode = await runServiceCommand(positionals[0] ?? "status", json)
      return
    case "extension": {
      const action = positionals[0]
      if (action === "reload") {
        process.exitCode = await reloadExtension(json)
        return
      }
      if (action === "path") {
        console.log(path.resolve(extensionPath()))
        return
      }
      process.exitCode = fail(`Unknown extension action: ${action ?? "(missing)"}`)
      return
    }
    case "extension-path":
      console.log(path.resolve(extensionPath()))
      return
    case "version":
    case "--version":
      console.log(VERSION)
      return
    case "--help":
    case "-h":
    case "help":
      console.log(usage)
      return
    default:
      process.exitCode = fail(`Unknown command: ${command}`)
  }
}

await main()
