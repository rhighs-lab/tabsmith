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
