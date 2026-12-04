---
name: futureox-design-development
description: Domain judgment for Futureox Design local-first architecture, shared operations, and thin MCP adapter changes.
---

# Futureox Design: Development Judgment

Mechanical boundaries are enforced by `scripts/check-repo-contracts.mjs` and package tests. When making engineering tradeoffs:

- **Thin MCP adapter**: `frontend/design-mcp` translates shared operation capabilities and enforces protocol/policy guards without duplicating document models, mutating design data locally, or adding Figma aliases to `design_*`.
- **Fail-closed authority**: Host-supplied permission policies may only narrow granted access, never widen read-only or ungranted operations, never accept wildcards, and never trust caller-supplied authority or provenance fields.
- **Bounded, content-free outputs**: Keep responses and optional local logs strictly bounded and free of raw document contents, binary blobs, or exception stacks.
- **Explicit errors over silent skips**: Reject invalid arguments, unknown keys, and unauthorized calls cleanly before executing backend operations, and report tested scope honestly.
