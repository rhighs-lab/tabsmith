# Development

```bash
bun run check
```

One gate: Biome, the strict TypeScript check, the structural guards, and the
tests. Agents read [AGENTS.md](../AGENTS.md) first.

```bash
bun run e2e:chrome
```

The acceptance run loads the extension into a throwaway Chrome profile, pairs,
opens a tab, snapshots it, moves the pointer, and reads the page text.

The repository follows the Superaligned guideline catalog. The scopes, allowlist,
ceilings, and current debt are in [guidelines.md](guidelines.md).

## Versions

Tabsmith follows [Semantic Versioning](https://semver.org). A release is
`X.Y.Z`; a release candidate is `X.Y.Z-rc.N`. `package.json` holds the version.
Chrome only accepts dot-separated integers, so the manifest carries `X.Y.Z` in
`version` and the full version in `version_name`; the guards fail when they
drift.

## Releasing

Releases are cut and published from a local machine; there is no hosted CI.

```bash
bun run release 0.4.0-rc.2
git push origin main
bun run publish v0.4.0-rc.2
```

`bun run release` needs a clean tree and [git-cliff](https://git-cliff.org). It
sets the version in `package.json` and the manifest, regenerates
`CHANGELOG.md` from the conventional commits, commits
`chore(release): vX.Y.Z[-rc.N]`, and creates the annotated tag.

`bun run publish` needs macOS (for ad-hoc `codesign`) and a logged-in `gh`. It
checks the tag out into a temporary worktree, runs the gate there, compiles
`tabsmith` for macOS and Linux on arm64 and x86_64, pushes the tag, and creates
a GitHub release with the tag's `CHANGELOG.md` section as notes and
`tabsmith-<tag>-<target>.tar.gz` (binary, unpacked extension, README, license),
`tabsmith-browser-bridge-<tag>.zip` for the Chrome Web Store, and `SHA256SUMS`.
Release candidates publish as prereleases. [install.sh](../install.sh) installs
from these releases.

## Chrome Web Store

```bash
bun run pack:extension
```

This writes `dist/tabsmith-browser-bridge-<version>.zip` from `extension/`
without the manifest `key`; the store signs the item with its own key. Every
release also attaches the zip.

Upload only final releases. A release candidate and its final release share the
manifest `version`, and the store requires each upload to raise it.

After the first upload, open the item's **Package** tab, click **View public
key**, and put the key body in the manifest `key`. Unpacked and store builds then
share the store's ID; set `EXTENSION_ID` in `src/config.ts` to it so the bridge
keeps one pinned origin.
