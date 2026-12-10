# CLI and tools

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
tabsmith version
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
| `browser_open` | Open one or more URLs in new tabs |
| `browser_group` | Move a tab into the Tabsmith group |
| `browser_snapshot` | Interactive elements (ARIA, shadow DOM, iframes) with refs, state, boxes (`tabIds` for multi-tab) |
| `browser_pointer` | Move, click (`clickCount`), type (`replace`), or observe (`snapshot`, `text`, `screenshot`) |
| `browser_key` | Press named keys or chords (`Enter`, `ArrowDown`, `Meta+A`) |
| `browser_upload` | Attach allow-listed local files to a file input |
| `browser_batch` | Run an ordered sequence of steps in one round trip |
| `browser_fill` | Fill multiple form fields and optionally submit |
| `browser_text` | Read visible page text (`tabIds` for multi-tab; secrets redacted unless `reveal: true`) |
| `browser_copy` | Copy a raw element value/text into a mode `0600` file without leaking it to tool output |
| `browser_navigate` | Navigate an existing tab, settle DOM/network, optionally `waitFor` and `observe` |
| `browser_screenshot` | Capture one or more tabs as PNG (`annotate: true` draws ref badges; `tabIds` for multi-tab) |

## Parallel tabs and focus

- Actions on the same tab run sequentially in a per-tab queue; actions on different tabs run concurrently.
- Each MCP session tracks its own opened tabs. When a session has more than one agent tab, pass `tabId` explicitly so sessions and parallel calls never cross.
- Background tabs receive CDP focus emulation (`Emulation.setFocusEmulationEnabled`), so clicks, typing, `browser_key`, `browser_snapshot`, `browser_text`, `browser_screenshot`, and `browser_copy` all work without switching the active tab.
- Only actions that invoke the real system clipboard (`navigator.clipboard.writeText` / `execCommand("copy")`) need the tab active. Pass `clipboard: true` (`--clipboard`) on `browser_pointer` to serialize under the global clipboard lock and briefly focus the tab, or prefer `browser_copy` to read the element directly into a `0600` file with no clipboard or focus switch.
- Attached debugger sessions detach automatically after 60s of inactivity on a tab so Chrome clears the debugging banner and the service worker can sleep.

A typical loop:

1. `browser_status`
2. `browser_pair` if the extension is not connected
3. `browser_tabs` or `browser_open`
4. `browser_snapshot`
5. `browser_pointer` with a ref
6. `browser_text` or `browser_screenshot` to verify
