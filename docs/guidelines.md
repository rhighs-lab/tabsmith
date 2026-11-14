# Guidelines

This repository applies the Superaligned guideline catalog from `~/repos/guidelines`.

## Enforcement

| Concern | Rule | Check |
| --- | --- | --- |
| Formatting and lint | `GEN-CS-011` | `biome check .` |
| Strict types | `GEN-EP-002` | `tsc --noEmit` with the full strict profile |
| ESM with explicit extensions | `GEN-EP-003` | TypeScript `NodeNext` plus `.ts` specifiers |
| Loopback-only bridge | local invariant | `scripts/guards.ts` |
| MCP stdout reserved | local invariant | `scripts/guards.ts` |
| Schema boundary | `GEN-TS-001` | `scripts/guards.ts` allows zod only in `src/server.ts` |
| Unsafe type patterns | `GEN-TS-003` | `scripts/guards.ts` refuses `any`, forced casts, non-null assertions, empty catches |
| Comments | `GEN-CS-001`, `GEN-CS-002` | `scripts/guards.ts` refuses commented-out code, section banners, and more than 80 comment lines per file, and requires the security rationale comments |
| Numeric ceilings | `GEN-EP-006` | `scripts/guards.ts`: 600 source lines, 600 extension lines, 4 runtime dependencies |
| Surface parity | `GEN-EP-012` | `scripts/guards.ts` requires the full unique tool set and a CLI command for every MCP tool |
| Brand and icons | local invariant | `scripts/guards.ts` |
| Version sync | local invariant | `scripts/guards.ts` keeps `package.json` and the manifest `version`/`version_name` in step |
| Tests | `GEN-CS-013`, `GEN-EP-009` | `bun test` plus `bun run e2e:chrome` against real Chrome |

## Allowlist

`zod` is imported only in `src/server.ts`. The MCP SDK declares tool inputs with zod, so the boundary is allowed and every other module is refused by the guard.

## Debt

`GEN-TS-002` is partially applied. `src/channel.ts` exposes an Effect surface with a tagged `ChannelError`, and `asPromiseChannel` is the single adapter used by the MCP server, CLI, and tests. The owner/proxy internals and the bridge request lifecycle are still promise-based. Exit condition: move the bridge pending requests, timers, and heartbeat to `Scope` and `Deferred`, then delete the promise adapter.

## Ceilings

- Source file: 600 lines
- Extension file: 600 lines
- Runtime dependencies: 4

Raise a ceiling in `AGENTS.md` and this file in the same change that needs it.
