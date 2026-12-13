# Blockbase v1 release readiness

This checklist records release evidence for the approved v1 scope: the
repository-owned catalog, CLI, MCP server, provider packages, constrained
preview, themes, metadata, adapters, and supported handoff fixtures.

| Gate | Command/evidence | Status |
| --- | --- | --- |
| Scale benchmark | `pnpm run benchmark` | Requires exact ID median `< 50 ms` and typical text median `< 200 ms` at 10,000 entries. |
| Source/destination matrix | `pnpm run regression:matrix` | Records first-pass success, residual-literal rate, false semantic mappings, destination build pass, and median exchanges. |
| Clean installation | `.github/workflows/clean-install.yml` | macOS/Linux frozen-lockfile install, isolated plugin install/check, build, and test gates. |
| Generated drift | `pnpm run drift:check` | Provider, projection, and theme artifacts are checked against canonical sources. |
| Full regression | `pnpm test` | CLI, skills, MCP, preview-security, and supported handoff fixtures. |
| Extension packaging | `pnpm --filter ./apps/vscode build && pnpm --filter ./apps/vscode exec vsce package --no-dependencies -o blockbase.vsix` | The VSIX holds the manifest, README, LICENSE, icon, screenshots, `dist/main.js` and the built webview, and no sources, source maps, test config or `node_modules`. |
| Release pipeline files | `.github/workflows/release.yml`, `.github/workflows/vscode-release.yml` | Reviewed and linted with `actionlint` and `zizmor`; only a real tag push proves they publish. |

## Explicit boundaries

The following remain unverified and must not be claimed in release notes:

- Windows installation or Windows filesystem behavior.
- Sandboxed deployment beyond constrained preview-policy tests.
- Live Cursor, Claude Code, or Codex model playback; matrix counts are deterministic fixture exchanges.
- Browser playback, viewport rendering, and live visual regression.
- Deferred frameworks or adapters outside the supported React handoff subset.
- Vector search, cloud services, hosted installation, and arbitrary code execution.
- Publishing the five `@blockbase/*` packages through `release.yml`. All five are on npm, published by hand through 0.3.2 (latest 0.3.2, published 2026-11-07), and `@blockbase/cli@0.3.2` carries no provenance attestation. No release has yet been published by the workflow with trusted publishing.
- Live Claude Code marketplace installation. `pnpm run pack:smoke` and `pnpm run release:dry` exercise the tarballs offline, and the root `.claude-plugin/marketplace.json` and generated plugin pass `claude plugin validate`, but nothing has been installed from the real marketplace.

## Publishing

- npm packages are released only by `.github/workflows/release.yml`, on tags `v*.*.*`, using npm trusted publishing.
- The editor extension is released only by `.github/workflows/vscode-release.yml`, on tags `ext-v*.*.*`. It publishes to the VS Code Marketplace and Open VSX, then creates a GitHub Release with the VSIX attached.
- Each tag must equal the version in the manifests it releases, and must be pushed only from a commit whose gates are green.
- A published npm version is immutable. If a release fails after some packages are published, retry with a new patch version rather than republishing the same one.

Record CI URLs and attach generated benchmark/matrix reports to the release
review. A release is not ready when a required gate fails or an unverified
boundary is presented as verified evidence.
