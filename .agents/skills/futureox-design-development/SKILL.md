---
name: futureox-design-development
description: Domain judgment for Futureox Design pure-local desktop architecture, shared operations, centralized error contracts, thin MCP adapter changes, and local-only CI-safe git merges.
---

# Futureox Design: Development Judgment

Mechanical boundaries are enforced by `scripts/check-repo-contracts.mjs` and package tests. When making engineering tradeoffs:

- **Pure-local desktop client gate (`pure-local-desktop-only`)**: This repository is strictly the offline-first Electron desktop client backed by local disk files and local SQLite (`design-desktop-backend`). Never add cloud/server workspace sync (`CloudWorkspace`, `WebWorkspace`, `cloud-collaboration.mjs`), Web backend crates or HTTP endpoints (`design-server`, `/api/design`), multiplayer cursor chat or peer camera following (`CursorChat`, `local-cursor-chat.mjs`), or standalone Web PWA manifests (`manifest.webmanifest`) here. All Web-version and collaboration code lives exclusively in the standalone `futureox-design-web` repository.
- **Thin MCP adapter**: `frontend/design-mcp` translates shared operation capabilities and enforces protocol/policy guards without duplicating document models, mutating design data locally, or adding Figma aliases to `design_*`.
- **Fail-closed authority**: Host-supplied permission policies may only narrow granted access, never widen read-only or ungranted operations, never accept wildcards, and never trust caller-supplied authority or provenance fields.
- **Bounded, content-free outputs**: Keep responses and optional local logs strictly bounded and free of raw document contents, binary blobs, or exception stacks.
- **Explicit errors & canonical error codes**: Reject invalid arguments, unknown keys, and unauthorized calls cleanly before executing backend operations. Keep cross-boundary kernel/transport error codes centralized in `design-studio/crates/design-foundation/src/error_codes.rs` and `frontend/design-client/src/kernel/error-codes.ts` (never scatter duplicate raw string literals), avoid poison-panicking `.lock().unwrap()` in production Rust code, and report tested scope honestly.
- **Local verification & no unwanted GitHub Actions**: Do not push temporary branches or open/update GitHub Pull Requests (`pull_request` events ignore `[skip ci]`) unless the user explicitly asks to run remote GitHub Actions. Verify locally using `futureox-incremental-test-runner`, merge locally into `main`, ensure any pushed `HEAD` commit on `main` carries `[skip ci]`, and remove isolated git worktrees upon completion.
