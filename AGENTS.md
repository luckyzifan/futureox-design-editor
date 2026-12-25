# AGENTS.md

Mechanical checks live in `node scripts/check-repo-contracts.mjs`, `node scripts/check-ratchets.mjs`, and package test suites. Apply these domain principles when making tradeoffs:

1. **Pure-local desktop client only (no collaboration or Web backend)**: This repository exclusively builds the pure-local offline Electron desktop client and local SQLite workspace. Never introduce cloud/server workspace sync, real-time collaboration, cursor chat, peer camera following, standalone Web PWA hosting (`manifest.webmanifest`), or Web backend services (`design-server`, `/api/design`) here—all Web and collaboration features belong strictly in the separate `futureox-design-web` repository and are blocked by `pure-local-desktop-only` in `scripts/check-repo-contracts.mjs`.
2. **Rendering correctness & exactness first**: Never trade exact export, PNG, readback, HDR, or software-reference output for interactive display optimizations. Keep experimental render flags opt-in with default-off negative controls.
3. **Host-owned policy, never document- or caller-derived**: Execution policy, GPU budgets, and permission grants come only from trusted host configuration—never inferred from document content or caller request fields.
4. **Fail closed & atomic**: Prefer explicit structured errors over silent skips, fallbacks, or partial mutations. Narrowing policies never widen access and never accept wildcards.
5. **Content-free, bounded diagnostics**: Keep local telemetry/diagnostics disabled by default, memory-bounded, and free of document/node identifiers, paths, payloads, or raw error text.
6. **Honest verification scope**: State exactly what ran; never extrapolate unit or synthetic runs into real-GPU Electron acceptance.

## Project workflows

See [architecture & data flow](docs/ARCHITECTURE.zh-CN.md) for the pure-local desktop system layering, 19-crate map, and end-to-end data flows, and [dev workflow & verification guide](docs/DEV_WORKFLOW.zh-CN.md) for the full skill routing table, isolated worktree lifecycle, and 4-tier test matrix.

Check the revision before using a benchmark or a build recipe. Keep UI callback rate, worker submission rate, and physical presentation separate. Follow the project skills:

- [development](.agents/skills/futureox-design-development/SKILL.md) — shared editing transactions, multi-language & platform boundaries, error codes, safe cleanup.
- [rendering](.agents/skills/futureox-rendering-first/SKILL.md) — frame timing, exact output, shader/GPU budgets, alternating A/B verification.
- [incremental test runner](.agents/skills/futureox-incremental-test-runner/SKILL.md) — focused Rust/WASM/Electron/Bun/MCP checks, Cargo feature isolation, artifact reuse.
- [Windows AI testing](.agents/skills/futureox-windows-ai-testing/SKILL.md) — automatic default-workspace launch, Win32 native modal dialog avoidance, Windows DX12/Vulkan GPU acceptance.
- [repo storage shrink](.agents/skills/repo-storage-shrink/SKILL.md) — isolated worktree/branch teardown, stale build cache trimming, zero-data-loss disk cleanup.

For isolated worktrees, initialize with `node scripts/prepare-worktree.mjs --worktree=/abs/wt` (outside the primary checkout so `.cargo/config.toml` `rustflags` do not stack) and tear down immediately after merge or push.

## Verification Commands

- `node scripts/check-repo-contracts.mjs`
- `node scripts/check-ratchets.mjs` — recorded debt (`scripts/ratchet-baseline.json`) may only fall: no ratchet count may rise, and a shipped source file may not exceed 3000 lines or grow past its recorded size. Lock in a decrease with `--lower-baseline`; raising a count is a deliberate baseline edit, never a flag.
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs`
- `node scripts/run-regression-suite.mjs --tier=fast` — fast unified contracts, render policy, desktop host, and MCP gate (no Rust/WASM rebuild required).
- `node scripts/run-acceptance.mjs --dry-run` — standardized 7-stage acceptance & OS-partitioned matrix (`docs/testing/STANDARD_ACCEPTANCE_FLOW.md`).
- `bun run --cwd frontend/design-client test:render-contracts`
- `bun run --cwd frontend/design-mcp test`
