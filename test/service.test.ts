import { afterEach, describe, expect, test } from "bun:test"
import { plist, SERVICE_LABEL, servicePlan } from "../src/service.ts"

const envKeys: string[] = []
const withEnv = (key: string, value: string) => {
  envKeys.push(key)
  process.env[key] = value
}

afterEach(() => {
  for (const key of envKeys.splice(0)) {
    delete process.env[key]
  }
})

describe("launchd service", () => {
  test("the plan targets the LaunchAgent domain with one program", () => {
    const plan = servicePlan({ program: ["/tmp/tabsmith", "mcp"], environment: {} })
    expect(plan.label).toBe(SERVICE_LABEL)
    expect(plan.plistPath.endsWith(`${SERVICE_LABEL}.plist`)).toBe(true)
    expect(plan.stdoutPath.startsWith("/")).toBe(true)
    expect(plan.stderrPath.startsWith("/")).toBe(true)
    expect(plan.program).toEqual(["/tmp/tabsmith", "mcp"])
  })

  test("the plan prefers TABSMITH_* overrides so the service keeps them", () => {
    withEnv("TABSMITH_MCP_PORT", "47999")
    const plan = servicePlan()
    expect(plan.environment.TABSMITH_MCP_PORT).toBe("47999")
    expect(Object.keys(plan.environment).every((key) => key.startsWith("TABSMITH_"))).toBe(true)
  })

  test("the plist is valid, keepalive, and escaped XML", () => {
    const plan = servicePlan({
      program: ["/tmp/dir with space/tabsmith", "&", "mcp"],
      environment: { TABSMITH_MCP_PORT: "47390", TABSMITH_MCP_PATH: "/mcp>a" },
    })
    const xml = plist(plan)
    expect(xml.trimStart().startsWith("<?xml")).toBe(true)
    expect(xml).toContain("<string>com.superaligned.tabsmith</string>")
    expect(xml).toContain("KeepAlive</key>\n    <true/>")
    expect(xml).toContain("<string>/tmp/dir with space/tabsmith</string>")
    expect(xml).toContain("&amp;")
    expect(xml).toContain("&gt;")
    for (const key of ["Label", "ProgramArguments", "EnvironmentVariables", "StandardErrorPath"]) {
      expect(xml).toContain(`<key>${key}</key>`)
    }
  })

  test("a program overrides TABSMITH_* capture when given", () => {
    withEnv("TABSMITH_MCP_PORT", "47998")
    const plan = servicePlan({ program: ["/opt/tabsmith", "mcp"] })
    expect(plan.program).toEqual(["/opt/tabsmith", "mcp"])
    expect(plan.environment.TABSMITH_MCP_PORT).toBe("47998")
  })
})
