# Futureox Design Roadmap

[Chinese (docs/zh)](zh/ROADMAP.md)

Futureox Design is a **Developer Alpha**. The priority is dependable everyday editing and file workflows, followed by broader creative capabilities. This page states engineering direction rather than release dates; issues and verification records track actual progress.

## Current Priorities

| Priority | Focus Area | Next Focus |
| --- | --- | --- |
| 1 | **Canvas continuity** | Continuous and reversed zoom, pan, rotation, and synchronized selection chrome; the open real-window frame-rate and settle record is [#1507](https://github.com/luckyzifan/futureox-design-editor/issues/1507). |
| 2 | **Large documents and heavy effects** | Full-source canvases, viewport preparation, settle refinement, resource lifetimes, and real-file performance within existing quality and memory limits. |
| 3 | **Reliable documents and formats** | FIG/Sketch field preservation, editability, explicit limits, undo, save/reopen, and export regression coverage. |
| 4 | **Cross-platform development** | Source setup covers macOS, Linux, and Windows/PowerShell; CI runs repository contracts, host suites, crate checks, and WASM builds on Ubuntu and `windows-2025`, and builds the Windows package from the current checkout. Real desktop, GPU, and signing acceptance still require their own environments. Open index items are [#84](https://github.com/luckyzifan/futureox-design-editor/issues/84), [#85](https://github.com/luckyzifan/futureox-design-editor/issues/85), and [#88](https://github.com/luckyzifan/futureox-design-editor/issues/88). |
| 5 | **Open participation** | Clear documentation, original public fixtures, reproducible reports, focused PRs, and aligned English/Chinese introductions. |

## Existing Foundations

The Rust kernel, shared desktop renderer, local SQLite workspace, format adapters, and local MCP interface provide the existing foundations. See the [documentation index](README.md) for active contracts and module boundaries. Historical verification records apply strictly to their recorded revisions and environments.

## Explicit Scope & Non-Goals

### AI Image Workflows & Document Branching

- **AI image workflows (#2175)**: Supports up to 4 static image attachments (PNG/JPEG/WebP/GIF), the mounted `DesignImageAssistant` UI (generate, edit, decompose), and host-bounded `1..=4` multi-image variant generation with single-undo atomic canvas insertion. **MP4/video visual references** (`ai_video_reference`) and **object-selection local inpainting / generative fill** (`ai_object_select_inpaint`) are explicitly unsupported and fail closed with structured `unsupported_feature` diagnostics without affecting exact export or software-reference rendering baselines.
- **Document branching, merge & conflict resolution (#2176)**: Futureox Design is a **pure-local offline** desktop editor; cloud branching, merge reviews, and automatic conflict resolution are explicit **non-goals** (`branching: false`, `conflictMerge: false`). Unsupported branching/merge requests fail closed with structured `unsupported_feature` (`document_branching_merge`) and never guess conflict winners. Coordinate parallel work with independent `.fd` copies or external Git workflows; standalone Web editor and collaboration services live in the separate `futureox-design-web` repository.

### Figma 2026 Code Layers & Shader Fills

- **Current non-goals**: Futureox Design explicitly does not execute embedded code layers or custom shader fills, and does not silently flatten them to solid fills or plain blank geometry. Importing `.fig` files containing `CODE_LAYER` (or `codeLayer` metadata) or `SHADER` / `SHADER_FILL` paints fails closed with structured, bounded, content-free `unsupported_feature` diagnostics (`figma_code_layer`, `figma_shader_fill`), keeping code layers as non-executable placeholders and omitting unsupported shader paints.
- **Future prerequisites**: Any future implementation must enforce a fully isolated execution sandbox (no host filesystem, network, or DOM escalation), host-owned GPU/CPU time and memory budgets (never document- or caller-derived), and strict isolation from exact PNG, PDF, SVG, HDR, and software-reference export paths.

## How to Participate

Current tracker status for [#91](https://github.com/luckyzifan/futureox-design-editor/issues/91), [#131](https://github.com/luckyzifan/futureox-design-editor/issues/131), and [#1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696) is summarized in the [2026-12-23 tracker audit](testing/TRACKER_AUDIT_1696_91_131.md). Read [CONTRIBUTING.md](../CONTRIBUTING.md) before starting a larger change. Rendering targets and acceptance follow [AGENTS.md](../AGENTS.md), [render-flag-policy.ts](../frontend/design-client/src/kernel/render-flag-policy.ts), [the rendering skill](../.agents/skills/futureox-rendering-first/SKILL.md), and the [local regression flow](testing/LOCAL_REGRESSION_FLOW.md); individual fixes prove only their own scope and do not establish full interaction, scale, or performance acceptance.
