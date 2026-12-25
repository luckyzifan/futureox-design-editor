# Release desktop acceptance for #84 and #85

This checklist is the automatable harness coverage for the two release items
that still require a real signed/notarized artifact:

- [#84](https://github.com/luckyzifan/futureox-design-editor/issues/84) — external
  AI clients against the packaged MCP adapter.
- [#85](https://github.com/luckyzifan/futureox-design-editor/issues/85) — the
  complete desktop flow of the formal release package.

The harnesses below fail closed. A development checkout, `desktop-dev` profile,
a hashed-but-unopened installer, or a `tools/list` from the packaged GUI is not
an acceptance pass. No bridge token is written to a report.

## Prerequisites

- A signed/notarized macOS DMG, Windows ZIP, or Linux DEB built from a known
  commit, plus its `package-verification.json`.
- The original design files, kept read-only outside the extracted package.
- For #84, the client binary and an explicit live-client session:
  `FUTUREOX_MCP_CLIENT_LIVE=1` and `FUTUREOX_DESIGN_BRIDGE_TOKEN` in the
  environment only (never a command-line argument or committed file).

## #85 desktop flow

```bash
# 1) Inventory and notice traceability from the actual package bytes.
node frontend/design-desktop/scripts/release-component-inventory.mjs \
  --release-dir=<absolute/extracted-package> \
  --release-verification=<absolute/package-verification.json> \
  --installer=<absolute/installer> \
  --require-package \
  --write-report=<absolute/inventory.json>

# 2) Installed-package desktop journey. Add --full-gui-journey for the
#    packaged export/re-import, 1x/2x PNG, .fd, .fig, and .sketch checks.
node frontend/design-desktop/scripts/release-desktop-session.mjs \
  --package=<absolute/installer> \
  --verification=<absolute/package-verification.json> \
  --original=<absolute/original.fd> \
  --output=<absolute/empty-output-directory> \
  --full-gui-journey
```

The session writes `session.json` and `host.log`. A report is acceptable only
when all of these are observed, not merely listed:

| # | Step | Evidence required |
| --- | --- | --- |
| 1 | Freeze release package | Installer SHA-256 and platform/arch recorded |
| 2 | Record package hash and platform | Package identity copied into the report |
| 3 | Install | Installer actually installed/extracted; not a source directory |
| 4 | Open | Packaged window reaches the home/workspace catalog |
| 5 | Navigate | Target page/frame is reached through the real UI |
| 6 | Edit | A real edit changes the document and revision |
| 7 | Undo | Undo restores the exact prior node/revision state |
| 8 | Autosave | SQLite workspace save completes |
| 9 | Close/reopen | The saved document reopens with the same node key |
| 10 | Native export | FXDK magic, independent destination, sidecar re-open |
| 11 | Original SHA unchanged | Every provided source file unchanged |
| 12 | Development vs release | Report names the profile, signature, and notarization state |

## #84 external clients

Probe packaged binaries first (still not an acceptance pass):

```bash
node frontend/design-desktop/scripts/mcp-client-acceptance.mjs
```

Exercise the installed clients through the live packaged-MCP harness. Each
client session and the installed-package session record must come from the
same signed artifact; a missing client stays `missing_environment`:

```bash
node frontend/design-desktop/test/packaged-local-mcp.mjs \
  --live-clients --clients \
  --client-sessions=claude,codex,kimi-cli,kimi-code,dsh \
  --installed-session=<absolute/session.json>
node --test frontend/design-mcp/test/external-client-profiles-acceptance.test.mjs
```

Record one row per client and all six steps. A step is `passed` only with
observed output from that installed client; otherwise it stays `not_run` or
`missing_environment`.

| Client | Handshake | Read | Edit | Screenshot | Undo | Revoke rejects old resource |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code |  |  |  |  |  |  |
| Codex |  |  |  |  |  |  |
| Kimi Code CLI |  |  |  |  |  |  |
| Kimi CLI 1.x |  |  |  |  |  |  |
| DeepSeek Harness (DSH) |  |  |  |  |  |  |

The packaged executable and client configuration must come from the installed
package. `verifyExternalClients` never marks a found binary or a GUI
`tools/list` as a client pass.

## Automated coverage in this repository

These tests cover the harness behavior without needing a signed artifact:

```bash
node --test frontend/design-desktop/test/release-acceptance-harness.test.mjs
node --test frontend/design-desktop/test/external-mcp-clients.test.mjs
node --test frontend/design-desktop/test/external-mcp-live.test.mjs
node --test frontend/design-desktop/test/release-acceptance.test.mjs
node --test frontend/design-desktop/test/journey-scratch.test.mjs
node --test frontend/design-desktop/test/staged-release-acceptance.test.mjs
node --test frontend/design-mcp/test/external-client-profiles-acceptance.test.mjs
```

The staged desktop artifacts can be verified without claiming a signed
installer when `frontend/design-desktop/dist` and the platform Electron
distribution are supplied:

```bash
node scripts/verify-staged-release-acceptance.mjs \
  --bundle-dir=<absolute/frontend/design-desktop/dist> \
  --electron-dist=<absolute/electron-dist>
```

That report labels its scope as staged bundle bytes and keeps
`releaseAcceptance: not_closed`; it does not replace the signed-package flow
above.

`release-acceptance-harness.test.mjs` proves that a missing package produces
`releaseAcceptance: not_closed`, every step stays `not_run`, and the process
exits non-zero. `external-mcp-clients.test.mjs` proves missing clients and
non-exercised binaries are not passes and that tokens are redacted.

## Current status on this verification host

The host has the published `v0.0.0.1` macOS arm64 DMG (source commit
`58f0d754`, unsigned/ad-hoc and not notarized) and Claude Code `2.1.86`, but no
usable Codex, Kimi CLI 1.x, Kimi Code CLI 2.x, or DeepSeek Harness binary. A
2026-12-24 run installed the DMG into an isolated prefix and completed the
desktop flow with `releaseAcceptance: not_closed`; the installed-package MCP
session passed handshake/read/edit with Claude Code but failed the screenshot
evidence step (`resourceDelivery: uri-text-only`), leaving undo and revocation
`not_run`. The other four clients are recorded as `missing_environment`. See
[INSTALLED_PACKAGE_MCP_ACCEPTANCE_20261224.zh-CN.md](../zh/verification/INSTALLED_PACKAGE_MCP_ACCEPTANCE_20261224.zh-CN.md).

No signed/notarized current release artifact exists on this host, and the
published v0.0.0.1 package predates the current main commit. Both items remain
open. The committed `release-component-inventory-0.0.0.1-*.json` records are
historical outputs from real packages; they are not evidence for the current
commit and do not close #84, #85, or #88.

The MCP client resolver now classifies Python-launcher Kimi CLI 1.x separately
from native Kimi Code CLI 2.x in both PATH probing and installed-package live
sessions, and `packaged-local-mcp.mjs --installed-session` binds the release
verification source/build fields plus the installed-prefix flags into its
report. Missing clients stay `missing_environment` rather than borrowing
another client's evidence.