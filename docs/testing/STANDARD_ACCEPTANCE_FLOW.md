# Standardized Acceptance Flow

Futureox Design standardizes local and CI verification around a single 7-stage entrypoint (`scripts/run-acceptance.mjs`) with explicit separation between local/CI automated verification and real-GPU packaged Electron visual acceptance.

The platform/backend/format/layer-conversion partition is documented in
[PLATFORM_ACCEPTANCE_MATRIX.md](PLATFORM_ACCEPTANCE_MATRIX.md).

## Single Command Entrypoint

```bash
# Inspect the local plan and see which contract results the matrix can reuse
node scripts/run-acceptance.mjs --dry-run --stages=contracts,platform-matrix

# Run the full 7-stage standardized acceptance pipeline for the current OS
node scripts/run-acceptance.mjs --concurrency=auto

# Inspect the exact plan for another OS without executing cross-OS tests
node scripts/run-acceptance.mjs --dry-run --platform=win32 --concurrency=4
node scripts/run-acceptance.mjs --dry-run --platform=linux --concurrency=2

# Run targeted stages or compare against a saved performance baseline
node scripts/run-acceptance.mjs --stages=contracts,concurrency,human-ops,boundaries,perf-gate,cleanup-audit
node scripts/run-acceptance.mjs --stages=perf-gate --perf-baseline=./perf-baseline.json

# Content-free footprint/startup/RSS JSON (add --run-benchmarks for the
# high-zoom, tile-cache, and canvas human-operation Vitest probes)
node scripts/capture-perf-metrics.mjs --skip-startup --output=./perf-metrics.json
```

## Work limits and verification records

The acceptance and platform matrix runners share the same suite planner. The
acceptance JSON lists matrix suites individually. A planned `reuseFrom` is
eligible only when the contract already passed in this process with an
identical executable, argument list, working directory and timeout. The
report marks actual reuse with `reusedFrom` and zero execution time. The
matrix still reports each required suite. A standalone matrix and every new
invocation execute all their checks. With `--continue-on-error`, a failing
contract runs again in the matrix and the earlier failure remains in the
overall result.

Use `--concurrency=1` on memory-constrained hosts. The default acceptance
limit is two simultaneous commands. Direct Node test commands and Vitest
suites use at most two workers per command, reduced to one in serial mode.
Package scripts can launch their own processes. Vitest invocations in the
same matrix stay serialized to protect the shared transform cache. The
matrix within acceptance retains its ten-minute deadline, including queue
time, and requires the generated kernel bindings before dispatch.

## The 7 Standardized Stages

| Stage | Execution Mode | What It Verifies |
|---|---|---|
| `contracts` | Parallel (`--concurrency`) | Repository architectural contracts (`scripts/check-repo-contracts.mjs`), debt ratchets and file line budgets (`scripts/check-ratchets.mjs`), contract unit suites, render contracts (`test:render-contracts` including `render-policy.test.ts`), and `tsc --noEmit` incremental typecheck. |
| `platform-matrix` | Parallel (`--concurrency`) | Platform-partitioned & backend-partitioned matrix (`scripts/run-platform-matrix.mjs`): macOS runs only macOS + shared suites, Windows runs only Windows + shared suites, Linux runs only Linux + shared suites; explicitly partitions `cpu`, `webgpu`, and `native` backends. |
| `concurrency` | Parallel (`--concurrency`) | Concurrent SQLite worker mixed transfers + close race (`concurrency-races.test.mjs`), Electron memory cleaner coalescing + destructive close race, `ExternalMcpHost` call-vs-disconnect race, multi-client HTTP MCP interleaving & `MAX_PENDING_REQUESTS` concurrency bounds (`figma-http-concurrency.test.mjs`), `BackgroundLocalSave` worker concurrency/recovery & `Editor` reentrancy (`concurrency-editor-and-save.test.ts`). |
| `human-ops` | Serial (`concurrency=1`) | Mounted production `<Canvas>` human-operation workflows (`canvas-human-operations.test.tsx`, `canvas-selection-workflows.test.tsx`): high-zoom (`64x`–`256x`) screen-space blue selection box drag/Escape/hover/undo/redo, `WheelEvent` zoom crossing `zoom <= 16` ↔ `zoom > 16` and `0.02..256` clamping, multi-selection pointer corner resize & rotate, multi-page drag cancellation, and locked layer chrome. |
| `boundaries` | Parallel (`--concurrency`) | Numeric extremes (`±1e7`, `0`, `-0`, `NaN`, `±Infinity`, singular transforms), hierarchy self/2-cycle/diamond/deep-nesting guards, SVG mutual `<use>` cycle bounds, corrupt `.fd`/`.fig`/`.svgz`/LZ4/image inputs, host-policy non-widening (`boundary-guards-comprehensive.test.ts`), corrupt `memory-host`/`knowledge-host`/`external-mcp-host` fail-closed preservation, `skills-host` symlink/traversal guards, and `plugin-ui-network` SSRF private-IPv4/wildcard/CRLF blocking (`boundary-security-hosts.test.mjs`). |
| `perf-gate` | Serial (`concurrency=1`) | Content-free performance capture & regression gate (`scripts/capture-perf-report.mjs --check --skip-build`; the contracts stage already measured typecheck/contracts, so this stage keeps the stable codec/cleanup/clipping microbenchmarks). The precise detector is per-metric baseline drift (`maxRatio = 1.25` + per-metric slack: `1.5–4ms` for microbenchmarks, `100–250ms` for subprocesses), replacing the old flat `1.6× + 25ms` that let a sub-millisecond codec regress ~22× and still pass; it is only meaningful under like-for-like load (saved quiet-host baseline or paired A/B). Absolute ceilings stay load-tolerant backstops against gross/O(N) regressions on a shared dev host (`typecheck <= 15s`, `contracts <= 5s`, codec median `<= 40ms`, cleanup median `<= 50ms`, high-zoom clip `<= 50ms`/1000 edges), while the deterministic 25600% visible-dash bound is tightened `256 -> 140`. The `SpatialIndex` 5,000-node gate now requires delta `< 35%` of cold O(N) rebuilds (a load-invariant ratio) with a 250ms catastrophe backstop, removing the old `max(cold*0.9, 50)` escape that passed a 50ms delta against a ~1ms cold rebuild. |
| `cleanup-audit` | Serial | Verifies every isolated per-step scratch directory was deleted (`leakedScratches === 0`), zero test child processes survived (POSIX process-group kill & Windows `taskkill /PID <pid> /T /F`), and `git status --porcelain` was not dirtied by the run. |

## Honest Verification Boundary

Stages 1–7 prove repository contracts, unit/WASM/mounted-JSDOM interactions, concurrency safety, security/data boundaries, and host/algorithmic performance bounds. They do **not** claim real-GPU Electron visual acceptance.

For real packaged Electron GPU visual & frame-pacing acceptance on target hardware:

- **macOS Metal A/B visual + perf review**: `node scripts/run-desktop-review.mjs --tier=quick --candidate=/abs/path/to/candidate --baseline=/abs/path/to/baseline --fixture-dir=/abs/path/to/fixtures` (enforces bit-exact frame SHA-256 hashes alongside tightened paired regression limits: `12% / 200ms` startup, `12% / 80ms` view, `15% / 6ms` release latency, and `<= 1` moving-frame slack).
- **Packaged release 12-step GUI journey (macOS DMG / Windows ZIP / Linux DEB)**: `frontend/design-desktop/scripts/release-desktop-session.mjs`; the per-client and per-step checklist is in [RELEASE_DESKTOP_ACCEPTANCE_84_85.md](RELEASE_DESKTOP_ACCEPTANCE_84_85.md).
- **CI workflows**: `.github/workflows/repo-contracts.yml` (Linux/Windows/macOS contracts), `.github/workflows/core-quality.yml` (Rust fmt/clippy/test, WASM + frontend typecheck/Vitest shards, render/renderer contracts, Linux shared desktop host suites, macOS menu/plugin host suites, release harness tests, and the cross-architecture desktop backend/kernel/GPU compile matrix), `.github/workflows/release-desktop-platforms.yml` (version tags or manual dispatch, two jobs at a time, native build, package, and verification for linux-x64/arm64, darwin-arm64/x64/universal, and win32-x64/arm64), and `.github/workflows/release-windows-desktop.yml` (Windows packaging & installer verification).
