import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { SEMVER } from "./guards.ts"

const root = path.resolve(import.meta.dir, "..")

export const RELEASE_FILES = ["package.json", "extension/manifest.json"] as const

export const isSemver = (value: string): boolean => SEMVER.test(value)

export const coreVersion = (version: string): string => {
  const match = SEMVER.exec(version)
  if (!match) {
    throw new Error(`invalid semver version: ${version}`)
  }
  return `${match[1]}.${match[2]}.${match[3]}`
}

export const packageVersion = (text: string): string => {
  const parsed = JSON.parse(text) as { version?: unknown }
  if (typeof parsed.version !== "string" || !isSemver(parsed.version)) {
    throw new Error("no valid semver version in package.json")
  }
  return parsed.version
}

export const manifestVersions = (
  text: string,
): { readonly version: string; readonly versionName: string } => {
  const parsed = JSON.parse(text) as { version?: unknown; version_name?: unknown }
  if (typeof parsed.version !== "string" || typeof parsed.version_name !== "string") {
    throw new Error("extension/manifest.json must declare version and version_name")
  }
  return { version: parsed.version, versionName: parsed.version_name }
}

export const bumpPackage = (text: string, version: string): string => {
  if (!isSemver(version)) {
    throw new Error(`invalid semver version: ${version}`)
  }
  const parsed = JSON.parse(text) as Record<string, unknown>
  return `${JSON.stringify({ ...parsed, version }, null, 2)}\n`
}

export const bumpManifest = (text: string, version: string): string => {
  const core = coreVersion(version)
  const parsed = JSON.parse(text) as Record<string, unknown>
  const { version_name: _, ...rest } = parsed
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rest)) {
    next[key] = key === "version" ? core : value
    if (key === "version") {
      next.version_name = version
    }
  }
  return `${JSON.stringify(next, null, 2)}\n`
}

export const checkTag = (
  tag: string,
  pkgVer: string,
  manifest: { readonly version: string; readonly versionName: string },
): string[] => {
  const errors: string[] = []
  if (tag !== `v${pkgVer}`) {
    errors.push(`tag ${tag} does not match package.json version ${pkgVer} (expected v${pkgVer})`)
  }
  const expectedCore = isSemver(pkgVer) ? coreVersion(pkgVer) : pkgVer
  if (manifest.version !== expectedCore) {
    errors.push(
      `extension/manifest.json version ${manifest.version} does not match core version ${expectedCore}`,
    )
  }
  if (manifest.versionName !== pkgVer) {
    errors.push(
      `extension/manifest.json version_name ${manifest.versionName} does not match package.json version ${pkgVer}`,
    )
  }
  if (tag !== `v${manifest.versionName}`) {
    errors.push(
      `tag ${tag} does not match extension/manifest.json version_name ${manifest.versionName} (expected v${manifest.versionName})`,
    )
  }
  return errors
}

const git = (...args: string[]): string => {
  const res = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "pipe" })
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${res.stderr.toString().trim()}`)
  }
  return res.stdout.toString().trim()
}

const main = async (args: readonly string[]): Promise<number> => {
  const pkgPath = path.join(root, "package.json")
  const manifestPath = path.join(root, "extension/manifest.json")
  const pkgText = await readFile(pkgPath, "utf8")
  const manifestText = await readFile(manifestPath, "utf8")
  const current = packageVersion(pkgText)
  const manifest = manifestVersions(manifestText)

  if (args[0] === "--current") {
    console.log(current)
    return 0
  }

  if (args[0] === "--check-tag") {
    const tag = args[1] ?? ""
    const errors = checkTag(tag, current, manifest)
    if (errors.length === 0) {
      return 0
    }
    for (const error of errors) {
      console.error(error)
    }
    return 1
  }

  const version = args[0] ?? ""
  if (!isSemver(version)) {
    console.error("usage: release-prepare.ts <X.Y.Z> | --current | --check-tag <tag>")
    return 1
  }
  if (version === current) {
    console.error(`package version is already ${current}`)
    return 1
  }
  if (git("status", "--porcelain").length > 0) {
    console.error("working tree is dirty")
    return 1
  }
  const tag = `v${version}`
  if (git("tag", "--list", tag).length > 0) {
    console.error(`tag ${tag} already exists`)
    return 1
  }

  await writeFile(pkgPath, bumpPackage(pkgText, version))
  await writeFile(manifestPath, bumpManifest(manifestText, version))
  const format = Bun.spawnSync(["bunx", "biome", "format", "--write", ...RELEASE_FILES], {
    cwd: root,
    stderr: "pipe",
  })
  if (format.exitCode !== 0) {
    throw new Error(`biome format failed: ${format.stderr.toString().trim()}`)
  }
  git("add", ...RELEASE_FILES)
  git("commit", "-m", `chore(release): prepare ${version}`)
  console.log(
    `prepared ${version}; next: git-cliff --tag ${tag} -o CHANGELOG.md && git add CHANGELOG.md && git commit -m "docs(release): update changelog for ${version}" && git tag -a ${tag} -m ${tag}`,
  )
  return 0
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2))
}
