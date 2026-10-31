# tabsmith

![Tabsmith](assets/logo.png)

A general-purpose MCP server and Chrome extension that let any MCP client drive your real Chrome profile: your tabs, logins, and sessions. It is a standalone port of the browser bridge from Plasma.

Any MCP client can use it: OpenCode, Claude Code, Cursor, Codex, or a custom client.

## What you get

- **Real Chrome, not a clean automation browser.** The extension uses `chrome.debugger` to attach to the tab you are already using. Your cookies and sessions stay where they are.
- **Visible actions.** Opened tabs join a yellow `Tabsmith` tab group, and pointer operations draw a visible cursor on the page.
- **Real input events.** Clicks and typing use CDP input events, not `element.click()`.
- **Loopback bridge.** The server listens on `127.0.0.1:47389`. The extension authenticates with a durable token issued during pairing.
- **One bridge per machine.** Multiple MCP clients share the same bridge through an owner record under `~/.local/share/tabsmith`.

## Requirements

- Bun 1.4.2 or newer
- Chrome 116 or newer
- An MCP client

## Install

```sh
cd ~/repos/tabsmith
./scripts/install.sh
```

This installs dependencies, compiles a standalone binary into `dist/`, and symlinks it to `~/.local/bin/tabsmith`.

If you prefer not to install it, run the source directly:

```sh
bun run src/cli.ts --help
```

Load the extension in Chrome:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Pick the `extension/` directory in this repo

The extension ID is pinned by the manifest key: `moobnapcoklddmjmhbgpmpibpmjfimdd`.

## Pair

Open the extension popup and click **Connect to Tabsmith**. It opens a local approval page. Click **Allow Tabsmith** and the extension stores a durable token. There is no code to type.

If you are pairing from a terminal or a headless setup, the code flow still works:

```sh
tabsmith pair
```

The agent can also call `browser_pair` to print a code.

Check the state:

```sh
tabsmith status
```

## Check

```sh
bun run check
```

This runs Biome, the strict type check, the structural guards, and the tests. The real-Chrome acceptance run is separate:

```sh
bun run e2e:chrome
```

The repository follows the Superaligned guideline catalog. See [docs/guidelines.md](docs/guidelines.md) and [AGENTS.md](AGENTS.md).

## MCP setup

The server speaks MCP over stdio. Point your client at the CLI.

### OpenCode V2

```sh
opencode mcp add browser -- bun /Users/rhighs/repos/tabsmith/src/cli.ts mcp
opencode mcp list
```

Or in `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "browser": {
        "type": "local",
        "command": ["bun", "/Users/rhighs/repos/tabsmith/src/cli.ts", "mcp"]
      }
    }
  }
}
```

### Claude Code

```sh
claude mcp add browser -- bun /Users/rhighs/repos/tabsmith/src/cli.ts mcp
```

### Generic MCP JSON

```json
{
  "mcpServers": {
    "browser": {
      "command": "bun",
      "args": ["/Users/rhighs/repos/tabsmith/src/cli.ts", "mcp"]
    }
  }
}
```

### Standalone binary

Build a self-contained executable:

```sh
bun run build
./dist/tabsmith mcp
```

## Tools

| Tool | Purpose |
| --- | --- |
| `browser_status` | Bridge and extension state, recent activity |
| `browser_pair` | Generate a one-time pairing code |
| `browser_tabs` | List tabs with ids, titles, groups, and active tab |
| `browser_open` | Open a URL in a new tab |
| `browser_group` | Move a tab into the Tabsmith group |
| `browser_snapshot` | Interactive elements with stable refs (`e1`, `e2`, ...) |
| `browser_pointer` | Move, click, or type using a ref, selector, or coordinates |
| `browser_text` | Read visible page text, capped at 6000 characters |
| `browser_navigate` | Navigate an existing tab and wait for load |
| `browser_screenshot` | Capture the tab as a PNG |

Typical loop:

1. `browser_status`
2. `browser_pair` if needed
3. `browser_tabs` or `browser_open`
4. `browser_snapshot`
5. `browser_pointer` with a ref
6. `browser_text` or `browser_screenshot` to verify

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `TABSMITH_PORT` | `47389` | Bridge port. `0` picks an ephemeral port for tests. |
| `TABSMITH_DATA_DIR` | `~/.local/share/tabsmith` | State directory |
| `TABSMITH_STATE_FILE` | `<data>/browser-bridge-owner.json` | Owner record override |
| `TABSMITH_STORAGE_FILE` | `<data>/state.json` | Token store override |

The extension always connects to `127.0.0.1:47389` by default. If you change the port, set it in the extension's storage as well, or keep the default.

## Architecture

```
MCP client (stdio)
   |
   v
tabsmith
   |  WebSocket, token auth
   v
Chrome extension (chrome.debugger -> CDP)
   |
   v
Your real Chrome profile
```

The bridge is shared per machine. The first process to bind becomes the owner and writes an owner record with a control token. Other local MCP clients adopt that record and forward requests through a loopback control RPC. If the owner goes away, the next caller takes over.

## Security

- The bridge binds to `127.0.0.1` only.
- The WebSocket upgrade requires the exact `chrome-extension://<id>` origin.
- Authentication uses a random token in the first message, compared in constant time.
- The owner record and token store are written with mode `0600`.
- The extension has a kill switch in the popup that disconnects and detaches all tabs.

Same-user malware can still read the token file. This is not a sandbox. Only connect it to a browser profile you are willing to expose to the agent, and disconnect when you are done.

## Status

This is the M2 port of the Plasma browser plugin. Implemented: pairing, auth, heartbeat, reconnect, tab listing/opening/grouping, snapshots, pointer/click/type, text, navigation, screenshots, and shared owner/proxy behavior.

Not yet implemented: per-origin consent prompts, allowlists, upload/download restrictions, network/console tools, and a packaged Chrome Web Store release.
