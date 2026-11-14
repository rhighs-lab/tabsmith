# Changelog

All notable changes to Tabsmith. Generated from conventional commits with `git cliff -o CHANGELOG.md`.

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

