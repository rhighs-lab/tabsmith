#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

bun install
bun run build

bin="$HOME/.local/bin"
mkdir -p "$bin"
ln -sf "$PWD/dist/tabsmith" "$bin/tabsmith"
echo "installed $bin/tabsmith"
echo "make sure $bin is on your PATH"
