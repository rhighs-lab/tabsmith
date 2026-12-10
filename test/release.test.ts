import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import {
  bumpManifest,
  bumpPackage,
  checkTag,
  isSemver,
  manifestVersions,
  packageVersion,
  RELEASE_FILES,
} from "../scripts/release-prepare.ts"

describe("release-prepare", () => {
  test("isSemver accepts standard semver and rejects invalid forms", () => {
    expect(isSemver("0.4.0")).toBe(true)
    expect(isSemver("1.2.3-rc.1")).toBe(true)
    expect(isSemver("1.0.0-alpha.1+build.42")).toBe(true)
    for (const bad of ["v0.4.0", "0.4", "01.0.0", "x", ""]) {
      expect(isSemver(bad)).toBe(false)
    }
  })

  test("bumpPackage and bumpManifest keep core version and version_name aligned", () => {
    const pkg = JSON.stringify({ name: "tabsmith", version: "0.4.0-rc.1" }, null, 2)
    const manifest = JSON.stringify(
      {
        manifest_version: 3,
        name: "Tabsmith Browser Bridge",
        version: "0.4.0",
        version_name: "0.4.0-rc.1",
      },
      null,
      2,
    )

    const nextPkg = bumpPackage(pkg, "0.5.0")
    expect(packageVersion(nextPkg)).toBe("0.5.0")

    const nextManifest = bumpManifest(manifest, "0.5.0-beta.2")
    expect(manifestVersions(nextManifest)).toEqual({
      version: "0.5.0",
      versionName: "0.5.0-beta.2",
    })
  })

  test("checkTag catches version drift between tag, package.json, and manifest", () => {
    expect(checkTag("v0.5.0", "0.5.0", { version: "0.5.0", versionName: "0.5.0" })).toEqual([])
    expect(
      checkTag("v0.5.0", "0.5.0", { version: "0.4.0", versionName: "0.5.0" }).length,
    ).toBeGreaterThan(0)
    expect(
      checkTag("v0.5.0", "0.4.0", { version: "0.5.0", versionName: "0.5.0" }).length,
    ).toBeGreaterThan(0)
    expect(
      checkTag("v999.0.0", "0.5.0", { version: "0.5.0", versionName: "0.5.0" }).length,
    ).toBeGreaterThan(0)
  })

  test("real manifests match and --check-tag CLI enforces tag alignment", () => {
    const pkgVer = packageVersion(readFileSync("package.json", "utf8"))
    const manifest = manifestVersions(readFileSync("extension/manifest.json", "utf8"))
    expect(RELEASE_FILES).toContain("package.json")
    expect(RELEASE_FILES).toContain("extension/manifest.json")
    expect(checkTag(`v${pkgVer}`, pkgVer, manifest)).toEqual([])

    const cur = Bun.spawnSync(["bun", "run", "scripts/release-prepare.ts", "--current"], {
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(cur.exitCode).toBe(0)
    expect(cur.stdout.toString().trim()).toBe(pkgVer)

    const ok = Bun.spawnSync(
      ["bun", "run", "scripts/release-prepare.ts", "--check-tag", `v${pkgVer}`],
      {
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    expect(ok.exitCode).toBe(0)

    const bad = Bun.spawnSync(
      ["bun", "run", "scripts/release-prepare.ts", "--check-tag", "v999.0.0"],
      {
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    expect(bad.exitCode).toBe(1)
    expect(bad.stderr.toString()).toContain("v999.0.0")
  })
})
