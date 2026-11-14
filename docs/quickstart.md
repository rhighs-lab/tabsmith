# Quickstart

## Install

From a release:

```bash
curl -fsSL https://raw.githubusercontent.com/superaligned-to/tabsmith/main/install.sh | sh
```

While the repository is private, fetch the script with a logged-in `gh`, which the
script also uses for the download:

```bash
gh api repos/superaligned-to/tabsmith/contents/install.sh -H "Accept: application/vnd.github.raw" | sh
```

The script verifies the archive against `SHA256SUMS`, installs the binary to
`~/.local/bin/tabsmith` and the unpacked extension to
`~/.local/share/tabsmith/extension`. `releases/latest` skips prereleases, so set
`TABSMITH_VERSION=v0.4.0-rc.1` (or any tag) to install a release candidate.
`TABSMITH_INSTALL_DIR` and `TABSMITH_DATA_DIR` move the two destinations.

From source:

```bash
git clone git@github.com:superaligned-to/tabsmith.git && cd tabsmith
./scripts/install.sh
```

This compiles the binary, symlinks it to `~/.local/bin/tabsmith`, and links the
checkout's `extension/` into the data directory. `bun run src/cli.ts --help`
runs the source directly.

## Load the extension

Until the Chrome Web Store listing is live:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Pick the directory `tabsmith extension-path` prints

The extension ID is pinned by the manifest key: `moobnapcoklddmjmhbgpmpibpmjfimdd`.

## Pair

Open the extension popup and click **Connect to Tabsmith**. A local approval
page opens. Click **Allow Tabsmith**, and the extension stores a durable token.

There is no code to type. The click is the approval. The page is served by your
local bridge, not by a website, and the request is bound to the extension that
asked for it.

For terminals and headless setups, the code flow still exists:

```bash
tabsmith pair
```

Check the bridge:

```bash
tabsmith status
```

## Keep it running

Let launchd own the process instead of backgrounding it in a shell:

```bash
tabsmith service install    # writes the LaunchAgent plist and boots the server
tabsmith service status
tabsmith service stop       # unload (the plist stays)
tabsmith service uninstall  # unload and remove the plist
```

The service restarts the server when it exits and runs it at login. The plist
points at `~/.local/bin/tabsmith`, so reinstall after moving the checkout, and
`TABSMITH_*` environment overrides set at install time are baked into the plist.
Logs land in `~/Library/Logs/tabsmith.{stdout,stderr}.log`.

Then [point a client at it](mcp.md).
