# Standardized Acceptance Flow

Futureox Design standardizes local and CI verification around a single 7-stage entrypoint (`scripts/run-acceptance.mjs`) with explicit separation between local/CI automated verification and real-GPU packaged Electron visual acceptance.

## Single Command Entrypoint

```bash
# Run the full 7-stage standardized acceptance pipeline for the current OS
node scripts/run-acceptance.mjs --concurrency=auto

# Inspect the exact plan for another OS without executing cross-OS tests
node scripts/run-acceptance.mjs --dry-run --platform=win32 --concurrency=4
node scripts/run-acceptance.mjs --dry-run --platform=linux --concurrency=2

# Run targeted stages or compare against a saved performance baseline
node scripts/run-acceptance.mjs --stages=contracts,concurrency,human-ops,boundaries,perf-gate,cleanup-audit
node scripts/run-acceptance.mjs --stages=perf-gate --perf-baseline=./perf-baseline.json
```

## The 7 Standardized Stages

| Stage | Execution Mode | What It Verifies |
|---|---|---|
| `contracts` | Parallel (`--concurrency`) | Repository architectural contracts (`scripts/check-repo-contracts.mjs`), contract unit suites, render contracts (`test:render-contracts` including `render-policy.test.ts`), and `tsc --noEmit` incremental typecheck. |
| `platform-matrix` | Parallel (`--concurrency`) | Platform-partitioned & backend-partitioned matrix (`scripts/run-platform-matrix.mjs`): macOS runs only macOS + shared suites, Windows runs only Windows + shared suites, Linux runs only Linux + shared suites; explicitly partitions `cpu`, `webgpu`, and `native` backends. |
| `concurrency` | Parallel (`--concurrency`) | Concurrent SQLite worker mixed transfers + close race (`concurrency-races.test.mjs`), Electron memory cleaner coalescing + destructive close race, `ExternalMcpHost` call-vs-disconnect race, multi-client HTTP MCP interleaving & `MAX_PENDING_REQUESTS` concurrency bounds (`figma-http-concurrency.test.mjs`), `BackgroundLocalSave` worker concurrency/recovery & `Editor` reentrancy (`concurrency-editor-and-save.test.ts`). |
| `human-ops` | Serial (`concurrency=1`) | Mounted production `<Canvas>` human-operation workflows (`canvas-human-operations.test.tsx`, `canvas-selection-workflows.test.tsx`): high-zoom (`64x`–`256x`) screen-space blue selection box drag/Escape/hover/undo/redo, `WheelEvent` zoom crossing `zoom <= 16` ↔ `zoom > 16` and `0.02..256` clamping, multi-selection pointer corner resize & rotate, multi-page drag cancellation, and locked layer chrome. |
| `boundaries` | Parallel (`--concurrency`) | Numeric extremes (`±1e7`, `0`, `-0`, `NaN`, `±Infinity`, singular transforms), hierarchy self/2-cycle/diamond/deep-nesting guards, SVG mutual `<use>` cycle bounds, corrupt `.fd`/`.fig`/`.svgz`/LZ4/image inputs, host-policy non-widening (`boundary-guards-comprehensive.test.ts`), corrupt `memory-host`/`knowledge-host`/`external-mcp-host` fail-closed preservation, `skills-host` symlink/traversal guards, and `plugin-ui-network` SSRF private-IPv4/wildcard/CRLF blocking (`boundary-security-hosts.test.mjs`). |
| `perf-gate` | Serial (`concurrency=1`) | Content-free performance capture & threshold/baseline regression gate (`scripts/capture-perf-report.mjs --check`) covering incremental typecheck, repo contracts, SQLite worker codec median/p95, Electron memory cleanup, and 25600% high-zoom clipping bounds, plus `SpatialIndex` 5,000-node sub-linear complexity gate (`spatial-index-perf.test.ts`). |
| `cleanup-audit` | Serial | Verifies every isolated per-step scratch directory was deleted (`leakedScratches === 0`), zero test child processes survived (POSIX process-group kill & Windows `taskkill /PID <pid> /T /F`), and `git status --porcelain` was not dirtied by the run. |

## Honest Verification Boundary

Stages 1–7 prove repository contracts, unit/WASM/mounted-JSDOM interactions, concurrency safety, security/data boundaries, and host/algorithmic performance bounds. They do **not** claim real-GPU Electron visual acceptance.

For real packaged Electron GPU visual & frame-pacing acceptance on target hardware:

- **macOS Metal A/B visual + perf review**: `node scripts/run-desktop-review.mjs --tier=quick --candidate=/abs/path/to/candidate --baseline=/abs/path/to/baseline --fixture-dir=/abs/path/to/fixtures`
- **Packaged release 12-step GUI journey (macOS DMG / Windows ZIP / Linux DEB)**: `frontend/design-desktop/scripts/release-desktop-session.mjs`
- **CI workflows**: `.github/workflows/repo-contracts.yml` (Linux/Windows/macOS contracts) and `.github/workflows/release-windows-desktop.yml` (Windows packaging & installer verification).
