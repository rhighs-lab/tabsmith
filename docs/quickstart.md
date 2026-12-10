# Quickstart

## Install

Install the latest release on macOS or Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/rhighs-lab/tabsmith/main/install.sh | sh
```

The installer downloads `tabsmith-<target>.tar.gz` and `checksums.txt`, verifies the SHA-256 digest, installs the binary to `~/.local/bin/tabsmith`, and copies the unpacked Chrome extension to `~/.local/share/tabsmith/extension`. Set `TABSMITH_VERSION=vX.Y.Z` to pin a specific tag, or `TABSMITH_INSTALL_DIR` and `TABSMITH_DATA_DIR` to override the destinations.

From source (requires Bun 1.4+):

```bash
git clone https://github.com/rhighs-lab/tabsmith.git && cd tabsmith
./scripts/install.sh
```

This compiles the binary, symlinks `~/.local/bin/tabsmith` to `dist/tabsmith`, and links `extension/` into `~/.local/share/tabsmith/extension`. Run `bun run src/cli.ts --help` to invoke the source checkout directly.

## Load the extension

Until the Chrome Web Store listing is published:

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the directory printed by `tabsmith extension-path`.

The extension ID is pinned by the manifest key: `moobnapcoklddmjmhbgpmpibpmjfimdd`.

## Pair

Open the **Tabsmith Browser Bridge** popup in Chrome and click **Connect to Tabsmith**. A local approval page opens on `127.0.0.1`. Click **Allow Tabsmith** to store a durable pairing token.

For terminals and headless environments, use the pairing code flow:

```bash
tabsmith pair
```

Verify the bridge and extension connection:

```bash
tabsmith status
```

## Keep it running

On macOS, run the local HTTP MCP server under launchd rather than a shell background job:

```bash
tabsmith service install
tabsmith service status
tabsmith service restart
tabsmith service stop
tabsmith service uninstall
```

The LaunchAgent restarts the server automatically and starts it at login. The plist points to `~/.local/bin/tabsmith`, and any `TABSMITH_*` environment variables set at install time are baked into the plist. Logs are written to `~/Library/Logs/tabsmith.{stdout,stderr}.log`.

Next, connect your MCP client: see [MCP clients](mcp.md).
