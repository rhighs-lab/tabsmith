# Security policy

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability.

Use GitHub's private vulnerability reporting form:

<https://github.com/rhighs-lab/tabsmith/security/advisories/new>

Include the affected version or commit, reproduction steps, impact, and any suggested mitigation. Please allow time for investigation before publishing details.

## Supported versions

Tabsmith is pre-1.0. Security fixes are applied to the latest code on `main`.

## Local access

The bridge (`127.0.0.1:47389`) and the MCP HTTP endpoint (`127.0.0.1:47390/mcp`) bind loopback only. The WebSocket upgrade requires the exact pinned `chrome-extension://moobnapcoklddmjmhbgpmpibpmjfimdd` origin, and pairing compares the stored random token in constant time with `timingSafeEqual`.

Any process running as your OS user can call the local MCP HTTP endpoint or read `~/.local/share/tabsmith`. Connect only a Chrome profile you are willing to expose to local agents, and use **Disconnect** or **Forget** in the extension popup to revoke access immediately.

## Secret handling

Owner records, pairing tokens, and `browser_copy` output files are written with mode `0600`. Password inputs are omitted from snapshots. Provider tokens, JWTs, PEM keys, and high-entropy secrets are redacted by default in snapshots, page text, dialogs, console logs, and network URLs unless the caller passes `reveal: true`. File uploads (`browser_upload`) validate every path via `realpath` against `TABSMITH_UPLOAD_DIRS` (defaulting to the current working directory).
