# Guidelines

This repository applies the Superaligned guideline catalog from `~/repos/guidelines`.

## Enforcement

| Concern | Rule | Check |
| --- | --- | --- |
| Formatting and lint | `GEN-CS-011`, `GEN-CS-021`, `GEN-CS-022` | `biome check .` across TS, JS, MJS, and JSON with block statements and unused checks |
| Zero comments | `GEN-CS-001` | `ast-grep scan -c .ast-grep/sgconfig.yml --no-ignore hidden` plus `scripts/guards.ts` |
| Editor defaults | `GEN-CS-011` | `.editorconfig` (LF, UTF-8, 2-space indent, trailing newline) |
| Strict types | `GEN-EP-002` | `tsc --noEmit` with the full strict profile |
| ESM with explicit extensions | `GEN-EP-003` | TypeScript `NodeNext` plus `.ts` specifiers |
| Loopback-only bridge | local invariant | `scripts/guards.ts` |
| MCP stdout reserved | local invariant | `scripts/guards.ts` blocks `console.log` in all non-CLI `src/` files |
| Schema boundary | `GEN-TS-001` | `scripts/guards.ts` allows `zod` only in `src/server.ts` |
| Unsafe type patterns | `GEN-TS-003` | `scripts/guards.ts` and Biome refuse `any`, forced casts, non-null assertions, empty catches |
| Numeric ceilings | `GEN-EP-006`, `GEN-EP-019` | `scripts/guards.ts`: 600 non-blank source lines, 600 non-blank extension lines, 4 runtime dependencies |
| Supply-chain hardening | `GEN-EP-025`, `GEN-EP-026` | `scripts/guards.ts` refuses install lifecycle scripts; `bunfig.toml` sets `minimumReleaseAge = 604800` |
| Surface parity | `GEN-EP-012` | `scripts/guards.ts` requires the full unique tool set and a CLI command for every MCP tool |
| MV3 extension & brand | `WEB-EXT-001`, `WEB-EXT-002`, `WEB-EXT-008`, `WEB-EXT-015` | `scripts/guards.ts` checks MV3 service worker, icon files on disk, `tabs` permission, and branding; ephemeral tab ownership uses `chrome.storage.session` |
| Version sync | local invariant | `scripts/guards.ts` keeps `package.json` and the manifest `version`/`version_name` in step |
| Tests | `GEN-CS-013`, `GEN-EP-009` | `bun test` plus `bun run e2e:chrome` against real Chrome |

## Allowlist

`zod` is imported only in `src/server.ts`. The MCP SDK declares tool inputs with zod, so the boundary is allowed and every other module is refused by the guard.

## Debt

`GEN-TS-002` is partially applied. `src/channel.ts` exposes an Effect surface with a tagged `ChannelError`, and `asPromiseChannel` is the single adapter used by the MCP server, CLI, and tests. The owner/proxy internals and the bridge request lifecycle are still promise-based. Exit condition: move the bridge pending requests, timers, and heartbeat to `Scope` and `Deferred`, then delete the promise adapter.

## Ceilings

- Source file: 600 non-blank lines
- Extension file: 600 non-blank lines
- Runtime dependencies: 4

Raise a ceiling in `AGENTS.md` and this file in the same change that needs it.
