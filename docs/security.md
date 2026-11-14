# How it works and security

```mermaid
flowchart LR
  A[MCP client] -->|HTTP or stdio| B[tabsmith]
  B -->|WebSocket + token| C[Tabsmith Browser Bridge]
  C -->|chrome.debugger / CDP| D[Your Chrome profile]
```

The extension runs beside your normal Chrome profile. The tabs it opens join a
yellow `Tabsmith` group, so you can see what the agent is doing. Clicks and
typing go through CDP input events, not `element.click()`, and pointer
operations draw a visible cursor on the page.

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

## Not yet implemented

Per-origin consent prompts, allowlists, upload and download restrictions, network
and console tools, and a published Chrome Web Store listing.
