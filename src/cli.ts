#!/usr/bin/env bun
import { existsSync } from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import { bestEffort } from "./best-effort.ts"
import { asPromiseChannel, createBrowserChannel, type PromiseBrowserChannel } from "./channel.ts"
import {
  bridgePort,
  EXTENSION_ORIGIN,
  extensionPath,
  stateFile,
  storageFile,
  VERSION,
} from "./config.ts"
import { startHttp, startStdio } from "./server.ts"
import { readStatus, removePlist, restart, servicePlan, unload, writePlist } from "./service.ts"
import { createFileStorage } from "./storage.ts"
import type { ToolResult } from "./tools.ts"
import * as browser from "./tools.ts"

const TOKEN_KEY = "extension-token"

const log = (message: string) => console.error(`[tabsmith] ${message}`)
const run = Effect.runPromise

const BOOLEAN_FLAGS = new Set(["json", "click", "help", "stdio", "no-cursor"])

type ParsedArgs = {
  readonly flags: Readonly<Record<string, string | true>>
  readonly positionals: readonly string[]
}

const parseArgs = (argv: readonly string[]): ParsedArgs => {
  const flags: Record<string, string | true> = {}
  const positionals: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ""
    if (!arg.startsWith("--")) {
      positionals.push(arg)
      continue
    }
    const [name = "", inline] = arg.slice(2).split("=", 2)
    if (inline !== undefined) {
      flags[name] = inline
      continue
    }
    const next = argv[index + 1]
    if (!BOOLEAN_FLAGS.has(name) && next !== undefined && !next.startsWith("--")) {
      flags[name] = next
      index += 1
      continue
    }
    flags[name] = true
  }
  return { flags, positionals }
}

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

const usage = `tabsmith ${VERSION}

Usage:
  tabsmith mcp             Serve MCP over HTTP on 127.0.0.1 (default)
  tabsmith mcp --stdio     Serve MCP on stdio instead
  tabsmith http            Alias for "tabsmith mcp"
  tabsmith stdio           Alias for "tabsmith mcp --stdio"
  tabsmith pair            Print a pairing code and wait for Chrome
  tabsmith status          Show bridge and extension state
  tabsmith tabs            List open tabs
  tabsmith open <url>      Open a URL in a new tab
  tabsmith group [--tab n] Move a tab into the Tabsmith group
  tabsmith snapshot [--tab n]
                           List interactive elements with refs
  tabsmith pointer (--ref e1 | --selector css | --x n --y n)
                   [--click] [--text s] [--no-cursor] [--tab n]
                           Move, click, or type on the page
  tabsmith text [--tab n]  Read the visible page text
  tabsmith navigate <url> [--tab n]
                           Load a URL in an existing tab
  tabsmith screenshot [--tab n] [--out file]
                           Capture the tab as a PNG (default: ./tabsmith-<tab>-<time>.png)
  tabsmith service [install|start|stop|restart|uninstall] [--json]
                           Keep the HTTP server running under launchd (macOS)
  tabsmith extension reload
                           Reload the Chrome extension service worker
  tabsmith extension-path  Print the unpacked Chrome extension path
  tabsmith --help          Show this help

Flags:
  --json                   Print tool results as JSON on stdout
  --out -                  Write the screenshot PNG to stdout
  --observe <mode>         Return snapshot, text, or screenshot after pointer/navigate
  --wait-selector <css>    Wait until a CSS selector appears
  --wait-text <text>       Wait until visible text appears
  --wait-url <pattern>     Wait until the tab URL matches
  --wait-timeout <ms>      Timeout for --wait-* flags (default 8000)

Environment:
  TABSMITH_PORT            Bridge port (default 47389)
  TABSMITH_MCP_PORT        MCP HTTP port (default 47390)
  TABSMITH_MCP_PATH        MCP HTTP path (default /mcp)
  TABSMITH_CURSOR          Set to 0 or false to disable cursor animation by default
  TABSMITH_DATA_DIR        State directory (default ~/.local/share/tabsmith)
  TABSMITH_STATE_FILE      Owner record path override
  TABSMITH_STORAGE_FILE    Token store path override
`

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
    if (json) {
      console.log(JSON.stringify(value, null, 2))
      return
    }
    console.log(`mode: ${value.mode}`)
    console.log(`port: ${value.port}`)
    console.log(`extension: ${value.connected ? "connected" : "not connected"}`)
    console.log(`paired: ${value.paired ? "yes" : "no"}`)
    if (value.extension?.version) console.log(`extension version: ${value.extension.version}`)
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

const numberFlag = (flags: ParsedArgs["flags"], name: string): number | undefined => {
  const raw = flags[name]
  if (raw === undefined || raw === true) return undefined
  const value = Number(raw)
  if (!Number.isInteger(value)) throw new Error(`--${name} must be an integer`)
  return value
}

const stringFlag = (flags: ParsedArgs["flags"], name: string): string | undefined => {
  const raw = flags[name]
  return raw === undefined || raw === true ? undefined : raw
}

const waitForFlags = (flags: ParsedArgs["flags"]): browser.WaitForInput | undefined => {
  const selector = stringFlag(flags, "wait-selector")
  const text = stringFlag(flags, "wait-text")
  const url = stringFlag(flags, "wait-url")
  const timeoutMs = numberFlag(flags, "wait-timeout")
  if (selector === undefined && text === undefined && url === undefined) return undefined
  return { selector, text, url, timeoutMs }
}

const cursorFlag = (flags: ParsedArgs["flags"]): boolean | undefined => {
  if (flags["no-cursor"] === true) return false
  const raw = flags.cursor
  if (raw === undefined) return undefined
  if (raw === true) return true
  const normalized = raw.trim().toLowerCase()
  if (normalized === "false" || normalized === "0" || normalized === "off") return false
  if (normalized === "true" || normalized === "1" || normalized === "on") return true
  throw new Error("--cursor must be true or false")
}

const observeFlag = (flags: ParsedArgs["flags"]): browser.ObserveMode | undefined => {
  const raw = stringFlag(flags, "observe")
  if (raw === undefined) return undefined
  if (raw === "none" || raw === "snapshot" || raw === "text" || raw === "screenshot") return raw
  throw new Error("--observe must be none, snapshot, text, or screenshot")
}

const writeOptionalImage = async (
  result: ToolResult,
  flags: ParsedArgs["flags"],
  tabId: number | undefined,
): Promise<string | undefined> => {
  const image = result.content.find((part) => part.type === "image")
  if (image === undefined) return undefined
  const out = stringFlag(flags, "out")
  if (out === "-") {
    process.stdout.write(Buffer.from(image.data, "base64"))
    return "-"
  }
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-").replace("T", "-")
  const target = path.resolve(out ?? `tabsmith-${tabId ?? "active"}-${stamp}.png`)
  await Bun.write(target, Buffer.from(image.data, "base64"))
  return target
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
    const written = await writeOptionalImage(result, flags, tabId)
    if (written === "-") return 0
    console.log(written ? `${textOf(result)}\nwrote ${written}` : textOf(result))
    return 0
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

const screenshot = async (flags: ParsedArgs["flags"], tabId: number | undefined) => {
  const channel = await openChannel()
  try {
    const result = await browser.screenshot({ channel }, tabId, { waitFor: waitForFlags(flags) })
    const error = errorOf(result)
    if (error !== undefined) {
      console.log(textOf(result))
      console.error(`error: ${error}`)
      return 1
    }
    const image = result.content.find((part) => part.type === "image")
    if (image === undefined) {
      console.log(textOf(result))
      return 0
    }
    const out = stringFlag(flags, "out")
    if (out === "-") {
      process.stdout.write(Buffer.from(image.data, "base64"))
      return 0
    }
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-").replace("T", "-")
    const target = path.resolve(out ?? `tabsmith-${tabId ?? "active"}-${stamp}.png`)
    await Bun.write(target, Buffer.from(image.data, "base64"))
    console.log(`${textOf(result)}\nwrote ${target}`)
    return 0
  } finally {
    await bestEffort("releasing the browser bridge", () => channel.stop())
  }
}

const fail = (message: string): number => {
  console.error(message)
  console.error(usage)
  return 1
}

const service = async (action: string, json: boolean): Promise<number> => {
  if (process.platform !== "darwin") {
    console.error("tabsmith service runs under macOS launchd")
    return 1
  }
  const plan = servicePlan()

  const present = (status: {
    readonly loaded: boolean
    readonly state: string
    readonly pid: number | undefined
  }) => {
    if (json) {
      console.log(
        JSON.stringify(
          { label: plan.label, plist: plan.plistPath, program: plan.program, ...status },
          null,
          2,
        ),
      )
      return
    }
    console.log(`label: ${plan.label}`)
    console.log(`plist: ${plan.plistPath}`)
    console.log(`program: ${plan.program.join(" ")}`)
    console.log(`state: ${status.state}${status.pid === undefined ? "" : ` (pid ${status.pid})`}`)
    console.log(`stdout log: ${plan.stdoutPath}`)
    console.log(`stderr log: ${plan.stderrPath}`)
  }

  const start = async (): Promise<number> => {
    if (!existsSync(plan.plistPath)) {
      console.error("no launchd service installed; run tabsmith service install first")
      return 1
    }
    const result = await restart(plan)
    if (result.ok) return 0
    console.error(`failed to load the launchd service: ${result.stderr || result.stdout}`)
    return 1
  }

  switch (action) {
    case "install":
      unload(plan)
      writePlist(plan)
      console.log(`wrote ${plan.plistPath}`)
      process.exitCode = await start()
      break
    case "start":
    case "restart":
      process.exitCode = await start()
      break
    case "stop":
      unload(plan)
      console.log("stopped. Remove the plist with: tabsmith service uninstall")
      return 0
    case "uninstall":
      unload(plan)
      removePlist(plan)
      console.log(`removed ${plan.plistPath}`)
      return 0
    case "status":
      break
    default:
      console.error(`Unknown service action: ${action}`)
      console.error(usage)
      return 1
  }

  present(readStatus(plan))
  return process.exitCode === 1 ? 1 : 0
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

const main = async () => {
  const command = process.argv[2] ?? "mcp"
  const { flags, positionals } = parseArgs(process.argv.slice(3))
  const json = flags.json === true
  const tabId = numberFlag(flags, "tab")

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
      const url = positionals[0]
      if (url === undefined) {
        process.exitCode = fail("open needs a URL")
        return
      }
      process.exitCode = await withTool(json, (state) => browser.open(state, url))
      return
    }
    case "group":
      process.exitCode = await withTool(json, (state) => browser.group(state, tabId))
      return
    case "snapshot":
      process.exitCode = await withTool(json, (state) =>
        browser.snapshot(state, tabId, { waitFor: waitForFlags(flags) }),
      )
      return
    case "text":
      process.exitCode = await withTool(json, (state) =>
        browser.text(state, tabId, { waitFor: waitForFlags(flags) }),
      )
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
          text: stringFlag(flags, "text"),
          cursor: cursorFlag(flags),
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
        }),
      )
      return
    }
    case "screenshot":
      process.exitCode = await screenshot(flags, tabId)
      return
    case "service":
      process.exitCode = await service(positionals[0] ?? "status", json)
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
