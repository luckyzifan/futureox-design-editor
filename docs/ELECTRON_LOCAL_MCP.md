# Local Electron Edition: Connecting External AI Clients to Futureox Design MCP

[Chinese (docs/zh)](zh/ELECTRON_LOCAL_MCP.md)

For desktop editor and AI clients running on the **same computer under the same OS user account**. **stdio** is recommended: the client launches the bundled adapter inside the app package and receives the full `design_*` tool catalog allowed by your active grant. No source checkout, npm, or system Node installation is required; the AI client supplies the model.

## First Connection

1. Launch Futureox Design (local Electron edition) and open a regular editable design document. In the system menu, choose **Automation -> MCP Connection & Permissions...** (or choose **Enable Local Automation (Read-only)** / **(Read & Write)** directly for the active document only).
2. Test with read-only first. Select read/write when editing; if the client also needs access to the local document catalog or application preferences, enable **Workspace & Document Library** or **App Preferences** separately, then click Enable and confirm in the native dialog. Document write access never implies those extra scopes.
3. In the same panel, click **Copy stdio client config** (Claude, Kimi, DSH) or **Copy Codex TOML**. The former copies JSON containing `mcpServers.futureox_design`; the latter copies TOML ready for Codex configuration. **Copy connection details** copies raw authorization values rather than a client config snippet.
4. Configure your client using the table below. Absolute paths in the copied snippet come from the running bundle, and paths with spaces need no extra escaping. Keep the editor open and send a prompt such as: **"Use futureox_design to read the current design name and selection, and report the result."**

| Client | How to connect | How to verify |
| --- | --- | --- |
| Claude Code | Save the copied JSON to a private temporary file (e.g., `/absolute/private/futureox.json`) and run `claude --mcp-config /absolute/private/futureox.json`. When merging into an existing personal MCP config, merge only the `futureox_design` entry. | Run `/mcp` in a new session, select the server, and ask it to read the document. [Claude Code MCP docs](https://code.claude.com/docs/en/mcp) |
| Codex Desktop / Codex CLI | Add the **Copy Codex TOML** output to `~/.codex/config.toml` (or `%USERPROFILE%\.codex\config.toml` on Windows). Replace any existing table of the same name and its `.env` subtable instead of duplicating it. Reload MCP or start a new session. | Run `codex mcp list` to verify registration, then test with `/mcp` or the read prompt above (listing config alone does not prove connectivity). [OpenAI Codex MCP docs](https://developers.openai.com/codex/mcp/) |
| Kimi Code CLI 2.x | Merge the JSON entry into `~/.kimi-code/mcp.json`, or enter the exact `command`, `args`, and `env` via `/mcp-config` in the TUI. Do not set a remote `environment_id`. | Start a new session, run `/mcp`, and read the document. [Kimi Code CLI MCP docs](https://www.kimi.com/code/docs/kimi-code-cli/customization/mcp.html) |
| Legacy Kimi CLI 1.x (command may be `kimi-cli`) | Use `--mcp-config-file` for interactive sessions. For connection checks, save the copied JSON as `mcp.json` inside a private temp directory. Kimi CLI 1.47.0 stdio entries require `"keep_alive": false` so discovery and calls establish separate sessions. | Run `KIMI_SHARE_DIR=/absolute/private/futureox-qa kimi-cli mcp test futureox_design` to connect and list tools using that temp config. [Legacy Kimi CLI MCP docs](https://moonshotai.github.io/kimi-cli/en/reference/kimi-mcp.html) |
| DeepSeek Harness (DSH) | Register `@deepseek-ai/dsh-mcp-client` in an active profile / Cordis scope using the field mapping below (one plugin entry per server). | Reload the profile and look for `mcp__futureox_design__design_document_get`. [DSH MCP client README](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md) |

**DSH configuration example.** Extract `command`, `args`, and the **entire `env` map** from `mcpServers.futureox_design` in the copied JSON and substitute the placeholders below. Windows paths can use single quotes in YAML. Use a local profile with the MCP client plugin enabled.

```yaml
- id: mcp-futureox
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: futureox_design
    transport: stdio
    command: '<copied command>'
    args: ['<copied args[0]>']
    env:
      ELECTRON_RUN_AS_NODE: '1'
      FUTUREOX_DESIGN_SOCKET: '<copied socket or named pipe>'
      FUTUREOX_DESIGN_SESSION: '<copied session ID>'
      FUTUREOX_DESIGN_BRIDGE_TOKEN: '<session token>'
```

Copied configurations are for private local use only. Store them in private files (`chmod 600` on macOS/Linux) and never paste temporary tokens into model chats, CLI arguments, or git repositories. Alongside the three `FUTUREOX_DESIGN_*` variables and `ELECTRON_RUN_AS_NODE`, the copied `env` may include launch variables such as `HOME`, `PATH`, and `TMPDIR`; preserve the entire `env` object because some clients replace the child process environment wholesale. If you prefer not to store the token in Codex config, forward the three `FUTUREOX_DESIGN_*` environment variables via `env_vars` while keeping `ELECTRON_RUN_AS_NODE = "1"` and the launch variables on the MCP subprocess only. Never set `ELECTRON_RUN_AS_NODE` globally for the desktop app or your shell.

## Verifying Read, Write, and Revocation

- **Read-only**: Call `design_document_get` and `design_selection_get` on the active document. Treat the client's `tools/list` output as the authoritative catalog.
- **Read/write**: Have the client read `documentId`, `session`, and `revision`, then create a named rectangle passing that `expectedRevision`. Inspect the rendered output via `design_preview_capture` (CPU-rendered design pixels, not the desktop window chrome) and revert with `design_history_undo`.
- **Revocation**: Choose **Automation -> Disable Local Automation**. Existing connections immediately lose access to edit, read the document, or fetch server-cached export resources (bytes already delivered to the client cannot be recalled). After switching documents or re-enabling automation, copy the new grant and reconnect.

## Figma-Compatible Facade & Loopback HTTP

For clients expecting compatibility tools such as `get_metadata`, `get_design_context`, or `get_screenshot`, choose **Copy Figma-compatible stdio config** in the MCP Connection & Permissions panel. The `futureox_design_figma` entry launches the bundled `figma-cli.mjs`. `use_figma` is exposed only when edit permission is granted, and opening saved documents also requires workspace write permission.

HTTP clients can copy the verbatim `figmaMcp.url` from **Copy connection details** and pass `Authorization: Bearer <session token>` on every request. The loopback listener responds to MCP `POST` requests with JSON and returns `405` for `GET` event streams. It serves one HTTP client session at a time; multiple clients can each use independent stdio connections. See [Figma-compatible MCP facade](FIGMA_MCP_FACADE.md).

## Managing Shared Styles & Variable Bindings

The full `design_*` catalog includes `design_style_list`, `design_style_get`, `design_style_create`, `design_style_update`, `design_style_delete`, `design_style_apply`, `design_style_unapply`, and `design_style_bindVariable` / `design_style_unbindVariable`. These cover local paint, text, effect, and layout-grid shared styles. Layout-grid styles bind frames via `styleRefs.layoutGrids` (`style.apply` with `field: "layoutGrids"`), removing any mutually exclusive single `layoutGrid`. Style-level variable bindings validate kernel paths and variable types, and deleting a variable still referenced by a style is rejected. Group multi-step style edits inside `design_batch_apply` for a single undo step. In the Figma-compatible facade, `get_variable_defs` expands active variable bindings on referenced shared styles; team/cloud library styles and Figma style-key imports remain unavailable.

## Locating Layers by World Region

Use `design_node_find` with `params.regions`, supplying 1–32 world-coordinate rectangles. Layers intersecting any region are returned once even when regions overlap. Zero-width / zero-height rectangles perform point hits. Intersection uses the same world bounding boxes as `node.get` (including ancestor transforms); shadow spread, clipping, and occlusion are outside the bounding-box hit rule.

```json
{
  "name": "design_node_find",
  "arguments": {
    "params": {
      "regions": [{"x": 0, "y": 0, "width": 480, "height": 320}],
      "visible": true,
      "locked": false,
      "limit": 50
    }
  }
}
```

Pass the returned IDs to `design_batch_apply` for multi-target edits, then re-read the document revision before exporting.

## Exporting FD, Sketch, and FIG From One Revision

Use `design_document_exportFiles` in the full `design_*` catalog (a read-only operation with its own grant scope). After editing, call `design_document_get` to obtain the latest `documentId`, `session`, and `revision`, then request one to three unique formats:

```json
{
  "name": "design_document_exportFiles",
  "arguments": {
    "documentId": "replace-with-current-document-id",
    "session": 3,
    "expectedRevision": 14,
    "params": { "formats": ["fd", "sketch", "fig"] }
  }
}
```

The desktop file worker encodes all requested formats from the same committed snapshot. Match `files[].field` to `resources[].field`, read each payload via `resources/read`, and save using the suggested filename (if `$metadata` is present, read it first for the full manifest). The tool accepts no filesystem paths and never dumps raw file bytes into model text. Save resources before the session ends or cache eviction occurs.

`fd` is the native FXDK v2 format. `sketch` and `fig` are editable compatibility exports—inspect per-file `warnings` for font, gradient, and preset differences. If any requested format is rejected, the revision changes mid-flight, or total payload exceeds the 32 MiB transport budget, no files are published. Unsupported FIG features are never silently baked or dropped; request `["fd"]` when only the native source is needed.

## Bundled Paths & Troubleshooting

| Symptom | Resolution |
| --- | --- |
| Client only sees `get_metadata` etc. | You configured the Figma-compatible facade. Use **Copy stdio client config** for the full `design_*` catalog. |
| A second editor window opens or handshake hangs | Check that `ELECTRON_RUN_AS_NODE=1` is set on the MCP **subprocess** and that `command` and `args` are separate. Alternatively, point `command` to a local Node 22+ binary, drop `ELECTRON_RUN_AS_NODE`, and keep the script path plus the three `FUTUREOX_DESIGN_*` variables. |
| Connection refused, stale resource, or permission denied | Verify the editor and client run on the same host and OS account and the active document has not changed. Re-enable the needed scope and replace the entire session config; after a write timeout, re-read the revision before deciding whether to retry. |
| Browser view, native Sketch source preview, or large-document source view | Browser views do not host MCP; open a standard editable document in the Electron desktop app. |
| Command not found after moving the app bundle | Launch the app from its new location and copy a fresh config. Bundled resources live under `.app/Contents/Resources/design-mcp/` on macOS and `resources/design-mcp/` on Windows/Linux, with this guide staged as `design-mcp/README.md`. Symlinked script paths are supported; the adapter resolves symlinks when detecting its entrypoint. |

Developers can run `bun run package:local` in `frontend/design-desktop` to build a host release bundle, verify staged adapter files, launch both stdio entrypoints through bundled Electron, test loopback HTTP, read resources, and verify revocation. Local automation stays disabled by default and never modifies external client configs. Cross-platform bundles must be built and verified on their target OS.

## Historical v0.0.0.1 Release Bundle Retests

On 2026-11-18, the published `v0.0.0.1` macOS arm64 DMG (SHA-256 `730207741e9edcfa73716d1a04c327423414d37afffeaf06001864fa0ecb5aec`, source commit `58f0d7542fb7e7bfcc4ab48fecf82b96727b7ea0`; see [v0.0.0.1 release notes](https://github.com/luckyzifan/futureox-design-editor/releases/tag/v0.0.0.1)) was tested in an isolated directory with temporary stdio configs:

| Client | Observed Result |
| --- | --- |
| Codex CLI 0.167.0-alpha.4.1 | Connected via temporary App Server session. Document/selection read, rectangle creation, PNG resource read, undo, and post-revocation denial of document and PNG requests all passed. |
| Kimi CLI 1.47.0 | `mcp test` completed handshake and listed 136 tools under read/write grant. Read, edit, PNG read, undo, and post-revocation rejection passed. |
| Claude Code 2.1.83 | `mcp get` and non-interactive init showed connected; synthetic document run stopped at model auth, leaving edit/screenshot/undo unverified. |
| Kimi Code 2.5.2 | ACP init succeeded; isolated session creation returned `-32000` before MCP handshake. |
| DSH | No launchable client binary installed on that host. |

On 2026-11-29 (cloud Linux VM), the `v0.0.0.1` deb passed bundled stdio read, edit, screenshot, undo, and post-revocation checks; external clients (Claude Code, Codex, Kimi, DSH) were absent (`NOT_RUN`), and DMG/ZIP were not run.

On 2026-11-30 (Ubuntu 24.04 x64), the same deb was retested with locally installed clients: Claude Code 2.1.332 passed `mcp get` handshake (other 5 steps `NOT_RUN`); Codex CLI 0.172.0 and Kimi CLI 1.47.0 passed handshake/read/edit/post-revocation denial, failed screenshot, and left undo `NOT_RUN`; Kimi Code CLI 2.8.1 and DeepSeek Harness 0.2.2-rc.5 did not complete the 6-step run.

### 2026-12-02 Five Real Clients Against Published macOS Bundle

Installed from the `v0.0.0.1` DMG on macOS arm64 (`app.asar` SHA-256 `14e71949269184e4ae92422062e2301bd66f06523ffa6773da3b2bd7ae8b4555`). Each client received a fresh isolated grant and exercised read, create rectangle, screenshot, undo, and post-revocation denial:

| Client | Execution Path | Screenshot & Revocation Observations |
| --- | --- | --- |
| Claude Code 2.1.304 | `claude --print` | Received PNG. Resource read saved byte-identical PNG to a private file before revocation; reading the URI after revocation was denied. |
| Codex CLI 0.171.0-alpha.13.2 | Native `codex app-server` tool calls + `mcpServer/resource/read` | Same session read the matching PNG resource before revocation and was denied afterward. |
| Kimi CLI 1.47.0 | `kimi-cli --print` with `keep_alive = false` | Received raw PNG; post-revocation tool calls were denied. Session exposed no separate remote-URI resource reader. |
| Kimi Code CLI 2.6.1 | `kimi --prompt` | Received raw PNG; post-revocation tool calls were denied. Session exposed no separate remote-URI resource reader. |
| DeepSeek Harness 0.2.2-rc.5 | `dsh --profile headless` + official MCP plugin | Delivered screenshot to model as same-dimension WebP. Resource tool read original PNG MIME and byte length before revocation and rejected the URI afterward. |

Aside from model-free Codex execution, the harness ran a local Messages stub with deterministic tool selection to eliminate cloud model/credential dependence while all MCP calls originated from the real client binaries. The 12x12 PNG delivered by Claude and both Kimi clients matched the observer connection's 514-byte PNG (`e8a03554e3ec0c4563a8399e9e4d465af845de93b2123c2f2ccb90b957e9c5c6`).

Re-run from the repository root when clients are on `PATH` (using `session.json` from `release-desktop-session.mjs` to pin executable and ASAR identity):

```sh
node frontend/design-desktop/test/packaged-local-mcp.mjs "/absolute/path/to/installed/executable" \
  --installed-session="/absolute/path/to/session.json" \
  --live-clients --clients --client-sessions=claude,codex,kimi-cli,kimi-code,dsh
```

The older `v0.0.0.1` bundle's HTTP init still lacked a session ID, remote URI checks on Kimi clients and Windows/Linux 5-client runs remained pending, and `externalClientAcceptance` remained `false`.

### 2026-12-24 Host Retest of v0.0.0.1 DMG

On the macOS 15.5 arm64 verification host with only the published unsigned/unnotarized `v0.0.0.1` DMG (source `58f0d754`, predating current `main`) and Claude Code `2.1.86` on `PATH` (`codex` broken symlink; `kimi-cli`, `kimi`, `dsh` absent), `release-desktop-session.mjs` completed the 12-step desktop flow in an isolated install prefix with `signature.status: failed` and `releaseAcceptance: not_closed`. Subsequent `packaged-local-mcp.mjs --installed-session=<session.json> --live-clients --clients --client-sessions=claude`:

- Claude Code: passed `claude mcp get`, read, and edit; failed screenshot evidence (`resourceDelivery: uri-text-only`), leaving undo and revocation `not_run`.
- Codex, Kimi CLI 1.x, Kimi Code CLI 2.x, DeepSeek Harness: explicitly recorded as `missing_environment`.
- Legacy bundle Figma HTTP init still lacked `Mcp-Session-Id`; `externalClientAcceptance` remained `false`.

Full commands, hashes, and per-client logs are archived in [INSTALLED_PACKAGE_MCP_ACCEPTANCE_20261224.zh-CN.md](zh/verification/INSTALLED_PACKAGE_MCP_ACCEPTANCE_20261224.zh-CN.md). The harness also fixed misclassifying native Kimi Code CLI 2.x binaries as Python-launcher Kimi CLI 1.x and ensures missing clients never borrow results from other clients.
