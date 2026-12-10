<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.png">
    <img alt="Tabsmith: local MCP server and Chrome extension for your signed-in browser." src="assets/banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  <b>A local MCP server and Chrome extension for your signed-in browser.</b><br>
  Real tabs, cookies, and sessions over Chrome DevTools Protocol, bound to <code>127.0.0.1</code>.
</p>

<p align="center">
  <a href="docs/quickstart.md">Quickstart</a> |
  <a href="docs/cli.md">CLI and tools</a> |
  <a href="docs/mcp.md">MCP clients</a> |
  <a href="docs/security.md">Security</a> |
  <a href="CONTRIBUTING.md">Contributing</a> |
  <a href="RELEASING.md">Releasing</a> |
  <a href="CHANGELOG.md">Changelog</a>
  <br>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-ef6642.svg"></a>
</p>

<p align="center">
  <sub>Works with</sub><br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logos/works-with-dark.svg">
    <img alt="Works with Claude Code, Codex, OpenCode, OpenClaw, OMP, Cursor, Gemini CLI, Copilot CLI, Kiro CLI, Amp, Cline CLI, Devin CLI, and Claude Desktop" src="assets/logos/works-with-light.svg" width="100%">
  </picture>
  <br>
  <sub>Any Streamable HTTP or stdio MCP client, plus a standalone CLI.</sub>
</p>

## Install

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/rhighs-lab/tabsmith/main/install.sh | sh
```

Start the local background service (macOS) and register the MCP server:

```sh
export PATH="$HOME/.local/bin:$PATH"
tabsmith service install
claude mcp add --transport http browser http://127.0.0.1:47390/mcp
```

Load the unpacked extension in Chrome (`chrome://extensions` > **Developer mode** > **Load unpacked**) from the directory printed by `tabsmith extension-path`, open the **Tabsmith Browser Bridge** popup, click **Connect to Tabsmith**, approve on the local page, and confirm with `tabsmith status`.

Building from source requires Bun 1.4+: `git clone https://github.com/rhighs-lab/tabsmith.git && cd tabsmith && ./scripts/install.sh`. See [docs/quickstart.md](docs/quickstart.md) and [docs/mcp.md](docs/mcp.md) for other MCP clients and stdio setups.

## Agent setup prompt

Paste this into any agent with a shell (Claude Code, Codex, OpenCode, OpenClaw, Cursor, Gemini CLI, etc.):

```text
Install and set up Tabsmith so you can drive my signed-in Chrome browser locally:

1. Run `curl -fsSL https://raw.githubusercontent.com/rhighs-lab/tabsmith/main/install.sh | sh` and make sure `~/.local/bin` is on `PATH`.
2. On macOS, run `tabsmith service install` to keep the local HTTP MCP server running under launchd, and connect this harness to `http://127.0.0.1:47390/mcp` (or `tabsmith mcp --stdio` for stdio clients).
3. Run `tabsmith extension-path` and guide me to load that folder unpacked in `chrome://extensions` and click Connect to Tabsmith in the popup.
4. Verify with `tabsmith status` and report the bridge port, extension version, and whether the harness needs a restart.
```

## Features

- **Real browser profile:** Attaches to your existing Chrome profile through `chrome.debugger` so sites you are signed into work with real cookies, sessions, and CDP input events.
- **Background tabs and cleanup:** Opens agent tabs in the background inside a single yellow `Tabsmith` group per window, runs different tabs concurrently with per-tab queues and CDP focus emulation, and closes ephemeral session tabs automatically when a session ends (`keepOpen: true` keeps a tab open).
- **Rich snapshots and batched actions:** Captures interactive elements across ARIA roles, open shadow roots, and same-origin iframes with stable refs (`e1`, `e2`), state flags, bounding boxes, and optional ref-annotated screenshots. `browser_batch` and `browser_fill` run up to 50 steps in one round trip and handle native `<select>` elements directly.
- **Non-hanging JavaScript dialogs:** Intercepts native `alert`, `confirm`, `prompt`, and `beforeunload` dialogs through CDP so actions return immediately with dialog state instead of stalling. Handle dialogs inline (`dialog: "accept"` or `"dismiss"`), inspect and respond with `browser_dialog`, or set a per-tab policy.
- **Console and network telemetry:** Buffers per-tab console messages, uncaught exceptions, and network requests with status codes and timings, queryable with level, status, resource type, and URL filters across one or several tabs.
- **Local-only security and secret redaction:** Binds the bridge (`127.0.0.1:47389`) and MCP HTTP endpoint (`127.0.0.1:47390/mcp`) to loopback only, pins the extension origin, stores tokens and `browser_copy` files with mode `0600`, omits password inputs, redacts provider tokens and high-entropy secrets by default (`reveal: true` opts out), and allowlists local upload paths via `realpath`.

Any process running as your OS user can reach `127.0.0.1:47390/mcp` and read `~/.local/share/tabsmith`. Connect only a Chrome profile you are willing to expose to local agents, and use **Disconnect**, **Close agent tabs**, or **Forget** in the extension popup at any time. See [docs/security.md](docs/security.md).

## Quickstart

```bash
tabsmith status
tabsmith open https://example.com
tabsmith snapshot
tabsmith pointer --ref e1 --click --observe text
tabsmith console --level error
tabsmith network --failed
tabsmith close --all
```

Multi-tab reads and form fills work from both MCP and the CLI:

```bash
tabsmith open https://example.com https://iana.org
tabsmith fill "App Name=Tabsmith" "#country=Germany" --submit "Save" --observe text
tabsmith screenshot --annotate --out shot.png
```

## Cheatsheet

### CLI commands

| Command | Description |
| --- | --- |
| `tabsmith mcp [--stdio]` | Serve MCP over Streamable HTTP on `127.0.0.1:47390/mcp` (or stdio) |
| `tabsmith service <install\|start\|stop\|restart\|uninstall\|status>` | Manage the macOS launchd service |
| `tabsmith status` | Show bridge state, loaded vs on-disk extension version, and recent activity |
| `tabsmith pair` | Print a one-time pairing code for headless or terminal pairing |
| `tabsmith tabs` | List open Chrome tabs with ids, groups, active marker, and `[yours]`/`[agent]` tags |
| `tabsmith open <url...> [--active] [--keep-open]` | Open one or more URLs in background agent tabs |
| `tabsmith close [--tab n \| --tabs n,m \| --all]` | Close one tab, several tabs, or all tabs owned by this session |
| `tabsmith group [--tab n]` | Move an existing tab into the `Tabsmith` tab group |
| `tabsmith snapshot [--scope css] [--filter text] [--limit n]` | List interactive elements with refs, state flags, and bounding boxes |
| `tabsmith pointer (--ref e1 \| --selector css \| --x n --y n)` | Move, click, type, replace text, or select a native `<select>` option |
| `tabsmith scroll [up\|down\|left\|right\|top\|bottom] [--into-view]` | Scroll the viewport or a scrollable element, or scroll a target into view |
| `tabsmith key <chord> [--repeat n]` | Press a named key or modifier chord (`Enter`, `ArrowDown`, `Meta+A`) |
| `tabsmith dialog [--accept \| --dismiss] [--prompt s] [--policy p]` | Inspect or handle an open JS dialog, or set a per-tab auto-handle policy |
| `tabsmith console [--level l] [--filter s] [--clear]` | Read buffered console logs and uncaught exceptions |
| `tabsmith network [--failed] [--status-min n] [--type t] [--url s]` | Read buffered network requests with status codes and timings |
| `tabsmith upload <file...> [--ref e1 \| --selector css]` | Attach allowlisted local files to a file input |
| `tabsmith batch (--steps json \| --file path)` | Execute up to 50 ordered steps in one round trip |
| `tabsmith fill (--fields json \| target=value...) [--submit]` | Fill multiple form fields and optionally submit |
| `tabsmith text [--selector css] [--max-chars n]` | Read visible page text with secrets redacted by default |
| `tabsmith copy (--ref e1 \| --selector css) [--out file\|-]` | Write a raw element value directly to a `0600` file or stdout |
| `tabsmith navigate (<url> \| --back \| --forward \| --reload)` | Load a URL or navigate tab history and wait for the page to settle |
| `tabsmith screenshot [--annotate] [--out file\|-]` | Capture one or more tabs as PNG |
| `tabsmith extension <reload\|path>` | Reload the extension service worker or print its unpacked path |

### MCP tools

| Tool | Description |
| --- | --- |
| `browser_status` | Bridge and extension connection status, loaded vs on-disk version, and recent events |
| `browser_pair` | Generate a one-time pairing code |
| `browser_tabs` | List open Chrome tabs with ownership markers (`[yours]`, `[agent]`) |
| `browser_open` | Open one or more URLs in background agent tabs (`active`, `keepOpen`) |
| `browser_close` | Close one tab, several tabs (`tabIds`), or all tabs owned by the session (`all: true`) |
| `browser_group` | Move an existing tab into the `Tabsmith` tab group |
| `browser_snapshot` | Capture interactive elements across ARIA, open shadow roots, and same-origin iframes (`tabIds` supported) |
| `browser_pointer` | Move, click (`clickCount`), type (`replace`), select native `<select>` options, handle inline `dialog`, or `observe` |
| `browser_scroll` | Scroll the viewport or a scrollable element by direction/amount, or scroll a target `intoView` |
| `browser_key` | Dispatch named keys or modifier chords via CDP with optional inline `dialog` |
| `browser_dialog` | Inspect, accept, or dismiss a JS dialog, or configure a persistent per-tab policy |
| `browser_console` | Read filtered console logs and uncaught exceptions across one or more tabs |
| `browser_network` | Read filtered network requests with status codes and durations across one or more tabs |
| `browser_upload` | Attach allowlisted local files to a file input via CDP `DOM.setFileInputFiles` |
| `browser_batch` | Run ordered `click`, `type`, `key`, `scroll`, `waitFor`, `navigate`, and `snapshot` steps in one call |
| `browser_fill` | Fill multiple form fields (including native `<select>`) and optionally submit |
| `browser_text` | Read visible page text (`selector`, `maxChars`, `tabIds`), redacted by default |
| `browser_copy` | Write a raw element value to a mode `0600` file so secrets stay out of tool output |
| `browser_navigate` | Load a URL or navigate history (`back`, `forward`, `reload`) with settle, `waitFor`, `dialog`, and `observe` |
| `browser_screenshot` | Capture one or more tabs as PNG (`annotate: true` draws snapshot ref badges) |

Full documentation lives in [docs/](docs/quickstart.md): [quickstart](docs/quickstart.md), [CLI and tools](docs/cli.md), [MCP clients](docs/mcp.md), [security](docs/security.md), [development](docs/development.md), [contributing](CONTRIBUTING.md), and [releasing](RELEASING.md).

MIT licensed. See [LICENSE](LICENSE).
