import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import pkg from "../package.json" with { type: "json" }

export const APP_ID = "tabsmith"

export const VERSION = pkg.version

/** Loopback port for the extension bridge; TABSMITH_PORT overrides it (0 = ephemeral, tests). */
export const DEFAULT_PORT = 47389

/** Loopback port for the MCP HTTP endpoint; TABSMITH_MCP_PORT overrides it. */
export const DEFAULT_MCP_PORT = 47390

/** Stable across unpacked loads (pinned by the manifest "key"). */
export const EXTENSION_ID = "moobnapcoklddmjmhbgpmpibpmjfimdd"

export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`

export function bridgePort(): number {
  const raw = process.env.TABSMITH_PORT
  if (raw === undefined) return DEFAULT_PORT
  const port = Number(raw)
  return Number.isInteger(port) && port >= 0 && port < 65536 ? port : DEFAULT_PORT
}

export function mcpPort(): number {
  const raw = process.env.TABSMITH_MCP_PORT
  if (raw === undefined) return DEFAULT_MCP_PORT
  const port = Number(raw)
  return Number.isInteger(port) && port >= 0 && port < 65536 ? port : DEFAULT_MCP_PORT
}

/** Always loopback: the MCP endpoint is for local clients only. */
export function mcpHost(): string {
  return "127.0.0.1"
}

export function mcpPath(): string {
  const raw = process.env.TABSMITH_MCP_PATH
  if (raw === undefined || !raw.startsWith("/")) return "/mcp"
  return raw
}

export function dataDir(): string {
  const override = process.env.TABSMITH_DATA_DIR
  if (override) return override
  return path.join(os.homedir(), ".local", "share", APP_ID)
}

/** Bridge owner record shared by every local MCP client on this machine. */
export function stateFile(): string {
  const override = process.env.TABSMITH_STATE_FILE
  if (override) return override
  return path.join(dataDir(), "browser-bridge-owner.json")
}

/** Extension token, pairing state, and other small values. */
export function storageFile(): string {
  const override = process.env.TABSMITH_STORAGE_FILE
  if (override) return override
  return path.join(dataDir(), "state.json")
}

/** A compiled binary has no checkout beside it; install.sh puts the extension in the data dir. */
export function extensionPath(): string {
  const checkout = path.resolve(import.meta.dir, "..", "extension")
  return existsSync(checkout) ? checkout : path.join(dataDir(), "extension")
}
