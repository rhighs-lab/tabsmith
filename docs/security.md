# How it works and security

```mermaid
flowchart LR
  A[MCP client] -->|HTTP or stdio| B[tabsmith]
  B -->|WebSocket + token| C[Tabsmith Browser Bridge]
  C -->|chrome.debugger / CDP| D[Your Chrome profile]
```

The extension runs beside your normal Chrome profile. The tabs it opens join a
yellow `Tabsmith` group in the background, so you can see what the agent is
doing without losing focus, and ephemeral tabs auto-close when the session ends.
Clicks and typing go through CDP input events, not `element.click()`, and
pointer operations can draw a visible cursor on the page.

The bridge is shared per machine. It writes an owner record with a control
token, so other local clients can adopt the same bridge instead of fighting for
the port. If the owner goes away, the next caller takes over.

## Security

- The bridge binds `127.0.0.1` only.
- The MCP HTTP endpoint binds `127.0.0.1` only and carries no separate token. Any
  process running as you can call it, same as the CLI.
- The WebSocket upgrade requires the exact `chrome-extension://<id>` origin.
- Pairing uses a random token in the first message, compared in constant time
  with `timingSafeEqual`.
- The owner record, token store, and `browser_copy` outputs are written with mode `0600`.
- Password inputs are omitted from snapshots; provider tokens, JWTs, and
  high-entropy secrets are redacted by default across snapshots, page text,
  dialogs, console logs, and network URLs unless `reveal: true` is passed.
- Local file uploads (`browser_upload`) validate every path via `realpath`
  against `TABSMITH_UPLOAD_DIRS` (defaulting to the current working directory).
- The extension popup has **Disconnect** (pauses reconnect and detaches all
  debugger sessions), **Close agent tabs**, and **Forget** (clears pairing token
  and detaches all tabs).

Same-user malware can still read the token file. This is not a sandbox. Connect
only the browser profile you are willing to expose to the agent, and disconnect
when you are done.

## Not yet implemented

Per-origin consent prompts, origin allowlists, download inspection controls, and
a published Chrome Web Store listing.
