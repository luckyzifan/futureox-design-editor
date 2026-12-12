---
name: futureox-design-development
description: Domain judgment for Futureox Design local-first architecture, shared operations, centralized error contracts, thin MCP adapter changes, and local-only CI-safe git merges.
---

# Futureox Design: Development Judgment

Mechanical boundaries are enforced by `scripts/check-repo-contracts.mjs` and package tests. When making engineering tradeoffs:

- **Thin MCP adapter**: `frontend/design-mcp` translates shared operation capabilities and enforces protocol/policy guards without duplicating document models, mutating design data locally, or adding Figma aliases to `design_*`.
- **Fail-closed authority**: Host-supplied permission policies may only narrow granted access, never widen read-only or ungranted operations, never accept wildcards, and never trust caller-supplied authority or provenance fields.
- **Bounded, content-free outputs**: Keep responses and optional local logs strictly bounded and free of raw document contents, binary blobs, or exception stacks.
- **Explicit errors & canonical error codes**: Reject invalid arguments, unknown keys, and unauthorized calls cleanly before executing backend operations. Keep cross-boundary kernel/transport error codes centralized in `design-studio/crates/design-foundation/src/error_codes.rs` and `frontend/design-client/src/kernel/error-codes.ts` (never scatter duplicate raw string literals), avoid poison-panicking `.lock().unwrap()` in production Rust code, and report tested scope honestly.
- **Local verification & no unwanted GitHub Actions**: Do not push temporary branches or open/update GitHub Pull Requests (`pull_request` events ignore `[skip ci]`) unless the user explicitly asks to run remote GitHub Actions. Verify locally using `futureox-incremental-test-runner`, merge locally into `main`, ensure any pushed `HEAD` commit on `main` carries `[skip ci]`, and remove isolated git worktrees upon completion.
