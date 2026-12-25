---
name: futureox-design-development
description: Use for Futureox Design desktop architecture, shared editing operations, native C/C++ or mobile bindings, localization, and code cleanup across Rust, TypeScript and MCP.
---

# Futureox Design development

Read the checkout's [AGENTS.md](../../../AGENTS.md) first. Check `git status --short --branch` and the commit being tested. If reviewing a different revision, use its manifests and label findings by revision. Preserve unrelated changes. For a roadmap or duplicate search, compare the affected paths with open, closed and unmerged work.

## Choose the boundary

- Keep the Electron product local to the machine with local files and SQLite. Keep standalone Web hosting, server sync and peer collaboration outside the desktop application. See [architecture and data flow](../../../docs/ARCHITECTURE.zh-CN.md) for the current 19-crate layering and transaction/render/plugin data flows.
- Keep document admission, edits, history and rendering semantics in Rust. The interface and `frontend/design-mcp` invoke the same transactions. Do not duplicate models, mutate documents in the MCP adapter, or add Figma aliases to `design_*`.
- Respect `scripts/check-ratchets.mjs` (`scripts/ratchet-baseline.json`): no ratchet count may rise, and shipped source files may not exceed 3000 lines or grow past their recorded cap—extract new logic into focused sibling submodules instead of expanding capped files. Follow [language and shader boundaries](../../../docs/LANGUAGE_BOUNDARIES.zh-CN.md) when crossing Rust, C/C++17, Go, Swift, Kotlin/JNI, or WGSL/GLSL boundaries.
- Reject unknown fields and unauthorized operations before mutation. Only trusted host configuration grants authority or sets execution budgets. Narrow grants without wildcards. Preserve centralized codes in `design-studio/crates/design-foundation/src/error_codes.rs` and `frontend/design-client/src/kernel/error-codes.ts`. Handle poisoned locks explicitly. Keep diagnostics off by default, bounded and free of content and raw errors.

## Trace the actual consumer

- For C/C++ acceleration, follow the Rust call site through the target guards and `design-native-accel/build.rs`. Check the scalar and WASM paths. Require an equivalent reference result and a measured workload before expanding SIMD. A compiled symbol alone says nothing about frame time.
- When a mobile bridge exists, verify field sizes, offsets, ownership, error mapping and cancellation across Rust, C, Swift and JNI. Test with a real SDK and a linked client before claiming platform support. Keep app shells separate from the desktop build.
- For localization, check the client preference, catalog, main-process admission, native menus and persisted preference together. Preserve user text, keys and error codes. Test switching with focus and composition active. Check document shaping independently of the UI language.

## Clean up safely

Check feature-specific builds, platform stubs, dynamic loading, ABI exports, tests and negative controls before removing an apparent orphan. Delete redundant work only after checking that admission, ownership and cancellation stay intact. Exercise the old failure mode and the unaffected path.

Use [incremental verification](../futureox-incremental-test-runner/SKILL.md) for the changed boundary. For canvas or GPU work also use [rendering checks](../futureox-rendering-first/SKILL.md); for Windows desktop/GPU testing use [Windows AI testing](../futureox-windows-ai-testing/SKILL.md). Keep work local unless a Git operation was requested.
