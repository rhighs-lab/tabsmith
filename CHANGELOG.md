# Changelog

All notable changes to Tabsmith. Generated from conventional commits with `git cliff -o CHANGELOG.md`.

## [0.4.2] - 2026-12-10

### Fixes

- **extension:** Serialize idle debugger detach with ensureAttached

### Chores

- **release:** Prepare 0.4.2
## [0.4.1] - 2026-12-10

### Fixes

- **ci:** Use macos-15 runner for darwin release artifacts

### Documentation

- **release:** Update changelog for 0.4.1

### Chores

- **release:** Prepare 0.4.1
## [0.4.0] - 2026-12-10

### Features

- Settle pages on DOM/network quiet, add waitFor and cursor:false fast path
- Add observe option and click target/url feedback to pointer and navigate
- Redact secrets from snapshot/text, skip password values, add browser\_copy
- Add browser\_key, browser\_upload, pointer replace-text and clickCount
- Expand snapshot coverage (roles, state, shadow DOM, iframes, scope/filter, annotated shot)
- Add browser\_batch and browser\_fill for multi-step actions
- Add per-tab queue, session-scoped tabs, multi-tab reads, focus emulation, idle detach
- Add browser\_close, auto-close session tabs, background open, and group lock
- Add native JS dialog handling and browser\_dialog tool
- Add browser\_console and browser\_network DevTools telemetry
- Add browser\_scroll, native select support, history navigation, and scoped text

### Fixes

- Make cursor overlay best-effort, drop innerHTML, add extension reload
- Recover from dropped bridge connections, fast reconnect, version status
- Strip Biome ASI semicolons before evaluating injected extension scripts
- **release:** Format release manifests with Biome in release-prepare

### Documentation

- Rewrite README in Superaligned OSS style with client logo strip
- **release:** Update changelog for 0.4.0

### Build and CI

- Adopt Superaligned versioning, release workflow, and OSS repo docs

### Chores

- Release from a local machine and drop the GitHub workflows
- **repo:** Update repository references to rhighs-lab/tabsmith
- Enforce strict Superaligned guidelines, zero comments, and Biome rules
- **release:** Prepare 0.4.0
## [0.4.0-rc.1] - 2026-11-14

### Features

- Standalone tabsmith browser MCP server
- Add click-to-pair approval and branding
- Use Effect for the channel surface
- Serve MCP over streamable HTTP with one session per client
- **cli:** Drive every browser tool from the command line
- Keep the HTTP server alive under launchd
- Package the extension for the Chrome Web Store
- Dithered logo and icons, bfm-style README, semver releases with rcs

### Refactors

- Route ignored cleanup failures through one bestEffort helper

### Documentation

- Center the logo and reshape the README
- Assess Effect and enforce comment rules
- Add a dithered banner to the README

### Build and CI

- Allow manual gate runs

### Chores

- Enforce repository guidelines
- **guards:** Require a CLI command for every MCP tool
- **release:** V0.4.0-rc.1
