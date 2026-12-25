# Plugin Format / API / Platform Support Matrix & Gaps (2026-12-20)

[Chinese (docs/zh)](zh/PLUGIN_SUPPORT_MATRIX_20261220.md)

This matrix fixes the current implementation boundaries so having a plugin host is never mistaken for complete compatibility with every upstream format or API. Executable contracts live in:

- `frontend/design-desktop/src/plugin-package.mjs` (local Figma / Sketch / native plugin loading, grants, policy)
- `frontend/design-desktop/src/native-plugin-host.mjs` (native CLI ABI protocol v1/v2)
- `frontend/design-client/src/plugins/rich-host/coverage.ts` (Figma API coverage)
- `frontend/design-client/src/plugins/rich-host/` (Figma / Sketch QuickJS hosts and tests)
- [FIGMA_PLUGIN_HOST_V1.md](FIGMA_PLUGIN_HOST_V1.md), [NATIVE_PLUGIN_ABI_20261220.md](NATIVE_PLUGIN_ABI_20261220.md)

## 1. Plugin Formats

| Format | Entry / Extension | Supported Today | Explicit Non-Support / Boundaries |
| --- | --- | --- | --- |
| Figma-style local plugin | Folder, `.zip`, `.figma` | `manifest.json` (`api: "1.0.0"`), built JS entry, bounded same-directory TypeScript stripping (`.ts`, non-TSX), UI HTML, menu commands/parameters, declared-domain `fetch`, sandboxed plugin UI window | No npm/webpack runtime bundling; no TSX/JSX, decorators, arbitrary bare imports; parts of the Figma API remain `partial` or `unsupported` (see table below and `coverage.ts`). |
| Sketch-style local plugin | `.sketchplugin` folder or ZIP/`.sketchplugin` archive | `Contents/Sketch/manifest.json`, CocoaScript/JS, `@import` expansion, `sketch`/`sketch/dom`/`sketch/ui`/`sketch/settings`/`sketch/async` compatibility layers, `DataSupplier` (text / bundled raster), `Context.plugin.urlForResourceNamed`, `Contents/Resources` (<=2 MiB total editor-side resources, <=32 images within archive bounds), PDF first-page rasterization, constrained `@skpm/child_process`/`NSTask` bridge, selected `NS*`/`MS*`/`AppController` compatibility shims | Does not implement private `MSDocument`/`MSLayer` full edit objects; does not load native Xcode `.framework`/nib bundles (`print-export` remains unavailable); no automatic editor action/export dispatch; no synthesized file-drop events; unbridged sync `getStringFromUser` returns `unsupported_api`; `NSUserDefaults` is single-run in-memory only; complex selection edits like `print-export`/Paddy still require native host alternatives. |
| Native CLI plugin | `<name>.nativeplugin` folder or ZIP, `schema: "futureox.native-plugin@1"`, `protocol: 1\|2` | Per-`platform-arch` executable inside package; any compiled language (Swift/C#/C++/Rust/Go...) speaking JSON stdin/stdout; host policy SHA-256 + optional Ed25519 signature, permission intersection, timeout/byte caps, no shell, sanitized env, temp dir; protocol v2 adds `document.read`/`write`, `storage`, `network.fetch`, `ui.open`/`post`/`close`, `ui.message` events, and host-owned sandbox wrapper | Process CLI ABI only—never loads `.dylib`/`.dll`/`.so` into Electron main; v2 `document.write` covers a restricted field subset (not the full Figma/Sketch API); storage is local `native-plugin-storage.json`; network goes through the host HTTPS proxy; UI reuses the sandboxed window without UI network grants; kernel sandboxing requires explicit policy `sandbox.command` (macOS `sandbox-exec` tested; Linux/Windows wrappers are host-provided); archives capped at 16 MiB unpacked; Windows requires `.exe`; C# requires self-contained apphost; requires explicit host policy or fails closed. |

## 2. API Consistency

All three formats share the local editor document and transaction channel internally, **not a single unified public plugin API**:

| Capability | Figma-Style | Sketch-Style | Native CLI (v1 / v2) |
| --- | --- | --- | --- |
| Entrypoint | `figma.*` QuickJS + sandboxed UI iframe | `require('sketch')`/CocoaScript + selected ObjC compatibility objects | Isolated native subprocess + JSON stdio protocol |
| Document read/edit | `supported`/`partial` per coverage table; atomic flush/undo | `supported`/`partial` mapped via Sketch compatibility layer to shared transactions | v2 partial: `document.read` snapshot (<=500 nodes, omits image data URLs) + `document.write` restricted update/create (<=64 ops, single undo); does not masquerade as full Figma/Sketch node APIs |
| UI | `figma.showUI` sandboxed window + `postMessage` (partial API) | `sketch/ui` alerts/notifications/input (sync input explicitly bounded) | v2 partial: `ui.open`/`ui.post`/`ui.close` (sandboxed Electron window) + `ui.message` event; no UI network grants or rich API |
| Storage | `clientStorage` (local SQLite/memory adapter) | `Settings`/`clientStorage` mapping | v2: host file `<userData>/native-plugin-storage.json`, <=128 KiB/value, <=1 MiB/plugin, <=512 keys; local only |
| Network | Manifest-declared domains + host broker | Resource/process bridge only; no general network API | v2: `network.fetch` exclusively via host `plugin-ui-network` public HTTPS allowlist broker (manifest ∩ policy); no direct bypass |
| Package resources | N/A / no package resource directory API | `Contents/Resources` + URL/path API, allowlisted reads | Single self-contained executable; no automatic resource mount |
| Subprocesses | None | Denied by default; reading resources never grants execution; only trusted host adapters may approve operations | Executable itself admitted by host policy; no host shell |
| DataSupplier | None (different Figma model) | One-shot text/image transaction writes | None |
| Events / actions | `figma.on('drop')` registers without synthesizing drops; selection/document events forwarded by panel | `actionContext` injected via host hook; desktop does not auto-dispatch real export/selection actions | Request/response + v2 `host-event` (`ui.message`); no persistent editor event loop |
| Cross-format unification | **No**; Figma and Sketch preserve upstream naming/semantics; coverage table is authoritative | Same | Independent host RPC protocol; does not imitate Figma/Sketch APIs |

## 3. Platforms & Native Implementation

| Platform / Target | Electron Desktop Shell | Native Acceleration / Platform Layer | Real-Hardware Acceptance Status |
| --- | --- | --- | --- |
| macOS (Apple Silicon primary) | Electron 44 + native menus/file dialogs/window integration | Rust/WASM kernel + C11/C++17 SIMD; `coretext_outline.c`, `apple_iosurface.c` linking CoreText/CoreGraphics/CoreFoundation/IOSurface; native `design-render` on Metal | Verified on dev / partial hardware-GPU Electron runs; not full release matrix |
| Windows x64/arm64 | Electron + native menus/file dialogs/process-tree cleanup/atomic replace/GPU policy; `windows-2025` CI builds & tests | Rust/WASM kernel + C11/C++17 SIMD; `dwrite_outline.cpp`, `win_dxgi_shared.cpp` linking DirectWrite; `design-render` defaults to wgpu/DX12 (FXC/DXC configurable) | CI and packaging workflows active; physical Windows hardware GUI/GPU acceptance tracked per release record |
| Linux x64 (plus Android file boundary) | Electron + native menus/file dialogs/MIME/window integration | Rust/WASM kernel + C11/C++17 SIMD; `linux_dmabuf.c`, platform shared memory; native `design-render` uses wgpu/Vulkan | Ubuntu container builds & partial real-window runs recorded; physical hardware GPU/desktop acceptance pending |
| Mobile bindings | — | `design-mobile-ffi`: iOS Swift/IOSurface, Android Kotlin + C++17 JNI/NDK | Mobile/cross-platform FFI boundary, separate from the Electron desktop shell |
| Swift / C# desktop rewrites | **None** | Swift exists only in mobile binding `design-mobile-ffi/bindings/apple/FutureoxMobileEngine.swift`; no C# desktop/backend exists; desktop native layer is Rust + C11/C++17 | Native CLI plugins can be compiled from any language (Swift, self-contained C# apphost, C++, etc.), while the desktop app itself is not rewritten per OS |

Summary: The desktop product is a **shared cross-platform Electron shell + Rust/WASM kernel + C/C++ platform layer**, not separate Swift/C#/C++ desktop rewrites. Native CLI plugins support executables from any language under unified host policy.

## 4. Prioritized Gaps

1. **Figma API gaps**: Tracked per `partial`/`unsupported` row in `frontend/design-client/src/plugins/rich-host/coverage.ts` (including cloud/team libraries and certain variable/style/annotation/parameter details). Full Figma API parity is not claimed.
2. **Sketch API gaps**: Private `MSDocument`/`MSLayer`/`MSDefaultStyle`, Xcode `.framework`/nib loading, `print-export`, real automatic action dispatch, synthetic `drop` events, and unbridged synchronous interactive input.
3. **Native CLI ABI remaining gaps**: Protocol v2 provides document/storage/network/UI RPC and optional host sandbox wrappers, but document writes remain a restricted field subset, UI windows have no network grants or rich bidirectional protocol beyond `ui.message`, no cross-platform default OS sandbox config ships out of the box (Linux `bwrap` / Windows AppContainer wrappers are host-provided and unverified on target hardware), in-process dynamic library plugins are intentionally excluded, and no in-repo C# compilation/execution test runs without `dotnet`.
4. **Platform acceptance gaps**: Physical Windows/Linux hardware, real Electron windows across GPU drivers, and signed/notarized releases still require target-platform verification.
5. **Plugin distribution & trust UX**: Host policy is currently managed via file configuration with no GUI "Trust native plugin / inspect signature" workflow; release signing, key rotation, and revocation UX remain future work.
