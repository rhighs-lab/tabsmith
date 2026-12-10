# CLI and tools

Every MCP tool is also a CLI command, so you can drive the browser with no agent
in the loop. Commands proxy to whichever process owns the bridge.

```bash
tabsmith status
tabsmith tabs
tabsmith open https://example.com
tabsmith snapshot
tabsmith pointer --ref e3 --click --observe snapshot
tabsmith pointer --ref e5 --text "hello" --replace
tabsmith scroll down --amount 600
tabsmith dialog --accept
tabsmith console --level error
tabsmith network --failed --type Fetch,XHR
tabsmith text --selector main
tabsmith navigate https://example.com --tab 123
tabsmith navigate --back --tab 123
tabsmith screenshot --annotate --out shot.png
tabsmith close --tab 123
tabsmith version
```

`--json` prints the tool result metadata and content as JSON. Commands exit `1`
on failure and print the error to stderr. `tabsmith screenshot --out -` writes
the PNG to stdout, and `tabsmith copy --ref e1 --out -` writes the raw element
value to stdout.

## Tools

| Tool | CLI command | Purpose |
| --- | --- | --- |
| `browser_status` | `status` | Bridge and extension state, loaded vs on-disk version, recent activity |
| `browser_pair` | `pair` | Generate a one-time pairing code |
| `browser_tabs` | `tabs` | List tabs with ids, titles, groups, active marker, and `[yours]`/`[agent]` ownership tags |
| `browser_open` | `open` | Open one or more URLs in background agent tabs (`active`, `keepOpen`) |
| `browser_close` | `close` | Close one tab, several tabs (`tabIds`), or all tabs owned by this session (`all: true`) |
| `browser_group` | `group` | Move an existing tab into the Tabsmith group |
| `browser_snapshot` | `snapshot` | Interactive elements (ARIA, shadow DOM, iframes) with refs, state, boxes (`scope`, `filter`, `limit`, `tabIds`) |
| `browser_pointer` | `pointer` | Move, click (`clickCount`), type (`replace`), select native `<select>` options, handle inline `dialog`, or `observe` |
| `browser_scroll` | `scroll` | Scroll the viewport or a scrollable element (`up`, `down`, `left`, `right`, `top`, `bottom`), or scroll a target `intoView` |
| `browser_key` | `key` | Press named keys or chords (`Enter`, `ArrowDown`, `Meta+A`) with optional inline `dialog` |
| `browser_dialog` | `dialog` | Inspect, accept, or dismiss an open JS `alert`/`confirm`/`prompt`/`beforeunload` dialog, or set a per-tab auto-handle `policy` |
| `browser_console` | `console` | Read buffered console logs and uncaught exceptions (`level`, `filter`, `limit`, `clear`, `tabIds`) |
| `browser_network` | `network` | Read buffered network requests with status and timing (`failedOnly`, `statusMin`, `type`, `urlFilter`, `limit`, `clear`, `tabIds`) |
| `browser_upload` | `upload` | Attach allow-listed local files to a file input |
| `browser_batch` | `batch` | Run ordered `click`, `type`, `key`, `scroll`, `waitFor`, `navigate`, and `snapshot` steps in one round trip |
| `browser_fill` | `fill` | Fill multiple form fields (including native `<select>`) and optionally submit |
| `browser_text` | `text` | Read visible page text (`selector`, `maxChars`, `tabIds`; secrets redacted unless `reveal: true`) |
| `browser_copy` | `copy` | Copy a raw element value/text into a mode `0600` file without leaking it to tool output |
| `browser_navigate` | `navigate` | Load a URL or run history navigation (`back`, `forward`, `reload`), settle, optionally `waitFor`, `dialog`, and `observe` |
| `browser_screenshot` | `screenshot` | Capture one or more tabs as PNG (`annotate: true` draws ref badges; `tabIds` for multi-tab) |

## Tab lifecycle, parallel tabs, and focus

- `browser_open` opens tabs in the background (`active: false`) inside a single yellow `Tabsmith` group per window so agent work never steals your focus or creates duplicate groups.
- Close tabs with `browser_close` when finished. Ephemeral tabs opened by an MCP session also auto-close when that session disconnects or closes (override per tab with `keepOpen: true`, or globally with `TABSMITH_KEEP_TABS=1`).
- Actions on the same tab run sequentially in a per-tab queue; actions on different tabs run concurrently.
- Each MCP session tracks its own opened tabs (persisted across service-worker restarts in `chrome.storage.session`). When a session has more than one agent tab, pass `tabId` explicitly so parallel calls never cross.
- Background tabs receive CDP focus emulation (`Emulation.setFocusEmulationEnabled`), so clicks, typing, `browser_key`, `browser_scroll`, `browser_snapshot`, `browser_text`, `browser_screenshot`, and `browser_copy` all work without switching the active tab.
- Only actions that invoke the real system clipboard (`navigator.clipboard.writeText` / `execCommand("copy")`) need the tab active. Pass `clipboard: true` (`--clipboard`) on `browser_pointer` to serialize under the global clipboard lock and briefly focus the tab, or prefer `browser_copy` to read the element directly into a `0600` file with no clipboard or focus switch.
- Native JavaScript dialogs (`alert`, `confirm`, `prompt`, `beforeunload`) never hang actions: pass `dialog: "accept" | "dismiss"` inline, set a tab policy with `browser_dialog`, or let the action return immediately with the pending dialog details and handle it via `browser_dialog`.
- Attached debugger sessions detach automatically after 60s of inactivity on a tab (unless a JS dialog is pending) so Chrome clears the debugging banner and the service worker can sleep.

A typical loop:

1. `browser_status`
2. `browser_pair` if the extension is not connected
3. `browser_open`
4. `browser_snapshot` or `browser_fill` / `browser_batch` with `observe: "snapshot"`
5. `browser_console` / `browser_network` / `browser_text` to verify
6. `browser_close` when done
