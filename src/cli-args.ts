import { VERSION } from "./config.ts"
import type {
  ConsoleLevelInput,
  DialogActionInput,
  DialogPolicyInput,
  ObserveMode,
  ScrollDirectionInput,
  WaitForInput,
} from "./tools.ts"

const BOOLEAN_FLAGS = new Set([
  "json",
  "click",
  "clipboard",
  "replace",
  "help",
  "stdio",
  "no-cursor",
  "reveal",
  "annotate",
  "active",
  "keep-open",
  "all",
  "accept",
  "dismiss",
  "clear",
  "failed",
  "back",
  "forward",
  "reload",
  "into-view",
])

export type ParsedArgs = {
  readonly flags: Readonly<Record<string, string | true>>
  readonly positionals: readonly string[]
}

export const parseArgs = (argv: readonly string[]): ParsedArgs => {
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

export const numberFlag = (flags: ParsedArgs["flags"], name: string): number | undefined => {
  const raw = flags[name]
  if (raw === undefined || raw === true) {
    return undefined
  }
  const value = Number(raw)
  if (!Number.isInteger(value)) {
    throw new Error(`--${name} must be an integer`)
  }
  return value
}

export const stringFlag = (flags: ParsedArgs["flags"], name: string): string | undefined => {
  const raw = flags[name]
  return raw === undefined || raw === true ? undefined : raw
}

export const numberListFlag = (flags: ParsedArgs["flags"], name: string): number[] | undefined => {
  const raw = stringFlag(flags, name)
  if (raw === undefined) {
    return undefined
  }
  const values = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const n = Number(part)
      if (!Number.isInteger(n)) {
        throw new Error(`--${name} must be comma-separated integers`)
      }
      return n
    })
  return values.length > 0 ? values : undefined
}

export const waitForFlags = (flags: ParsedArgs["flags"]): WaitForInput | undefined => {
  const selector = stringFlag(flags, "wait-selector")
  const text = stringFlag(flags, "wait-text")
  const url = stringFlag(flags, "wait-url")
  const timeoutMs = numberFlag(flags, "wait-timeout")
  if (selector === undefined && text === undefined && url === undefined) {
    return undefined
  }
  return { selector, text, url, timeoutMs }
}

export const cursorFlag = (flags: ParsedArgs["flags"]): boolean | undefined => {
  if (flags["no-cursor"] === true) {
    return false
  }
  const raw = flags.cursor
  if (raw === undefined) {
    return undefined
  }
  if (raw === true) {
    return true
  }
  const normalized = raw.trim().toLowerCase()
  if (normalized === "false" || normalized === "0" || normalized === "off") {
    return false
  }
  if (normalized === "true" || normalized === "1" || normalized === "on") {
    return true
  }
  throw new Error("--cursor must be true or false")
}

export const observeFlag = (flags: ParsedArgs["flags"]): ObserveMode | undefined => {
  const raw = stringFlag(flags, "observe")
  if (raw === undefined) {
    return undefined
  }
  if (raw === "none" || raw === "snapshot" || raw === "text" || raw === "screenshot") {
    return raw
  }
  throw new Error("--observe must be none, snapshot, text, or screenshot")
}

export const dialogFlag = (flags: ParsedArgs["flags"]): DialogActionInput | undefined => {
  const raw = stringFlag(flags, "dialog")
  if (raw === undefined) {
    return undefined
  }
  if (raw === "accept" || raw === "dismiss") {
    return raw
  }
  throw new Error("--dialog must be accept or dismiss")
}

export const dialogPolicyFlag = (flags: ParsedArgs["flags"]): DialogPolicyInput | undefined => {
  const raw = stringFlag(flags, "policy")
  if (raw === undefined) {
    return undefined
  }
  if (raw === "accept" || raw === "dismiss" || raw === "none") {
    return raw
  }
  throw new Error("--policy must be accept, dismiss, or none")
}

export const consoleLevelFlag = (flags: ParsedArgs["flags"]): ConsoleLevelInput | undefined => {
  const raw = stringFlag(flags, "level")
  if (raw === undefined) {
    return undefined
  }
  if (
    raw === "all" ||
    raw === "error" ||
    raw === "warn" ||
    raw === "info" ||
    raw === "log" ||
    raw === "debug"
  ) {
    return raw
  }
  throw new Error("--level must be all, error, warn, info, log, or debug")
}

export const scrollDirectionFlag = (
  flags: ParsedArgs["flags"],
  positional?: string,
): ScrollDirectionInput | undefined => {
  const raw = stringFlag(flags, "direction") ?? positional
  if (raw === undefined) {
    return undefined
  }
  if (
    raw === "up" ||
    raw === "down" ||
    raw === "left" ||
    raw === "right" ||
    raw === "top" ||
    raw === "bottom"
  ) {
    return raw
  }
  throw new Error("--direction must be up, down, left, right, top, or bottom")
}

export const usage = `tabsmith ${VERSION}

Usage:
  tabsmith mcp             Serve MCP over HTTP on 127.0.0.1 (default)
  tabsmith mcp --stdio     Serve MCP on stdio instead
  tabsmith http            Alias for "tabsmith mcp"
  tabsmith stdio           Alias for "tabsmith mcp --stdio"
  tabsmith pair            Print a pairing code and wait for Chrome
  tabsmith status          Show bridge and extension state
  tabsmith tabs            List open tabs
  tabsmith open <url...> [--active] [--keep-open]
                           Open one or more URLs in background agent tabs
  tabsmith close [--tab n | --tabs n,m | --all]
                           Close one, several, or all agent tabs
  tabsmith group [--tab n] Move a tab into the Tabsmith group
  tabsmith snapshot [--tab n | --tabs n,m] [--scope css] [--filter text] [--limit n] [--reveal]
                           List interactive elements with refs, state, and positions
  tabsmith pointer (--ref e1 | --selector css | --x n --y n)
                   [--click] [--click-count 2|3] [--clipboard] [--text s] [--replace]
                   [--no-cursor] [--observe mode] [--tab n]
                           Move, click, or type on the page (handles native <select>)
  tabsmith scroll [up|down|left|right|top|bottom] [--amount n] [--ref e1 | --selector css] [--into-view] [--observe mode] [--tab n]
                           Scroll the viewport or a scrollable element, or scroll a target into view
  tabsmith key <key> [--repeat n] [--ref e1 | --selector css] [--observe mode] [--tab n]
                           Press a named key or chord (Enter, ArrowDown, Meta+A)
  tabsmith dialog [--accept | --dismiss] [--prompt text] [--policy accept|dismiss|none] [--tab n]
                           Inspect or handle an open JS alert/confirm/prompt dialog
  tabsmith console [--level error|warn|info|log|debug] [--filter text] [--limit n] [--clear] [--tab n | --tabs n,m]
                           Read buffered browser console logs and exceptions
  tabsmith network [--failed] [--status-min n] [--type Fetch,XHR] [--url text] [--limit n] [--clear] [--tab n | --tabs n,m]
                           Read buffered browser network requests
  tabsmith upload <file...> [--ref e1 | --selector css] [--observe mode] [--tab n]
                           Attach allow-listed local file(s) to a file input
  tabsmith batch (--steps json | --file path) [--observe mode] [--timeout ms] [--tab n]
                           Run an ordered list of steps in one round trip
  tabsmith fill (--fields json | target=value...) [--submit [target]] [--observe mode] [--tab n]
                           Fill multiple form fields and optionally submit
  tabsmith text [--tab n | --tabs n,m] [--selector css] [--max-chars n] [--reveal]
                           Read the visible page text (optionally scoped to a selector)
  tabsmith copy (--ref e1 | --selector css) [--out file|-] [--tab n]
                           Copy a raw element value/text to a 0600 file or stdout
  tabsmith navigate (<url> | --back | --forward | --reload) [--tab n] [--observe mode]
                           Load a URL or navigate tab history
  tabsmith screenshot [--tab n | --tabs n,m] [--annotate] [--out file]
                           Capture the tab(s) as PNG (default: ./tabsmith-<tab>-<time>.png)
  tabsmith service [install|start|stop|restart|uninstall] [--json]
                           Keep the HTTP server running under launchd (macOS)
  tabsmith extension reload
                           Reload the Chrome extension service worker
  tabsmith extension-path  Print the unpacked Chrome extension path
  tabsmith --help          Show this help

Flags:
  --json                   Print tool results as JSON on stdout
  --out -                  Write screenshot PNG or copied value to stdout
  --observe <mode>         Return snapshot, text, or screenshot after pointer/navigate
  --reveal                 Do not redact secret-looking strings in snapshot/text
  --wait-selector <css>    Wait until a CSS selector appears
  --wait-text <text>       Wait until visible text appears
  --wait-url <pattern>     Wait until the tab URL matches
  --wait-timeout <ms>      Timeout for --wait-* flags (default 8000)

Environment:
  TABSMITH_PORT            Bridge port (default 47389)
  TABSMITH_MCP_PORT        MCP HTTP port (default 47390)
  TABSMITH_MCP_PATH        MCP HTTP path (default /mcp)
  TABSMITH_CURSOR          Set to 0 or false to disable cursor animation by default
  TABSMITH_UPLOAD_DIRS     Colon-separated allow-listed directories for upload
  TABSMITH_KEEP_TABS       Set to 1 or true to keep session tabs open on disconnect
  TABSMITH_DATA_DIR        State directory (default ~/.local/share/tabsmith)
  TABSMITH_STATE_FILE      Owner record path override
  TABSMITH_STORAGE_FILE    Token store path override
`
