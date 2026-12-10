# AGENTS.md

Tabsmith follows the Superaligned guideline catalog at `~/repos/guidelines`. Pull it before a change that touches standards:

```sh
git -C ~/repos/guidelines pull --ff-only
```

## Scopes adopted

- `general/code-style`
- `general/engineering-practices`
- `general/typescript`
- `general/web/chrome-extensions`
- `general/writing`
- `general/workflow`

Where a runtime-specific rule conflicts with a general one, the stricter rule wins. Cite rule IDs in review comments.

## Gate

```sh
bun run check
```

That runs Biome across TS/JS/JSON, the `ast-grep` zero-comment scan, the strict type check, the structural guards, and the test suite. The real-Chrome acceptance run is separate:

```sh
bun run e2e:chrome
```

Do not call a change done on a subset of the gate.

## Workflow choices

- Flakes (`GEN-WF-001`): rerun the failing test alone; record the test, date, and run. Never skip or retry it silently.
- Gate (`GEN-WF-002`): run the full gate on the merging commit.
- Branches (`GEN-WF-003`): work on `main` for single-theme changes; use a branch when a change spans multiple concerns.
- Reviews (`GEN-WF-004`): grade every finding as blocker, major, minor, or note.

## Repository rules

- The bridge binds `127.0.0.1` only. Never add a wildcard bind.
- The MCP HTTP transport binds `127.0.0.1` only and keeps one session per client. `--stdio` remains available for clients that launch the process.
- Every MCP tool has a CLI command. Add the tool, its command, and the `TOOL_COMMANDS` mapping in `scripts/guards.ts` in the same change.
- The HTTP server runs under launchd via `tabsmith service`. Do not document raw background jobs (`&`, `nohup`) as the way to keep it alive.
- Pairing is required. The extension origin is pinned. Do not add a URL-parameter bypass.
- MCP owns stdout. Runtime logging goes to stderr; only CLI modules (`src/cli.ts`, `src/cli-commands.ts`, `src/cli-service.ts`) write human output to stdout.
- `zod` is allowed only at the MCP SDK boundary in `src/server.ts` (`GEN-TS-001` allowlist). Do not import another schema library.
- Keep the runtime dependency count at or below 4. Raise the ceiling in this file when it changes.
- Keep source files at or below 600 non-blank lines and extension files at or below 600 non-blank lines (`GEN-EP-019`). Never strip blank lines to dodge the ceiling (`GEN-CS-024`).
- Zero comments in code and config files (`GEN-CS-001`), mechanically enforced by `.ast-grep/` and `scripts/guards.ts` (only `#!` shebangs are allowed). Move rationale into clear names, types, tests, docs, or commit messages.
- No package install lifecycle scripts (`GEN-EP-025`) and 7-day minimum release age in `bunfig.toml` (`GEN-EP-026`).
- MV3 extension invariants (`WEB-EXT-001`, `WEB-EXT-002`, `WEB-EXT-008`, `WEB-EXT-015`): `manifest_version: 3`, `background.service_worker`, declared icon assets on disk, `tabs` permission, and ephemeral tab-ownership state persisted in `chrome.storage.session`.
- Ephemeral tabs opened by an agent session default to background (`active: false`) and auto-close when the session ends unless opened with `keepOpen: true` or `TABSMITH_KEEP_TABS=1`.
- The extension is `Tabsmith Browser Bridge`. Do not reintroduce old product names.
- Versions follow SemVer (`X.Y.Z`), held in `package.json` and mirrored into `extension/manifest.json` (`version` core + `version_name`). Prepare releases with `bun run release:prepare <version>`, update `CHANGELOG.md` with `git-cliff --tag v<version> -o CHANGELOG.md`, and push tag `v<version>` to trigger `.github/workflows/release.yml` (or publish locally with `bun run publish v<version>`). Never hand-edit versions or tags directly. See `RELEASING.md`.

## Known debt

- `GEN-TS-002`: first slice landed in `src/channel.ts`. The channel surface is Effect, `ChannelError` is tagged, and `asPromiseChannel` is the one adapter used by the MCP server, CLI, and tests. The owner/proxy internals and the bridge request lifecycle still use promises. Exit condition: move the bridge pending requests, timers, and heartbeat to `Scope` and `Deferred`, then delete the promise adapter.
- `GEN-TS-001`: `zod` is retained because the MCP SDK declares tool inputs with zod. Adapt the Effect Schema at the edge when the Effect migration lands.
