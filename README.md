<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.png">
    <img alt="Tabsmith: your agent, in your browser" src="assets/banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  <b>Your agent, in the Chrome you are already signed into.</b><br>
  A local MCP server and Chrome extension that give any agent your real tabs, cookies and sessions.<br>
  No cookie export, no second login, nothing leaves 127.0.0.1.
</p>

<p align="center">
  <a href="docs/quickstart.md">Quickstart</a> ·
  <a href="docs/mcp.md">MCP clients</a> ·
  <a href="docs/cli.md">CLI and tools</a> ·
  <a href="docs/security.md">Security</a> ·
  <a href="docs/development.md">Development</a> ·
  <a href="CHANGELOG.md">Changelog</a>
  <br>
  <a href="https://github.com/superaligned-to/tabsmith/actions/workflows/check.yml"><img alt="Check status" src="https://github.com/superaligned-to/tabsmith/actions/workflows/check.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
</p>

<p align="center">
  <sub>Works with Claude Code, Codex, OpenCode, Cursor and any MCP client, over streamable HTTP or stdio.</sub>
</p>

## Why Tabsmith

- It uses the browser you are in. The extension attaches to your normal profile instead of launching a clean automation browser, so every site you are signed into works.
- You can watch it. Tabs the agent opens join a yellow `Tabsmith` group, and pointer actions draw a visible cursor.
- Input is real. Clicks and typing go through CDP input events, not `element.click()`.
- The surface is small: ten tools for status, pairing, tabs, snapshots, pointer, text, navigation and screenshots. Every tool is also a CLI command.
- One bridge serves the machine. The first process owns it; other MCP clients adopt it instead of fighting for the port.
- It stays local. The bridge and the MCP endpoint bind `127.0.0.1`, the extension origin is pinned, and pairing is a single click on a page your bridge serves.

## Without and with Tabsmith

```text
> Check whether last night's export finished in our admin dashboard and what the log says.

Agent: I can't reach your admin dashboard; it needs your login. Could you paste the export status?
```

```text
> Check whether last night's export finished in our admin dashboard and what the log says.

Agent, in your signed-in Chrome:
- browser_open https://admin.example.com/exports
- browser_snapshot, then browser_pointer --ref e14 --click on the latest run
- browser_text

Agent: The export finished at 02:14 with 3 skipped rows; the log blames a missing currency on three invoices.
```

The tool calls are the real tool surface. The replies are examples. [All tools](docs/cli.md).

## Quickstart

```bash
curl -fsSL https://raw.githubusercontent.com/superaligned-to/tabsmith/main/install.sh | sh
tabsmith service install
claude mcp add --transport http browser http://127.0.0.1:47390/mcp
```

Load the extension from `tabsmith extension-path` with **Load unpacked** in
`chrome://extensions`, then click **Connect to Tabsmith** in its popup. A Chrome
Web Store listing replaces the unpacked step. [Details](docs/quickstart.md),
including the private-repository install and source builds.

MIT licensed. See [LICENSE](LICENSE).
