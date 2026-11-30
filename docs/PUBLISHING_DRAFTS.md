# Unpublished announcement drafts

These drafts are for a later post by a maintainer. Nothing here has been posted to X, a GitHub Discussion, or a release. Discussions are off on this repository. Do not treat this file as a changelog.

The demo link should be the repository README once this branch is merged. The recording itself is `docs/assets/editor-demo.mp4`.

## X / Twitter

Futureox Design is an open-source, local-first vector and UI editor. The document core is Rust. The desktop shell is Electron. It is a Developer Alpha, not a finished Figma or Sketch replacement, and it is not a photo editor.

An 18-second clip of the real window: Home, the built-in exploration canvas, pan, zoom, and a drag on the star. On that machine the canvas ran on the CPU path.

https://github.com/luckyzifan/futureox-design-editor

## GitHub release or Discussion

**Futureox Design, Developer Alpha**

Futureox Design is a local-first vector and interface editor. Rust holds the document, geometry, layout, and history. Electron is the desktop shell, with WebGPU when the machine has it and a CPU path when it does not. Files stay in a local SQLite workspace unless you opt into the separate collaboration service.

This note is not a new release. The published desktop build is still [v0.0.0.1](https://github.com/luckyzifan/futureox-design-editor/releases/tag/v0.0.0.1) (macOS Apple silicon DMG, Windows x64 ZIP, Linux x64 deb, plus SHA256SUMS). Read that release for what was actually tried on each package. Those installers were not retested for this note.

What you can do today is described in the README and in the capability review: shapes, type, layers, auto layout, components, `.fd`, and import entry points for FIG, Sketch, SVG, and PDF. Coverage is uneven. Continuous zoom, large files, heavy effects, and format fidelity are active work.

To build from source: Bun 1.4+, Node.js 24+, the pinned Rust toolchain, and `wasm-bindgen-cli` 0.2.130. From `frontend/design-desktop`, `bun run dev`.

The README has an 18-second recording of the live editor on Ubuntu 24.04 / Electron 44.7.0. That machine had no display GPU, so the status chip stayed on CPU. The clip is a product walkthrough, not a benchmark.

Issues and small pull requests are welcome. Start with [CONTRIBUTING.md](../CONTRIBUTING.md#english) and the [30 Nov 2026 reading](verification/ISSUE_INDEX_91_20261130.zh-CN.md) of [issue index #91](https://github.com/luckyzifan/futureox-design-editor/issues/91).
