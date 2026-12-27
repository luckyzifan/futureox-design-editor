<p align="center">
  <img src="docs/assets/readme-banner.svg" alt="Futureox Design — A local-first canvas, built in the open." width="100%" />
</p>

# Futureox Design

<p align="center">
  <strong>A local-first vector and UI editor. The document lives in Rust.</strong><br />
  An open-source canvas for interface design and vector drawing, on your machine.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-3459D4?style=flat-square" alt="AGPL-3.0-only" /></a>
  <a href="docs/ROADMAP.md"><img src="https://img.shields.io/badge/stage-Developer%20Alpha-D9A441?style=flat-square" alt="Stage: Developer Alpha" /></a>
  <a href="rust-toolchain.toml"><img src="https://img.shields.io/badge/core-Rust-242938?style=flat-square" alt="Core: Rust" /></a>
  <a href="design-studio/crates/design-native-accel/build.rs"><img src="https://img.shields.io/badge/native-C11%20%2F%20C%2B%2B17%20SIMD-27665A?style=flat-square" alt="Native acceleration in C11 and C++17" /></a>
  <a href="https://github.com/luckyzifan/futureox-design-editor/releases/tag/v0.0.0.1"><img src="https://img.shields.io/badge/release-v0.0.0.1-3459D4?style=flat-square" alt="Release v0.0.0.1" /></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="docs/zh/README.md">Chinese (docs/zh)</a><br />
  <a href="#watch-a-real-session">Demo</a> ·
  <a href="#download">Download</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="docs/ROADMAP.md">Roadmap</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="#commercial-licensing-and-services">Commercial services</a>
</p>

<p align="center">
  <img src="docs/assets/social-preview.png" alt="Futureox Design desktop editor with the built-in exploration canvas: a gradient card, a star, type, and a second color board" width="100%" />
</p>

<p align="center"><sub>The built-in exploration canvas in the desktop editor. <a href="docs/assets/workspace.png">Full window</a> · <a href="docs/assets/README.md">How this frame was captured</a>.</sub></p>

## Watch a real session

<a href="docs/assets/editor-demo.mp4"><img src="docs/assets/workspace.png" alt="Play the 18-second desktop recording of Futureox Design" width="100%"></a>

[Play editor-demo.mp4](docs/assets/editor-demo.mp4)

<p align="center"><sub>
Electron 44.7.0 on Ubuntu 24.04, with no display GPU. The clip starts at Home, creates a design, opens the built-in exploration canvas, pans, zooms from 87.8% to 125%, selects the star, and drags it. The status chip stays on CPU. Export is not in this clip.
Opening the MP4 plays it on GitHub's file page. An inline player on this README needs the file dropped in the website editor; that upload is not available from the token used here.
<a href="docs/assets/README.md">Capture notes</a>.
</sub></p>

## The same session, held still

<p align="center">
  <img src="docs/assets/star-edit.png" alt="The star selected in the layers list and the inspector after it was dragged to X 165, Y 235" width="100%" />
</p>

<p align="center"><sub>After the drag, the inspector reads X 165, Y 235. The star is still 125×125, and the layers row stays on that star. The interface language is the default, Simplified Chinese.</sub></p>

## An editor you can build and read

Futureox Design is an open-source **Rust vector editor** and **UI design tool** for interface layouts, vector drawing, and local design files. It is a Developer Alpha **Figma alternative** and **Sketch alternative**: a local-first Electron workspace, not a photo editor and not a finished clone of either desktop app.

A **Rust kernel** owns the document, geometry, layout, history, and file meaning. **WebAssembly** brings that kernel to the shared **React** renderer. Electron adds the local window, files, and SQLite workspace. The canvas can render through **WebGPU or a CPU path**. A local **Model Context Protocol (MCP)** adapter calls the same editing transactions the interface uses.

In the [native acceleration layer](design-studio/crates/design-native-accel/build.rs), **C11** handles byte scanning and platform interfaces. **C++17** accelerates [pixel compositing](design-studio/crates/design-native-accel/csrc/pixel_simd.cpp) and [GPU buffer comparisons](design-studio/crates/design-native-accel/csrc/gpu_buffer_simd.cpp). The WebAssembly build uses separate Rust paths. See [language and shader boundaries](docs/LANGUAGE_BOUNDARIES.md) and [standardized acceptance flow](docs/testing/STANDARD_ACCEPTANCE_FLOW.md) for cross-platform boundaries, mobile FFI checks, and acceptance gates.

## What you can explore

| Area | What is in the tree today | Read next |
| --- | --- | --- |
| **Vector and interface design** | Shapes, pen and path editing, layers, text, fills, strokes, and masks | [Usage guide](docs/USAGE.md) |
| **Layout and reuse** | Auto layout, components and instances, variants, local variables, and styles | [Documentation index](docs/README.md) |
| **Local workspace** | Rust and SQLite on disk, save, and recovery | [Desktop development](frontend/design-desktop/README.md) |
| **Design files** | Native `.fd` documents. Import entry points for FIG, Sketch, SVG, and PDF, plus the export paths those notes actually describe | [Desktop backend](design-studio/crates/design-desktop-backend/README.md) |
| **Automation** | A local MCP adapter for query, edit, and export through the shared transaction | [MCP guide](frontend/design-mcp/README.md) |

The documentation index maps modules, entry points, and executable contracts. It is not a claim that every edge, pixel, or operating system has been accepted.

## Developer Alpha

Build it, try it, and tell us where the real work breaks. Continuous zoom, large documents, heavy effects, format fidelity, and cross-platform desktop behavior are still open work. What a feature covers is written in its own note and in the verification records, not in a slogan.

Current direction: [roadmap](docs/ROADMAP.md). Current tracker reconciliation for [#91](https://github.com/luckyzifan/futureox-design-editor/issues/91), [#131](https://github.com/luckyzifan/futureox-design-editor/issues/131), and [#1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) lives in the [2026-12-23 tracker audit](docs/testing/TRACKER_AUDIT_1696_91_131.md).

## Download

The published desktop build is [**v0.0.0.1**](https://github.com/luckyzifan/futureox-design-editor/releases/tag/v0.0.0.1) (12 November 2026). This page does not cut a newer release. The demo above is a later source build on Linux, not a retest of those installers.

| Platform | File | What the release note says |
| --- | --- | --- |
| macOS Apple silicon | [DMG](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/futureox-design-0.0.0.1-macos-arm64.dmg) | Launch, a new design, and a first frame were tried. The package is ad-hoc signed and not notarized. |
| Windows x64 | [ZIP](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/futureox-design-0.0.0.1-windows-x64.zip) | Version and architecture were checked. A real Windows launch was still pending in that note. The package is unsigned. |
| Linux x64 deb | [deb](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/futureox-design-0.0.0.1-linux-x64.deb) | Install, save, and recovery were tried in an Ubuntu 24.04 container. GUI checks were limited there. |

Check downloads with [SHA256SUMS.txt](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/SHA256SUMS.txt). Per-platform notes are in [release-verification.json](https://github.com/luckyzifan/futureox-design-editor/releases/download/v0.0.0.1/release-verification.json).

**Windows status.** The table above describes the published v0.0.0.1 note; its
Windows ZIP is unsigned and that note recorded no real launch. Current source is
exercised on a `windows-2025` runner: repository contracts, host unit suites,
crate checks, a WASM build, and a workflow that builds the present checkout,
records its own digests, installs the package, and drives an Electron session
([workflow](.github/workflows/release-windows-desktop.yml)). Local acceptance
still depends on the machine's GPU and display; nothing here has been verified on
real hardware by this change.

## Quick start

Prepare Git, [the Rust toolchain](rust-toolchain.toml), Bun 1.5.0 (pinned in `.bun-version`), Node.js 26+, and Python 3.

Native builds also need the platform toolchain. Use Xcode Command Line Tools on macOS, MSVC with the Windows SDK on Windows, or GCC/Clang with development headers on Linux. Native builds require C++17 support. Zig is optional for cross-compilation checks.

```bash
git clone https://github.com/luckyzifan/futureox-design-editor.git
cd futureox-design-editor
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
(cd frontend/design-client && bun install --frozen-lockfile)
cd frontend/design-desktop
bun install --frozen-lockfile
bun run dev
```

Windows (PowerShell, Git for Windows for the `.sh` entry points):

```powershell
git clone https://github.com/luckyzifan/futureox-design-editor.git
Set-Location futureox-design-editor
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
Push-Location frontend/design-client; bun install --frozen-lockfile; Pop-Location
Set-Location frontend/design-desktop
bun install --frozen-lockfile
bun run dev
```

On Windows the WebView is Electron's Chromium; no extra display libraries are
needed. `bun run dev` builds with the `desktop-dev` profile, so no LTO link is
required. Package, sign, and installer steps are in the
[desktop build notes](frontend/design-desktop/README.md#windows-package-installer-signature-and-update-feed);
the Windows FFmpeg used for motion export is fetched from a pinned, SHA256-checked
archive instead of being committed. Known limits: the Windows package is unsigned
unless a certificate is supplied, no notarization exists, the installer is
per-user, and GPU acceptance is not part of CI.

[Using the desktop app](docs/USAGE.md) · [Desktop build and development](frontend/design-desktop/README.md#develop-and-test) · [Local MCP](frontend/design-mcp/README.md)

### Pure-local desktop scope (no collaboration or Web backend)

This repository exclusively builds the pure-local offline Electron desktop client backed by local `.fd` files and local SQLite (`design-desktop-backend`). It intentionally omits cloud/server collaboration, cursor chat, peer camera following, standalone Web hosting, and HTTP/PostgreSQL collaboration backends—all Web-version and collaboration capabilities live in the standalone `futureox-design-web` repository and are mechanically blocked here by `scripts/check-repo-contracts.mjs`.

## Repository

```text
frontend/
├── design-client/                  React renderer and WASM for the local Electron desktop shell
├── design-desktop/                 Electron host, native bridges, packaging
└── design-mcp/                     Local MCP protocol adapter
design-studio/
├── crates/design-foundation/       Canonical error codes, math, sampling, cancellation, memory ledgers
├── crates/design-native-accel/     C11 byte scans, platform bridges and C++17 SIMD for pixels and GPU buffers
├── crates/design-noise/            Compressed numerical LUTs, clip weights, Gabor displacement fields
├── crates/design-geometry/         2D paths, Boolean curves, analytic segments, snapping, tile planning
├── crates/design-color/            Linear/P3/HDR color, premultiplied blend, ICC/cICP, image planes
├── crates/design-raster/           Rasterization, coverage, area fills and drag profiles
├── crates/design-runtime/          Host capacity admission, streaming large-JSON, bounded telemetry, workers
├── crates/design-formats/          Sketch archives and history, FIG Kiwi streams, PDF objects
├── crates/design-gpu-packet/       Shared GPU scene packets and WGSL shader source
├── crates/design-model/            Document schema, paged node storage, and hot SoA projections
├── crates/design-text/             Text shaping, font fallback, and layout measurement
├── crates/design-kernel/           Documents, layout, history, formats, scene graph, CPU/WASM rendering
├── crates/design-gpu/              Native GPU devices, resources, rendering (tokio-free production binary)
├── crates/design-desktop-backend/  Local files, SQLite, recovery
├── crates/design-agent/            Local agent process and tool adapters
├── crates/design-display-probe/    Native display capability & refresh probe
├── crates/design-mobile-ffi/       C ABI + Swift/Kotlin mobile bindings
├── crates/design-native-napi/      Native Node-API acceleration bridge
├── crates/splash-glyph/            Bundled FreeType glyph rasterization and hinting
└── scripts/                        Kernel builds and verification tools
scripts/                            Local test isolation and engineering tools
docs/                               Architecture, guides, feature contracts, test conclusions
testing/                            Test commands and regression fixtures
```

Interface actions and automation share one editing transaction. Desktop capabilities attach through host adapters. [Architecture & data flow](docs/ARCHITECTURE.md) · [Dev workflow & verification](docs/DEV_WORKFLOW.md) · [Language & shader boundaries](docs/LANGUAGE_BOUNDARIES.md) · [How to run tests](testing/README.md) · [Documentation index](docs/README.md)

## Help shape it

A useful change can be small: a reproduction, a clearer sentence, a translation, or an original fixture for a case that fails.

- **Found a bug?** Use the [bug report form](https://github.com/luckyzifan/futureox-design-editor/issues/new?template=bug_report.yml) with the version, steps, and the result you expected.
- **Have a workflow in mind?** Describe it in a [feature request](https://github.com/luckyzifan/futureox-design-editor/issues/new?template=feature_request.yml).
- **Ready to change the code?** Read [CONTRIBUTING.md](CONTRIBUTING.md), keep the diff focused, and open a [pull request](https://github.com/luckyzifan/futureox-design-editor/pulls).

Talk through a large feature or an architecture change in an issue first. Rendering work follows [AGENTS.md](AGENTS.md) and the [rendering skill](.agents/skills/futureox-rendering-first/SKILL.md). Real interaction problems come before new art tools.

## Commercial licensing and services

[Community edition scope](docs/COMMUNITY_SCOPE.md) · [Public protocols and examples](https://github.com/luckyzifan/futureox-design-protocol)

You can use Futureox Design commercially under [AGPL-3.0-only](LICENSE). If you need different terms for a closed-source integration or private deployment, contact us through [GitHub Issues](https://github.com/luckyzifan/futureox-design-editor/issues/new?template=commercial_support.yml) to discuss licensing options.

We also offer paid help with on-premises deployment, design file compatibility and migration, custom features, plugin and API integration, AI and MCP workflows, priority bug fixes, and team training.

Issues are public. Please describe your goals without sharing confidential designs, source code, credentials, or customer data.

## Contributors

<p>
  <a href="https://github.com/luckyzifan"><img src="https://avatars.githubusercontent.com/u/148890608?s=96&amp;v=4" width="56" height="56" alt="luckyzifan" /></a>
  <a href="https://github.com/wangly19"><img src="https://avatars.githubusercontent.com/u/45115006?s=96&amp;v=4" width="56" height="56" alt="wangly19" /></a>
  <a href="https://github.com/cursoragent"><img src="https://github.com/cursoragent.png?size=96" width="56" height="56" alt="Cursor Agent" /></a>
</p>

[View the full contribution history →](https://github.com/luckyzifan/futureox-design-editor/graphs/contributors)

[@luckyzifan](https://github.com/luckyzifan) · [@wangly19](https://github.com/wangly19) · [@cursoragent](https://github.com/cursoragent)

Thanks also to everyone who reports issues, joins discussions, and tests, and to the open-source projects this editor is built on.

## License

Futureox Design is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`). See the [project notice](NOTICE) and [license coverage](docs/LICENSE_COVERAGE.md).

Earlier MIT releases retain their [original terms](LICENSES/MIT.txt). Dependencies and separately licensed resources keep their own terms. See [third-party notices](THIRD_PARTY_NOTICES.md).

Copyright (c) 2026 Cookieboty and contributors
