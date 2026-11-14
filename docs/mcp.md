# MCP clients

`tabsmith mcp` serves MCP over HTTP at `http://127.0.0.1:47390/mcp`, using the
streamable HTTP transport with one session per client. It binds loopback only,
and every local client connects to that URL. `tabsmith service install` keeps it
running; see [Quickstart](quickstart.md#keep-it-running).

## Claude Code

```bash
claude mcp add --transport http browser http://127.0.0.1:47390/mcp
```

## OpenCode V2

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

## Generic MCP JSON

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

## stdio clients

`tabsmith mcp --stdio` (or `tabsmith stdio`) serves the same tools over stdio
for clients that launch the process themselves.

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
