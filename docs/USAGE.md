# Using the Desktop App

[Chinese (docs/zh)](zh/USAGE.md)

Build and launch the desktop application using the [quick start](../README.md#quick-start). The app opens into the local workspace by default.

| Task | How to do it |
| --- | --- |
| Open a native document | Choose **Open local design file** from the File menu, or press Cmd/Ctrl+O. `.fd` preserves editable document structure. |
| Import other formats | Choose **Import Sketch / FIG / SVG / PDF**. Review import notices for unsupported features, substitute fonts, and compatibility limits (including structured `unsupported_feature` diagnostics for Figma 2026 Code Layers / Shader Fills, which are never silently flattened or executed). |
| Open large JSON or Sketch files | Choose **Open large JSON / Sketch...** to browse by page and viewport using the source workbench editing and export entry points. |
| Edit and undo | Select layers on the canvas or in the Layers list and adjust properties in the right-hand Inspector. Common commands follow the active shortcut profile. |
| Check saves or recovery | Wait for autosave receipts. Use **Local project directory** to browse workspace files, and **Recover unsaved designs** to inspect available crash-recovery snapshots. |
| Export files | Use **Export design copy (.fd)...** to save a standalone document; **Export image · 1x / 2x / 3x** to pick targets and scales (PNG, JPEG, WebP, TIFF, HEIC, PDF, SVG, Sketch, Figma; supports native Save dialogs and export-to-folder, JPEG quality and matte color, lossless/lossy WebP quality, transparent background toggle with checkerboard preview, slice "export group contents only" and slice background color, plus approximate Flex/Grid HTML/CSS copy and bundle export); **Export frame as PDF...** for PDF output; **Export all assets...** for batch export or saving directly to a folder. Large source workspaces use **Export full file...** within single-artboard edit bounds; selection Sketch and other formats are subject to current session scope. |

Edits to imported files are written to independent working copies. When exchanging files with other tools, check export warnings for format, font, effect, and color differences, and consider keeping a native `.fd` copy alongside. Reopen saved, restored, or exported copies to verify them. See the [local regression flow](testing/LOCAL_REGRESSION_FLOW.md) and [desktop development guide](../frontend/design-desktop/README.md) for local operational checks.

## Optional Capabilities

- **Pure-local boundary (no cloud collaboration / no Web backend)**: This desktop client runs completely offline on local files and a local SQLite workspace. Cloud collaboration, server workspaces, cursor chat, cloud branching/merging, and Web backends are intentionally omitted (maintained separately in `futureox-design-web`). Coordinate parallel edits via independent `.fd` copies or external Git workflows; unsupported branching/merge requests fail closed with `unsupported_feature`.
- **Local MCP**: Enable local automation in the app, authorize the required scope for the session, and configure your external client per the guide. Call `tools/list` to inspect active capabilities, read document identity and revision first, then edit and verify. See [Local MCP setup](ELECTRON_LOCAL_MCP.md) and the [MCP adapter guide](../frontend/design-mcp/README.md).
- **Plugins**: Open a normal editable document, choose **Plugins**, and run the built-in sample or load a compliant folder/archive. Local native CLI plugins use a `.nativeplugin` folder or archive and require a host policy entry authorizing plugin ID, platform, SHA-256 (and optional Ed25519 signature). See the [plugin support matrix](PLUGIN_SUPPORT_MATRIX_20261220.md), [Figma plugin host](FIGMA_PLUGIN_HOST_V1.md), and [Native CLI plugin ABI](NATIVE_PLUGIN_ABI_20261220.md).

For building, running, testing, and packaging from source, see [desktop development](../frontend/design-desktop/README.md#develop-and-test) and [local test commands](../testing/README.md).
