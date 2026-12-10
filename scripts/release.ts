import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { SEMVER } from "./guards.ts"

const root = path.resolve(import.meta.dir, "..")

const git = (...args: string[]): string => {
  const res = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "pipe" })
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${res.stderr.toString().trim()}`)
  }
  return res.stdout.toString().trim()
}

const writeJson = (file: string, value: unknown) =>
  writeFile(path.join(root, file), `${JSON.stringify(value, null, 2)}\n`)

const readJson = async (file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(path.join(root, file), "utf8"))

const main = async () => {
  const version = process.argv[2] ?? ""
  const match = SEMVER.exec(version)
  if (!match) {
    throw new Error("usage: bun run release <X.Y.Z | X.Y.Z-rc.N>")
  }
  const tag = `v${version}`
  if (git("status", "--porcelain")) {
    throw new Error("commit or stash your changes first")
  }
  if (git("tag", "--list", tag)) {
    throw new Error(`${tag} already exists`)
  }

  const pkg = await readJson("package.json")
  await writeJson("package.json", { ...pkg, version })

  const manifest = await readJson("extension/manifest.json")
  const { version_name: _, ...rest } = manifest
  const next: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rest)) {
    next[k] = k === "version" ? `${match[1]}.${match[2]}.${match[3]}` : v
    if (k === "version") {
      next.version_name = version
    }
  }
  await writeJson("extension/manifest.json", next)

  const cliff = Bun.spawnSync(["git", "cliff", "--tag", tag, "-o", "CHANGELOG.md"], {
    cwd: root,
    stderr: "inherit",
  })
  if (cliff.exitCode !== 0) {
    throw new Error("git cliff failed; install it with: brew install git-cliff")
  }

  git("add", "package.json", "extension/manifest.json", "CHANGELOG.md")
  git("commit", "-m", `chore(release): ${tag}`)
  git("tag", "-a", tag, "-m", tag)
  console.log(`tagged ${tag}; publish with: git push origin main && bun run publish ${tag}`)
}

await main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
