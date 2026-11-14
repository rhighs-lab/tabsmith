<p align="center">
  <img src="assets/banner.png" alt="Tabsmith" width="640" height="320">
</p>

<p align="center">
  <a href="https://github.com/superaligned-to/tabsmith/actions/workflows/check.yml"><img src="https://github.com/superaligned-to/tabsmith/actions/workflows/check.yml/badge.svg" alt="Check status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0a0a0a.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/runtime-Bun%201.4.2-0a0a0a.svg" alt="Bun 1.4.2">
  <img src="https://img.shields.io/badge/browser-Chrome%20116%2B-0a0a0a.svg" alt="Chrome 116 or newer">
</p>

<h1 align="center">Your agent, in your browser.</h1>

<p align="center"><strong>Drive the Chrome you are already signed into.</strong></p>

Tabsmith is a local MCP server and Chrome extension that give any agent control
of your real browser: your tabs, your cookies, your sessions. It attaches to the
profile you already use instead of launching a clean automation browser.

No cookie export. No second login. No separate browser to keep in sync.

It speaks MCP over stdio, so OpenCode, Claude Code, Cursor, Codex and any other
MCP client can use it. Everything stays on `127.0.0.1`.

[Install](#install) · [Pairing](#pairing) · [MCP setup](#mcp-setup) · [CLI](#cli) · [Tools](#tools) · [How it works](#how-it-works) · [Security](#security) · [Guidelines](docs/guidelines.md)

> **Are you an AI agent?** Read [AGENTS.md](AGENTS.md), then run `bun run check`
> before calling a change done.

## What it does

**Uses the browser you are in.** The extension runs beside your normal Chrome
profile. The tabs it opens join a yellow `Tabsmith` group, so you can see what
the agent is doing.

**Real input events.** Clicks and typing go through CDP input events, not
`element.click()`. Pointer operations draw a visible cursor on the page.

**A small, predictable tool surface.** Status, pairing, tabs, open, group,
snapshot, pointer, text, navigate, screenshot. Nothing hidden behind a second
agent runtime.

**One bridge per machine.** The first process to bind owns the bridge. Other
local MCP clients adopt it and forward requests through a loopback control RPC.

**Loopback and token auth.** The bridge never binds a public interface. The
extension proves itself once, then reconnects with a durable token.

## Install

```bash
cd ~/repos/tabsmith
./scripts/install.sh
```

The script installs dependencies, compiles a standalone binary, and symlinks it
to `~/.local/bin/tabsmith`.

If you would rather run the source:

```bash
bun run src/cli.ts --help
```

Load the extension:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Pick `~/repos/tabsmith/extension`

The extension ID is pinned by the manifest key:
`moobnapcoklddmjmhbgpmpibpmjfimdd`.

### Chrome Web Store package

```bash
bun run pack:extension
```

This writes `dist/tabsmith-browser-bridge-<version>.zip` from `extension/`
without the manifest `key`; the store signs the item with its own key. Bump
`version` in `extension/manifest.json` before each upload.

After the first upload, open the item's **Package** tab, click **View public
key**, and put the key body in the manifest `key`. Unpacked and store builds then
share the store's ID; set `EXTENSION_ID` in `src/config.ts` to it so the bridge
keeps one pinned origin.

## Pairing

Open the extension popup and click **Connect to Tabsmith**. A local approval
page opens. Click **Allow Tabsmith**, and the extension stores a durable token.

There is no code to type. The click is the approval. The page is served by your
local bridge, not by a website, and the request is bound to the extension that
asked for it.

For terminals and headless setups, the code flow still exists:

```bash
tabsmith pair
```

Check the bridge:

```bash
tabsmith status
```

## MCP setup

`tabsmith mcp` serves MCP over HTTP at `http://127.0.0.1:47390/mcp`, using the
streamable HTTP transport with one session per client. It binds loopback only,
and every local client connects to that URL.

### Keep it running

Let launchd own the process instead of backgrounding it in a shell:

```bash
tabsmith service install    # writes the LaunchAgent plist and boots the server
tabsmith service status
tabsmith service stop       # unload (the plist stays)
tabsmith service uninstall  # unload and remove the plist
```

The service restarts the server when it exits and runs it at login. The plist
points at `~/.local/bin/tabsmith`, so reinstall after moving the checkout, and
`TABSMITH_*` environment overrides set at install time are baked into the plist.
Logs land in `~/Library/Logs/tabsmith.{stdout,stderr}.log`.

### Point a client at it

`tabsmith mcp --stdio` (or `tabsmith stdio`) serves the same tools over stdio
for clients that launch the process themselves.

### OpenCode V2

```bash
opencode mcp add browser --url http://127.0.0.1:47390/mcp
opencode mcp list
```

Or in `opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "browser": {
        "type": "remote",
        "url": "http://127.0.0.1:47390/mcp"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add --transport http browser http://127.0.0.1:47390/mcp
```

### Generic MCP JSON

```json
{
  "mcpServers": {
    "browser": {
      "type": "http",
      "url": "http://127.0.0.1:47390/mcp"
    }
  }
}
```

### stdio clients

```bash
claude mcp add browser -- tabsmith mcp --stdio
```

```json
{
  "mcpServers": {
    "browser": {
      "command": "tabsmith",
      "args": ["mcp", "--stdio"]
    }
  }
}
```

`TABSMITH_MCP_PORT` and `TABSMITH_MCP_PATH` move the HTTP endpoint. It uses the
same bridge as every other local process, so an HTTP server and a stdio server
on the same machine share one extension connection.

### Standalone binary

```bash
bun run build
./dist/tabsmith mcp
```

## CLI

Every MCP tool is also a CLI command, so you can drive the browser with no agent
in the loop. Commands proxy to whichever process owns the bridge.

```bash
tabsmith status
tabsmith tabs
tabsmith open https://example.com
tabsmith snapshot                  # elements with refs: e1, e2, ...
tabsmith pointer --ref e3 --click
tabsmith pointer --ref e5 --text "hello"
tabsmith text
tabsmith navigate https://example.com --tab 123
tabsmith screenshot --out shot.png
```

`--json` prints the tool result metadata and content as JSON. Commands exit `1`
on failure and print the error to stderr. `tabsmith screenshot --out -` writes
the PNG to stdout.

## Tools

| Tool | Purpose |
| --- | --- |
| `browser_status` | Bridge and extension state, recent activity |
| `browser_pair` | Generate a one-time pairing code |
| `browser_tabs` | List tabs with ids, titles, groups, and the active tab |
| `browser_open` | Open a URL in a new tab |
| `browser_group` | Move a tab into the Tabsmith group |
| `browser_snapshot` | Interactive elements with stable refs (`e1`, `e2`, ...) |
| `browser_pointer` | Move, click, or type using a ref, selector, or coordinates |
| `browser_text` | Read visible page text, capped at 6000 characters |
| `browser_navigate` | Navigate an existing tab and wait for load |
| `browser_screenshot` | Capture the tab as a PNG |

A typical loop:

1. `browser_status`
2. `browser_pair` if the extension is not connected
3. `browser_tabs` or `browser_open`
4. `browser_snapshot`
5. `browser_pointer` with a ref
6. `browser_text` or `browser_screenshot` to verify

## How it works

```mermaid
flowchart LR
  A[MCP client] -->|stdio| B[tabsmith]
  B -->|WebSocket + token| C[Tabsmith Browser Bridge]
  C -->|chrome.debugger / CDP| D[Your Chrome profile]
```

The bridge is shared per machine. It writes an owner record with a control
token, so other local clients can adopt the same bridge instead of fighting for
the port. If the owner goes away, the next caller takes over.

## Security

- The bridge binds `127.0.0.1` only.
- The MCP HTTP endpoint binds `127.0.0.1` only and carries no separate token. Any
  process running as you can call it, same as the CLI.
- The WebSocket upgrade requires the exact `chrome-extension://<id>` origin.
- Pairing uses a random token in the first message, compared in constant time.
- The owner record and token store are written with mode `0600`.
- The extension popup has a kill switch that disconnects and detaches all tabs.

Same-user malware can still read the token file. This is not a sandbox. Connect
only the browser profile you are willing to expose to the agent, and disconnect
when you are done.

## Development

```bash
bun run check
```

One gate: Biome, the strict TypeScript check, the structural guards, and the
tests.

```bash
bun run e2e:chrome
```

The acceptance run loads the extension into a throwaway Chrome profile, pairs,
opens a tab, snapshots it, moves the pointer, and reads the page text.

The repository follows the Superaligned guideline catalog. The scopes, allowlist,
ceilings, and current debt are in [docs/guidelines.md](docs/guidelines.md).

## Status

M2 of the standalone port. Implemented: pairing, auth, heartbeat, reconnect,
tab listing/opening/grouping, snapshots, pointer/click/type, text, navigation,
screenshots, shared owner/proxy behavior, MCP over streamable HTTP, and a CLI
for every tool.

Not yet implemented: per-origin consent prompts, allowlists, upload/download
restrictions, network and console tools, and a published Chrome Web Store listing.
