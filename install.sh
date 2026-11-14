#!/bin/sh
# Install tabsmith and its unpacked extension from a GitHub release.
#   curl -fsSL https://raw.githubusercontent.com/superaligned-to/tabsmith/main/install.sh | sh
# Env: TABSMITH_VERSION (tag, default latest), TABSMITH_INSTALL_DIR (default ~/.local/bin),
# TABSMITH_DATA_DIR (default ~/.local/share/tabsmith), and GH_TOKEN or GITHUB_TOKEN
# (or a logged-in gh) while the repository is private.
set -eu

repo="${TABSMITH_REPO:-superaligned-to/tabsmith}"
api_base="${TABSMITH_API:-https://api.github.com}"
dir="${TABSMITH_INSTALL_DIR:-$HOME/.local/bin}"
data="${TABSMITH_DATA_DIR:-$HOME/.local/share/tabsmith}"
version="${TABSMITH_VERSION:-latest}"

die() {
  printf 'tabsmith install: %s\n' "$*" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin) os=apple-darwin ;;
  Linux) os=unknown-linux-gnu ;;
  *) die "unsupported OS: $(uname -s)" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=aarch64 ;;
  x86_64 | amd64) arch=x86_64 ;;
  *) die "unsupported architecture: $(uname -m)" ;;
esac
target="$arch-$os"

token="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
if [ -z "$token" ] && command -v gh >/dev/null 2>&1; then
  token="$(gh auth token 2>/dev/null || true)"
fi

fetch() {
  if [ -n "$token" ]; then
    curl -fsSL -H "Authorization: Bearer $token" -H "Accept: $2" -o "$3" "$1"
  else
    curl -fsSL -H "Accept: $2" -o "$3" "$1"
  fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# releases/latest skips prereleases, so an rc needs TABSMITH_VERSION.
if [ "$version" = latest ]; then
  release="$api_base/repos/$repo/releases/latest"
else
  release="$api_base/repos/$repo/releases/tags/$version"
fi
fetch "$release" application/vnd.github+json "$tmp/release.json" ||
  die "cannot read release $version of $repo; while the repository is private, set GH_TOKEN or run gh auth login"

tag="$(tr ',' '\n' <"$tmp/release.json" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)"
[ -n "$tag" ] || die "release $version has no tag"
file="tabsmith-$tag-$target.tar.gz"

asset_url() {
  tr ',' '\n' <"$tmp/release.json" | awk -v want="$1" '
    /"url": *"[^"]*\/releases\/assets\// { u = $0; sub(/.*"url": *"/, "", u); sub(/".*/, "", u) }
    /"name": *"/ { n = $0; sub(/.*"name": *"/, "", n); sub(/".*/, "", n); if (n == want && u != "") { print u; exit } }'
}

url="$(asset_url "$file")"
[ -n "$url" ] || die "release $tag has no build for $target"
sums_url="$(asset_url SHA256SUMS)"
[ -n "$sums_url" ] || die "release $tag has no SHA256SUMS"

printf 'Downloading tabsmith %s for %s\n' "$tag" "$target"
fetch "$url" application/octet-stream "$tmp/$file" || die "download failed: $file"
fetch "$sums_url" application/octet-stream "$tmp/SHA256SUMS" || die "download failed: SHA256SUMS"

want="$(awk -v f="$file" '$2 == f { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$want" ] || die "SHA256SUMS has no entry for $file"
if command -v sha256sum >/dev/null 2>&1; then
  got="$(sha256sum "$tmp/$file" | awk '{ print $1 }')"
else
  got="$(shasum -a 256 "$tmp/$file" | awk '{ print $1 }')"
fi
[ "$got" = "$want" ] || die "checksum mismatch for $file"

tar -xzf "$tmp/$file" -C "$tmp"
mkdir -p "$dir" "$data"
cp "$tmp/tabsmith-$tag-$target/tabsmith" "$dir/tabsmith"
chmod 755 "$dir/tabsmith"
rm -rf "$data/extension"
cp -R "$tmp/tabsmith-$tag-$target/extension" "$data/extension"
printf 'Installed tabsmith %s to %s/tabsmith\n' "$tag" "$dir"
printf 'Installed the extension to %s/extension\n' "$data"

case ":$PATH:" in
  *":$dir:"*) ;;
  *) printf '\n%s is not on your PATH. Add it:\n  export PATH="%s:$PATH"\n' "$dir" "$dir" ;;
esac

cat <<EOF

Next:
  tabsmith service install    # macOS: keep the MCP server running under launchd
  Load the extension: chrome://extensions > Developer mode > Load unpacked > $data/extension
  Pair: extension popup > Connect to Tabsmith > Allow Tabsmith
EOF
