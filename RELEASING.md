# Releasing

Only a maintainer cuts a tag.

## Product

One SemVer product version lives in `package.json` and is mirrored into `extension/manifest.json` (`version` holds the numeric `X.Y.Z` core required by Chrome; `version_name` holds the full SemVer string).

1. Run `bun run release:prepare X.Y.Z`. It checks for a clean working tree, bumps `package.json` and `extension/manifest.json`, and commits `chore(release): prepare X.Y.Z`. It does not tag or push.
2. Generate the changelog for the release tag with `git-cliff --tag vX.Y.Z -o CHANGELOG.md` and commit `docs(release): update changelog for X.Y.Z`.
3. Run `bun run check` and `bun run e2e:chrome` on the release commit.
4. Tag `vX.Y.Z` (`git tag -a vX.Y.Z -m vX.Y.Z`) and push `main` and the tag (`git push origin main && git push origin vX.Y.Z`).
5. `.github/workflows/release.yml` verifies `package.json` and `extension/manifest.json` match the tag via `bun run scripts/release-prepare.ts --check-tag`, builds and smokes `tabsmith` across `darwin-arm64`, `darwin-x64`, `linux-x86_64`, and `linux-aarch64`, packages `tabsmith-browser-bridge-vX.Y.Z.zip`, writes `checksums.txt` and `latest.json`, and publishes the GitHub Release.

For offline or manual publishing from macOS, `bun run publish vX.Y.Z` builds and publishes the same asset set locally.
