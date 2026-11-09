#!/usr/bin/env bun
import path from "node:path"
import { Effect } from "effect"
import { createBrowserChannel } from "./channel.ts"
import { bridgePort, EXTENSION_ORIGIN, extensionPath, stateFile, storageFile } from "./config.ts"
import { startHttp, startStdio } from "./server.ts"
import { createFileStorage } from "./storage.ts"

const TOKEN_KEY = "extension-token"
const VERSION = "0.1.0"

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

const usage = `tabsmith ${VERSION}

Usage:
  tabsmith mcp             Serve MCP over HTTP on 127.0.0.1 (default)
  tabsmith mcp --stdio     Serve MCP on stdio instead
  tabsmith http            Alias for "tabsmith mcp"
  tabsmith stdio           Alias for "tabsmith mcp --stdio"
  tabsmith pair            Print a pairing code and wait for Chrome
  tabsmith status          Show bridge and extension state
  tabsmith extension-path  Print the unpacked Chrome extension path
  tabsmith --help          Show this help

Environment:
  TABSMITH_PORT            Bridge port (default 47389)
  TABSMITH_DATA_DIR        State directory (default ~/.local/share/tabsmith)
  TABSMITH_STATE_FILE      Owner record path override
  TABSMITH_STORAGE_FILE    Token store path override
`

const printStatus = async () => {
  const channel = await run(createBrowserChannel(channelOptions()))
  try {
    const value = await run(channel.status())
    console.log(`mode: ${value.mode}`)
    console.log(`port: ${value.port}`)
    console.log(`extension: ${value.connected ? "connected" : "not connected"}`)
    console.log(`paired: ${value.paired ? "yes" : "no"}`)
    if (value.extension?.version) console.log(`extension version: ${value.extension.version}`)
    if (value.error) console.log(`error: ${value.error}`)
    for (const event of value.events.slice(-6)) console.log(`event: ${event}`)
  } finally {
    await run(channel.stop())
  }
}

const pair = async () => {
  const channel = await run(createBrowserChannel(channelOptions()))
  try {
    const { code, expiresAt } = await run(channel.pair())
    const seconds = Math.max(0, Math.round((expiresAt - Date.now()) / 1000))
    console.log(`Pairing code: ${code}`)
    console.log(
      `Valid for ${seconds}s. Open the Tabsmith Browser Bridge extension, paste it, and click Pair.`,
    )
    for (let i = 0; i < seconds; i += 1) {
      const value = await run(channel.status())
      if (value.connected && value.paired) {
        console.log("Paired. The extension is connected.")
        return
      }
      await Bun.sleep(1000)
    }
    console.log("Pairing code expired before the extension connected.")
    process.exitCode = 1
  } finally {
    await run(channel.stop())
  }
}

const main = async () => {
  const command = process.argv[2] ?? "mcp"
  switch (command) {
    case "mcp":
      if (process.argv.includes("--stdio")) await startStdio()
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
      await printStatus()
      return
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
      console.error(`Unknown command: ${command}`)
      console.error(usage)
      process.exitCode = 1
  }
}

await main()
