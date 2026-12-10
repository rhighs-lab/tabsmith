import { createHash } from "node:crypto"
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { SEMVER } from "./guards.ts"

const root = path.resolve(import.meta.dir, "..")

const TARGETS = [
  ["aarch64-apple-darwin", "bun-darwin-arm64"],
  ["x86_64-apple-darwin", "bun-darwin-x64"],
  ["aarch64-unknown-linux-gnu", "bun-linux-arm64"],
  ["x86_64-unknown-linux-gnu", "bun-linux-x64"],
] as const

const run = (cmd: string[], cwd: string): string => {
  const res = Bun.spawnSync(cmd, { cwd, stderr: "pipe" })
  if (res.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")}: ${res.stderr.toString().trim()}`)
  }
  return res.stdout.toString().trim()
}

const loud = (cmd: string[], cwd: string) => {
  const res = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" })
  if (res.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} exited with ${res.exitCode}`)
  }
}

const notesFor = (changelog: string, version: string): string => {
  const head = `## [${version}]`
  const start = changelog.indexOf(head)
  if (start < 0) {
    throw new Error(`CHANGELOG.md has no ${head} section`)
  }
  const body = changelog.slice(start + head.length)
  const end = body.indexOf("\n## [")
  return body.slice(body.indexOf("\n") + 1, end < 0 ? undefined : end).trim()
}

const build = async (src: string, out: string, tag: string): Promise<string[]> => {
  const assets: string[] = []
  for (const [target, bunTarget] of TARGETS) {
    const name = `tabsmith-${tag}-${target}`
    const dir = path.join(out, name)
    await mkdir(dir, { recursive: true })
    const bin = path.join(dir, "tabsmith")
    loud(
      ["bun", "build", "--compile", `--target=${bunTarget}`, "src/cli.ts", "--outfile", bin],
      src,
    )
    if (target.endsWith("apple-darwin")) {
      run(["codesign", "--force", "--sign", "-", bin], src)
    }
    for (const f of ["extension", "README.md", "LICENSE"]) {
      await cp(path.join(src, f), path.join(dir, f), { recursive: true })
    }
    run(["tar", "-czf", `${name}.tar.gz`, name], out)
    assets.push(`${name}.tar.gz`)
  }
  loud(["bun", "run", "pack:extension"], src)
  const zip = (await readdir(path.join(src, "dist"))).find((f) => f.endsWith(".zip"))
  if (!zip) {
    throw new Error("pack:extension wrote no zip")
  }
  const store = `tabsmith-browser-bridge-${tag}.zip`
  await cp(path.join(src, "dist", zip), path.join(out, store))
  assets.push(store)
  return assets
}

const main = async () => {
  const tag = process.argv[2] ?? ""
  const version = tag.replace(/^v/, "")
  if (!tag.startsWith("v") || !SEMVER.test(version)) {
    throw new Error("usage: bun run publish vX.Y.Z[-rc.N]")
  }
  run(["git", "rev-parse", "--verify", `refs/tags/${tag}`], root)
  if (
    run(["gh", "release", "list", "--json", "tagName", "--jq", ".[].tagName"], root)
      .split("\n")
      .includes(tag)
  ) {
    throw new Error(`release ${tag} already exists`)
  }

  const tmp = await mkdtemp(path.join(os.tmpdir(), "tabsmith-publish-"))
  const src = path.join(tmp, "src")
  const out = path.join(tmp, "out")
  run(["git", "worktree", "add", "--detach", src, tag], root)
  try {
    const pkg: { version?: string } = JSON.parse(
      await readFile(path.join(src, "package.json"), "utf8"),
    )
    if (pkg.version !== version) {
      throw new Error(`${tag} has package.json version ${pkg.version}`)
    }
    loud(["bun", "install", "--frozen-lockfile"], src)
    loud(["bun", "run", "check"], src)
    await mkdir(out)
    const assets = await build(src, out, tag)
    const sums = await Promise.all(
      assets.map(
        async (f) =>
          `${createHash("sha256")
            .update(await readFile(path.join(out, f)))
            .digest("hex")}  ${f}`,
      ),
    )
    await writeFile(path.join(out, "SHA256SUMS"), `${sums.join("\n")}\n`)
    const notes = path.join(tmp, "notes.md")
    await writeFile(
      notes,
      notesFor(await readFile(path.join(src, "CHANGELOG.md"), "utf8"), version),
    )

    loud(["git", "push", "origin", tag], root)
    loud(
      [
        "gh",
        "release",
        "create",
        tag,
        "--verify-tag",
        "--title",
        tag,
        "--notes-file",
        notes,
        ...(version.includes("-rc.") ? ["--prerelease"] : []),
        ...assets.map((f) => path.join(out, f)),
        path.join(out, "SHA256SUMS"),
      ],
      root,
    )
  } finally {
    run(["git", "worktree", "remove", "--force", src], root)
    await rm(tmp, { recursive: true, force: true })
  }
}

await main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
