import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

type Files = ReadonlyMap<string, string>

export type GuardResult = {
  readonly ok: boolean
  readonly errors: readonly string[]
}

const result = (errors: string[]): GuardResult => ({ ok: errors.length === 0, errors })

export const MAX_SOURCE_LINES = 600
export const MAX_EXTENSION_LINES = 600
export const MAX_RUNTIME_DEPENDENCIES = 4
export const MAX_COMMENT_LINES = 80

const entries = (files: Files, predicate: (file: string) => boolean) =>
  [...files.entries()].filter(([file]) => predicate(file))

export function checkLoopback(files: Files): GuardResult {
  const errors: string[] = []
  const bridge = files.get("src/bridge.ts")
  if (!bridge) {
    errors.push("src/bridge.ts is missing")
  } else {
    if (!bridge.includes('hostname: "127.0.0.1"')) {
      errors.push("src/bridge.ts must bind the WebSocket server to 127.0.0.1")
    }
    if (!bridge.includes('"/ws"')) {
      errors.push("src/bridge.ts must keep the explicit /ws route")
    }
  }
  for (const [file, content] of entries(files, (file) => file.startsWith("src/"))) {
    if (content.includes("0.0.0.0")) errors.push(`${file} must not bind or reference 0.0.0.0`)
  }
  return result(errors)
}

export function checkStdout(files: Files): GuardResult {
  const errors: string[] = []
  const silent = [
    "src/bridge.ts",
    "src/channel.ts",
    "src/config.ts",
    "src/discovery.ts",
    "src/server.ts",
    "src/storage.ts",
    "src/tools.ts",
  ]
  for (const file of silent) {
    const content = files.get(file)
    if (content === undefined) {
      errors.push(`${file} is missing`)
      continue
    }
    if (content.includes("console.log(")) {
      errors.push(`${file} must log to stderr, not stdout (MCP owns stdout)`)
    }
  }
  if (!files.get("src/cli.ts")?.includes("console.log(")) {
    errors.push("src/cli.ts must own the human-readable stdout output")
  }
  if (!files.get("src/server.ts")?.includes("console.error(")) {
    errors.push("src/server.ts must log to stderr")
  }
  return result(errors)
}

export function checkZodBoundary(files: Files): GuardResult {
  const errors: string[] = []
  const schemaLibraries = ["zod", "ajv", "joi", "yup", "valibot"]
  for (const [file, content] of entries(files, (file) => file.startsWith("src/"))) {
    for (const library of schemaLibraries) {
      const imported =
        content.includes(`from "${library}"`) || content.includes(`from '${library}'`)
      if (!imported) continue
      if (library === "zod" && file === "src/server.ts") continue
      errors.push(
        `${file} may not import ${library}; zod is allowlisted only at the MCP SDK boundary`,
      )
    }
  }
  if (!files.get("src/server.ts")?.includes('from "zod"')) {
    errors.push("src/server.ts must declare the MCP input schemas with zod")
  }
  return result(errors)
}

export function checkUnsafePatterns(files: Files): GuardResult {
  const errors: string[] = []
  const banned: Array<[RegExp, string]> = [
    [/:\s*any\b/, "any type"],
    [/\bas\s+any\b/, "as any cast"],
    [/\bas\s+unknown\s+as\b/, "forced cast"],
    [/!\.[A-Za-z_]/, "non-null assertion"],
    [/!\)/, "non-null assertion"],
    [/catch\s*\{\s*\}/, "empty catch"],
  ]
  for (const [file, content] of entries(files, (file) => /^(src|scripts|test)\//.test(file))) {
    // The guard and its fixtures name the banned shapes on purpose.
    if (file === "scripts/guards.ts" || file === "test/guards.test.ts") continue
    for (const [pattern, label] of banned) {
      if (pattern.test(content)) errors.push(`${file} contains a banned ${label}`)
    }
  }
  return result(errors)
}

export function checkComments(files: Files): GuardResult {
  const errors: string[] = []
  for (const [file, content] of entries(files, (file) => /^(src|scripts)\//.test(file))) {
    let commentLines = 0
    let inBlock = false
    for (const line of content.split("\n")) {
      if (inBlock) {
        commentLines += 1
        if (line.includes("*/")) inBlock = false
        continue
      }
      if (/^\s*\/\*/.test(line)) {
        commentLines += 1
        if (!line.includes("*/")) inBlock = true
        continue
      }
      if (/^\s*\/\//.test(line)) {
        commentLines += 1
        if (/^\s*\/\/\s*[-=]{3,}/.test(line)) errors.push(`${file} uses a section banner comment`)
        if (
          /^\s*\/\/\s*(const|let|var|function|class|import|export|return|if|for|while|await)\b/.test(
            line,
          )
        ) {
          errors.push(`${file} contains commented-out code`)
        }
      }
    }
    if (commentLines > MAX_COMMENT_LINES) {
      errors.push(`${file}: ${commentLines} comment lines exceeds the ${MAX_COMMENT_LINES} ceiling`)
    }
  }
  if (!files.get("src/bridge.ts")?.includes("Constant-time")) {
    errors.push("src/bridge.ts must keep the constant-time token comparison rationale")
  }
  if (!files.get("src/server.ts")?.includes("MCP owns stdout")) {
    errors.push("src/server.ts must state why runtime logging goes to stderr")
  }
  return result(errors)
}

export function checkCeilings(files: Files, dependencies: readonly string[]): GuardResult {
  const errors: string[] = []
  for (const [file, content] of entries(
    files,
    (file) => file.startsWith("src/") || file.startsWith("scripts/"),
  )) {
    const lines = content.split("\n").length
    if (lines > MAX_SOURCE_LINES) {
      errors.push(`${file}: ${lines} lines exceeds the ${MAX_SOURCE_LINES}-line ceiling`)
    }
  }
  for (const [file, content] of entries(
    files,
    (file) => file.startsWith("extension/") && file.endsWith(".js"),
  )) {
    const lines = content.split("\n").length
    if (lines > MAX_EXTENSION_LINES) {
      errors.push(`${file}: ${lines} lines exceeds the ${MAX_EXTENSION_LINES}-line ceiling`)
    }
  }
  if (dependencies.length > MAX_RUNTIME_DEPENDENCIES) {
    errors.push(
      `${dependencies.length} runtime dependencies exceeds the ${MAX_RUNTIME_DEPENDENCIES} ceiling`,
    )
  }
  if (!files.get("src/storage.ts")?.includes("0o600")) {
    errors.push("src/storage.ts must write state with mode 0o600")
  }
  return result(errors)
}

export function checkToolSurface(files: Files): GuardResult {
  const errors: string[] = []
  const server = files.get("src/server.ts")
  if (!server) return result(["src/server.ts is missing"])
  const names = [...server.matchAll(/registerTool\(\s*"([^"]+)"/g)].map((match) => match[1] ?? "")
  if (names.length < 10) errors.push(`expected at least 10 MCP tools, found ${names.length}`)
  if (new Set(names).size !== names.length) errors.push("MCP tool names must be unique")
  for (const required of [
    "browser_status",
    "browser_pair",
    "browser_snapshot",
    "browser_screenshot",
  ]) {
    if (!names.includes(required)) errors.push(`missing MCP tool ${required}`)
  }
  return result(errors)
}

/** The CLI command that exposes each MCP tool. Both surfaces move together (GEN-EP-012). */
export const TOOL_COMMANDS: Readonly<Record<string, string>> = {
  browser_status: "status",
  browser_pair: "pair",
  browser_tabs: "tabs",
  browser_open: "open",
  browser_group: "group",
  browser_snapshot: "snapshot",
  browser_pointer: "pointer",
  browser_text: "text",
  browser_navigate: "navigate",
  browser_screenshot: "screenshot",
}

export function checkSurfaceParity(files: Files): GuardResult {
  const errors: string[] = []
  const server = files.get("src/server.ts")
  const cli = files.get("src/cli.ts")
  if (server === undefined || cli === undefined)
    return result(["src/server.ts and src/cli.ts are required for surface parity"])

  const tools = [...server.matchAll(/registerTool\(\s*"([^"]+)"/g)].map((match) => match[1] ?? "")
  const commands = new Set([...cli.matchAll(/case "([^"]+)":/g)].map((match) => match[1] ?? ""))

  for (const tool of tools) {
    const command = TOOL_COMMANDS[tool]
    if (command === undefined) errors.push(`MCP tool ${tool} has no CLI command mapping`)
    else if (!commands.has(command))
      errors.push(`MCP tool ${tool} needs a CLI "case "${command}":"`)
  }

  for (const [tool, command] of Object.entries(TOOL_COMMANDS)) {
    if (!tools.includes(tool))
      errors.push(`CLI command "${command}" maps to missing MCP tool ${tool}`)
  }

  return result(errors)
}

export function checkBrand(files: Files): GuardResult {
  const errors: string[] = []
  const manifestText = files.get("extension/manifest.json")
  if (!manifestText) return result(["extension/manifest.json is missing"])
  let manifest: { name?: string; icons?: Record<string, string> }
  try {
    manifest = JSON.parse(manifestText) as { name?: string; icons?: Record<string, string> }
  } catch {
    return result(["extension/manifest.json is not valid JSON"])
  }
  if (manifest.name !== "Tabsmith Browser Bridge") {
    errors.push("extension manifest name must be Tabsmith Browser Bridge")
  }
  for (const icon of ["16", "32", "48", "128"]) {
    if (manifest.icons?.[icon] !== `icons/icon-${icon}.png`) {
      errors.push(`extension manifest must declare the ${icon}px icon`)
    }
  }
  for (const [file, content] of entries(
    files,
    (file) => file.startsWith("src/") || file.startsWith("extension/"),
  )) {
    if (/supercode|plasma/i.test(content)) errors.push(`${file} still contains an old product name`)
  }
  return result(errors)
}

export const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/

const parseJson = (text: string | undefined): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text ?? "")
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

// Chrome versions are dot-separated integers, so the rc suffix lives in version_name.
export function checkVersion(files: Files): GuardResult {
  const pkg = parseJson(files.get("package.json"))
  const manifest = parseJson(files.get("extension/manifest.json"))
  if (!pkg || !manifest) return result(["package.json and extension/manifest.json must be JSON"])
  const version = String(pkg.version)
  const match = SEMVER.exec(version)
  if (!match) return result([`package.json version ${version} must be X.Y.Z or X.Y.Z-rc.N`])
  const errors: string[] = []
  const core = `${match[1]}.${match[2]}.${match[3]}`
  if (manifest.version !== core) errors.push(`extension manifest version must be ${core}`)
  if (manifest.version_name !== version)
    errors.push(`extension manifest version_name must be ${version}`)
  return result(errors)
}

async function walk(root: string, prefix = ""): Promise<Files> {
  const files = new Map<string, string>()
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist")
      continue
    const relative = path.join(prefix, entry.name)
    if (entry.isDirectory()) {
      for (const [file, content] of await walk(root, relative)) files.set(file, content)
    } else if (/\.(ts|js|json)$/.test(entry.name)) {
      files.set(relative.replaceAll("\\", "/"), await readFile(path.join(root, relative), "utf8"))
    }
  }
  return files
}

const main = async () => {
  const root = process.cwd()
  const files = await walk(root)
  const packageJson = JSON.parse(files.get("package.json") ?? "{}") as {
    dependencies?: Record<string, string>
  }
  const dependencies = Object.keys(packageJson.dependencies ?? {})
  const checks = [
    ["loopback", checkLoopback(files)],
    ["stdout", checkStdout(files)],
    ["zod boundary", checkZodBoundary(files)],
    ["unsafe patterns", checkUnsafePatterns(files)],
    ["comments", checkComments(files)],
    ["ceilings", checkCeilings(files, dependencies)],
    ["tool surface", checkToolSurface(files)],
    ["surface parity", checkSurfaceParity(files)],
    ["brand", checkBrand(files)],
    ["version", checkVersion(files)],
  ] as const

  let failed = false
  for (const [name, outcome] of checks) {
    if (outcome.ok) {
      console.log(`ok ${name}`)
      continue
    }
    failed = true
    for (const error of outcome.errors) console.error(`fail ${name}: ${error}`)
  }
  if (failed) process.exitCode = 1
}

if (import.meta.main) await main()
