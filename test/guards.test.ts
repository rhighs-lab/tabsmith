import { describe, expect, test } from "bun:test"
import {
  checkBrand,
  checkCeilings,
  checkComments,
  checkLoopback,
  checkStdout,
  checkSurfaceParity,
  checkToolSurface,
  checkUnsafePatterns,
  checkVersion,
  checkZodBoundary,
  MAX_SOURCE_LINES,
  TOOL_COMMANDS,
} from "../scripts/guards.ts"

const tools = [
  "browser_status",
  "browser_pair",
  "browser_tabs",
  "browser_open",
  "browser_close",
  "browser_group",
  "browser_snapshot",
  "browser_pointer",
  "browser_scroll",
  "browser_key",
  "browser_dialog",
  "browser_console",
  "browser_network",
  "browser_upload",
  "browser_batch",
  "browser_fill",
  "browser_text",
  "browser_copy",
  "browser_navigate",
  "browser_screenshot",
]

const base = (): Map<string, string> =>
  new Map([
    ["src/bridge.ts", 'hostname: "127.0.0.1"\nurl.pathname === "/ws"\ntimingSafeEqual(a, b)\n'],
    ["src/channel.ts", "console.error('x')\n"],
    ["src/config.ts", "export const x = 1\n"],
    ["src/discovery.ts", "export const x = 1\n"],
    ["src/server.ts", 'import { z } from "zod"\nconsole.error("x")\n'],
    ["src/storage.ts", "writeFile(file, data, { mode: 0o600 })\n"],
    ["src/tools.ts", "export const x = 1\n"],
    ["src/cli.ts", "console.log('x')\n"],
    [
      "src/server.ts",
      `import { z } from "zod"\nconsole.error("x")\n// MCP owns stdout; every runtime log goes to stderr.\n${tools.map((name) => `server.registerTool("${name}"`).join("\n")}`,
    ],
    [
      "extension/manifest.json",
      JSON.stringify({
        name: "Tabsmith Browser Bridge",
        icons: {
          "16": "icons/icon-16.png",
          "32": "icons/icon-32.png",
          "48": "icons/icon-48.png",
          "128": "icons/icon-128.png",
        },
      }),
    ],
    ["extension/background.js", "const name = 'tabsmith'\n"],
  ])

const withFile = (file: string, content: string) => {
  const files = base()
  files.set(file, content)
  return files
}

describe("guards", () => {
  test("loopback requires the loopback bind and rejects wildcard binds", () => {
    expect(checkLoopback(base()).ok).toBe(true)
    expect(checkLoopback(withFile("src/bridge.ts", 'hostname: "0.0.0.0"')).ok).toBe(false)
  })

  test("stdout keeps MCP stdout clean", () => {
    expect(checkStdout(base()).ok).toBe(true)
    expect(checkStdout(withFile("src/server.ts", "console.log('x')\nconsole.error('y')")).ok).toBe(
      false,
    )
  })

  test("zod is allowlisted only at the MCP boundary", () => {
    expect(checkZodBoundary(base()).ok).toBe(true)
    expect(checkZodBoundary(withFile("src/bridge.ts", 'import { z } from "zod"')).ok).toBe(false)
  })

  test("unsafe patterns are refused", () => {
    expect(checkUnsafePatterns(base()).ok).toBe(true)
    expect(checkUnsafePatterns(withFile("src/tools.ts", "const x: any = 1")).ok).toBe(false)
    expect(checkUnsafePatterns(withFile("src/tools.ts", "value as unknown as string")).ok).toBe(
      false,
    )
  })

  test("comments are earned and bounded", () => {
    expect(checkComments(base()).ok).toBe(true)
    expect(checkComments(withFile("src/tools.ts", "// const x = 1")).ok).toBe(false)
    expect(checkComments(withFile("src/tools.ts", "// ---------- helpers ----------")).ok).toBe(
      false,
    )
  })

  test("ceilings fail a file over the line limit", () => {
    const long = `${"x\n".repeat(MAX_SOURCE_LINES + 1)}`
    expect(checkCeilings(base(), ["a", "b"]).ok).toBe(true)
    expect(checkCeilings(withFile("src/tools.ts", long), ["a", "b"]).ok).toBe(false)
  })

  test("tool surface needs the full unique set", () => {
    expect(checkToolSurface(base()).ok).toBe(true)
    expect(
      checkToolSurface(withFile("src/server.ts", 'server.registerTool("browser_status"')).ok,
    ).toBe(false)
  })

  test("surface parity requires a CLI command for every MCP tool", () => {
    const commands = Object.values(TOOL_COMMANDS)
    const covered = new Map(base())
    covered.set(
      "src/cli.ts",
      `console.log('x')\n${commands.map((command) => `case "${command}":`).join("\n")}`,
    )
    expect(checkSurfaceParity(covered).ok).toBe(true)
    expect(checkSurfaceParity(withFile("src/cli.ts", 'case "status":')).ok).toBe(false)
    expect(
      checkSurfaceParity(withFile("src/server.ts", 'server.registerTool("browser_extra"')).ok,
    ).toBe(false)
  })

  test("brand requires the Tabsmith manifest and icons", () => {
    expect(checkBrand(base()).ok).toBe(true)
    const files = base()
    const manifest = JSON.parse(files.get("extension/manifest.json") ?? "{}")
    manifest.name = "Old Name"
    files.set("extension/manifest.json", JSON.stringify(manifest))
    expect(checkBrand(files).ok).toBe(false)
  })

  test("version keeps package.json and the manifest in step", () => {
    const files = (pkg: string, version: string, name: string) =>
      new Map([
        ["package.json", JSON.stringify({ version: pkg })],
        ["extension/manifest.json", JSON.stringify({ version, version_name: name })],
      ])
    expect(checkVersion(files("0.4.0-rc.1", "0.4.0", "0.4.0-rc.1")).ok).toBe(true)
    expect(checkVersion(files("0.4.0", "0.4.0", "0.4.0")).ok).toBe(true)
    expect(checkVersion(files("0.4.0-rc.1", "0.4.0.1", "0.4.0-rc.1")).ok).toBe(false)
    expect(checkVersion(files("0.4.0-rc.2", "0.4.0", "0.4.0-rc.1")).ok).toBe(false)
    expect(checkVersion(files("0.4.0-beta", "0.4.0", "0.4.0-beta")).ok).toBe(false)
  })
})
