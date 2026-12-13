---
name: futureox-rendering-first
description: Rendering-first domain judgment for Futureox Design Core canvas, kernel policy, and diagnostic changes in the pure-local desktop client.
---

# Futureox Design: Rendering-First Judgment

Mechanical invariants are enforced by `render-flag-policy.ts` and `scripts/check-repo-contracts.mjs`. When making engineering tradeoffs:

- **Pure-local desktop scope**: The desktop renderer serves the local Electron client only; never introduce network collaboration overlays (`CursorChat`, peer camera following, cloud sync state) into the canvas render loop.
- **Exact output over display speed**: Interactive display optimizations must never alter PNG, readback, export, HDR, or software-reference rendering.
- **Strict opt-in experiments**: Gate experimental render changes behind strict opt-in flags, keep default behavior unchanged, and test the default-off negative control.
- **Host-owned budgets & clean cancellation**: Never derive execution policy or GPU budgets from document content; discard superseded or cancelled work cleanly so stale requests cannot corrupt current state.
- **Privacy-safe diagnostics**: Keep telemetry opt-in, bounded, immutable to callers, and strictly free of document/node IDs, paths, payloads, or raw exception strings.
- **Honest evidence**: Separate unit/contract verification from real-GPU Electron claims.
