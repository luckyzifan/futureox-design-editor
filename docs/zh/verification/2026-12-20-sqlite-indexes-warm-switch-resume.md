# SQLite Indexing, Batched CAS I/O, Warm Project Switch & Background Resume Verification (2026-12-20)

- **Base commit**: `origin/main` (`20e8e9c43`)
- **Branch**: `perf/sqlite-indexes-kv-switch-resume`
- **Hardware / Runtime**: macOS `darwin/arm64`, Apple Metal WebGPU (`apple metal-3`), 120 Hz display, isolated Electron `--desktop-gui-test` profiles

## Summary of Changes

1. **SQLite Covering, Partial & Foreign-Key Indexes + Planner Statistics (`design-desktop-backend`)**
   - Added idempotent writable-open indexes in `workspace.rs` without bumping `SCHEMA_VERSION` (100% read-only backward-compatible):
     - `revisions_meta_cover(document_id, revision, deleted, updated_at, name, hash)`: Index-only covering scan avoiding inline `snapshot BLOB` overflow chains on `list_entries`, `head_metadata`, `observe`, `unchanged_head`, and history queries.
     - `documents_head_cover(id, head_revision)`: Covering head lookup index, paired with `FROM documents d CROSS JOIN revisions r` join driving in `list_entries`.
     - `revisions_deleted_cover(updated_at DESC, document_id, revision, name, hash) WHERE deleted=1`: Partial covering index for `empty_trash` without scanning active revisions or allocating a temp B-tree sort.
     - `mutations_document_revision(document_id, revision)` and `revision_assets_hash(asset_hash)`: FK child indexes accelerating `prune_excess_revisions`, `delete_document_rows`, orphan-asset GC, and `PRAGMA foreign_key_check`.
   - Added idempotent covering/partial/FK indexes in `catalog.rs` (`projects_updated`, `directories_updated`, `directories_project`, partial `files_fd_recent WHERE lower(relative_path) LIKE '%.fd'`) plus best-effort `PRAGMA optimize=0x10002` / `PRAGMA optimize` on open/close.
2. **Batched CAS & Block Persistence / Bounded Batch Asset Decode (`workspace.rs`, `blocks.rs`, `node_ranges.rs`, `workspace_snapshot.rs`, `catalog.rs`)**
   - Batched `INSERT` statements for `revision_assets` (64-row chunks), `revision_blocks` (64-row chunks), `revision_node_ranges` (32-row chunks), and `catalog::scan` `files` (64-row chunks).
   - Skipped redundant per-block `SELECT payload=? FROM snapshot_blocks` probes on brand-new document imports while preserving intra-document deduplication and primary-key conflict checks.
   - Replaced N+1 `checked_asset()` queries in `workspace_snapshot::decode_inner` with a 2-stage byte-bounded batch lookup (`<= 128` metadata probes checking existence/kind/size/cumulative `document_byte_limit()`, followed by `<= 16 MiB` / `<= 32`-hash payload batches with full SHA-256 and resource validation).
3. **Warm Multi-Project Switch & Cross-Document GPU Tile Residency (`desktop-session.ts`, `prepared-document.ts`, `document-residency-cache.ts`, `ProgressiveSurface.tsx`, `client.ts`)**
   - Retained immutable `DesignDocument` instances across `commitDelta` and full `persistWorkspace` commits inside the existing `WORKSPACE_CACHE_BYTES` (32 MiB) budget without double-retaining duplicate UTF-16 JSON strings + `PreparedDocument` copies (eliminating dual-tab LRU thrashing).
   - Added `DocumentResidencyCache` sharing the existing host-owned `memoryPolicy.inactiveBytes` and `residencyBudget` (trimmed first under pressure, zero budget increase), keyed by exact immutable document object identity, raster scope (excluding per-load `sessionEpoch`), and GPU device key, and cleared immediately on `reclaim-memory`.
   - Skipped Electron `contextBridge` `nativeSerializer` marshaling for font-bearing or >=512-node documents in `serializeDocumentForWorker`, falling back directly to `serializeDocumentJson`.
4. **Background -> Foreground Post-Reclaim Resume (`ResidentCompositeSurface.tsx`, `memory-reclaim-bus.ts`, `client.ts`)**
   - Connected `reclaimAllKernelMemory()` to a zero-dependency `memory-reclaim-bus` so `ResidentCompositeSurface` tracks when `reclaim-memory` fired while hidden, skips redundant presents on short tab/window switches, and performs a single `requestAnimationFrame`-aligned re-composite from live resident GPU tiles on foreground return without tile re-rasterization.

## Matched Alternating A/B Results (`origin/main` `20e8e9c43` vs Candidate)

### 1. Real Electron Project Switch (`01有料素材.fig` [9,403 nodes, edited rev 2] <-> `117.sketch` [752 nodes])

Alternating `BASE-1 -> CAND-1 -> BASE-2 -> CAND-2` on the same machine, Apple Metal WebGPU:

| Metric | `origin/main` (mean of 2 runs) | Candidate (mean of 2 runs) | Speedup / Delta |
| --- | ---: | ---: | ---: |
| Visit 1 (`01有料素材.fig`) SQLite IPC (`nativeMs` / wire bytes) | `394.3 ms` (`16,970,361 B`, `workspace-open`) | `1.04 ms` (`0 B`, `workspace-open-current`) | **379x faster**, 0 B IPC |
| Visit 1 (`01有料素材.fig`) `modelMs` | `3,316.0 ms` | `429.6 ms` | **7.7x faster** |
| Visit 1 (`01有料素材.fig`) `nativeFrameMs` | `5,588.9 ms` | `1,185.7 ms` | **4.7x faster** |
| Visit 2 (`117.sketch`) `modelMs` | `546.8 ms` | `93.2 ms` | **5.9x faster** |
| Visit 2 (`117.sketch`) `nativeFrameMs` | `1,568.4 ms` | `477.2 ms` | **3.3x faster** |
| Visit 3 (`01有料素材.fig`) `modelMs` | `2,841.7 ms` | `414.0 ms` | **6.9x faster** |
| Total viewport GPU tiles rasterized (2 opens + 4 switches) | `44` (`cacheHits: 195`) | `32` (`cacheHits: 300`, 0 switch re-rasters) | **-27% rasterized tiles** |

### 2. Compiled Rust Production Sidecar SQLite A/B (`futureox-design-desktop-backend`)

Alternating `base-1 -> cand-1 -> base-2 -> cand-2` via production `Sidecar` NDJSON RPC (30 projects × ~180 KB inline snapshots, 100 revision writes, 32-PNG multi-asset document, 200-file catalog scan):

| Operation | `origin/main` (mean) | Candidate (mean) | Speedup |
| --- | ---: | ---: | ---: |
| `workspace.list` × 40 (end-to-end IPC) | `38.83 ms` | `13.08 ms` | **3.0x faster** |
| `workspace.openCurrent` × 60 (end-to-end IPC) | `12.24 ms` | `9.87 ms` | **1.24x faster** |
| `workspace.open` (32-PNG multi-asset) × 20 | `34.92 ms` | `28.73 ms` | **1.22x faster** |
| `catalog.scan` (200 files) / `catalog.list` × 20 | `2.07 ms` / `8.71 ms` | `1.67 ms` / `8.33 ms` | **1.24x / 1.05x faster** |

In standalone SQLite query-plan microbenchmarks (40 projects × 25 revisions × 250 KB inline blobs = ~250 MB DB), the covering/FK indexes reduced `list_entries` from `4.036 ms -> 0.064 ms` (**63.1x**), `prune_mutations` from `7.927 ms -> 0.595 ms` (**13.3x**), and orphan-asset GC from `19.786 ms -> 2.013 ms` (**9.8x**).

### 3. Real Human-Like Electron Corpus Verification (Real `.fig` & `.sketch` Files, Apple Metal WebGPU)

All 7 core interactive fixtures passed 8/8 real operations (open, Space+drag pan, artboard/node drag, rotate, layer reorder, rename+SQLite save, continuous wheel zoom, 2.5 s background minimize + foreground restore + post-resume pan) with `0` page errors and verified read-only SHA-256 invariance across the entire 49-file corpus:

| File | Nodes / Pages | Pan p50 / release | Drag p50 / release | Rotate p50 / release | Layer Reorder | Edit & Save | Zoom p50 / stop | Bg Resume (`inPageMs` / pixel match) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `Futureox QA V3000 Clean.fig` | 3,051 / 2 | `8.33 ms` / `347 ms` | `8.34 ms` / `335 ms` | `8.34 ms` / `679 ms` | `587 ms` | `264 ms` | `8.33 ms` / `171 ms` | `0.50 ms` / exact |
| `01有料素材.fig` | 9,403 / 4 | `8.34 ms` / `55 ms` | `8.33 ms` / `113 ms` | `8.34 ms` / `191 ms` | `845 ms` | `1,038 ms` | `8.33 ms` / `14.6 ms` | `0.57 ms` / exact |
| `Figma-817-native-original.fig` | 9,403 / 4 | `8.33 ms` / `62 ms` | `8.33 ms` / `178 ms` | `8.34 ms` / `156 ms` | `926 ms` | `1,195 ms` | `8.34 ms` / `15.0 ms` | `0.62 ms` / exact |
| `ios26 liquid glass attempt (Community).fig` | 16 / 2 | `8.33 ms` / `709 ms` | `8.33 ms` / `153 ms` | `8.33 ms` / `173 ms` | `499 ms` | `96 ms` | `8.33 ms` / `46.2 ms` | `0.55 ms` / exact |
| `117.sketch` (post-reclaim rAF check) | 752 / 1 | `8.34 ms` / `28.6 ms` | `8.33 ms` / `263 ms` | `8.33 ms` / `323 ms` | `372 ms` | `164 ms` | `8.33 ms` / `206 ms` | `0.61 ms` / exact |
| `uswds-design-kit-beta.fig` | 42,928 / 60 | `8.33 ms` / `31.1 ms` | `8.33 ms` / `4,885 ms` | `8.34 ms` / `164 ms` | `1,703 ms` | `3,258 ms` | `8.34 ms` / `2,164 ms` | `1.03 ms` / exact |
| `111.sketch` | 1,191 / 1 | `8.31 ms` / `182 ms` | `8.39 ms` / `853 ms` | `8.32 ms` / `1,123 ms` | `1,174 ms` | `1,403 ms` | `8.34 ms` / `667 ms` | `0.59 ms` / exact |

Large-file boundary observations:
- `topology-verified-20261027.sketch` (114 MB, large-source mode): passed (`sourceIndexMs: 5,860 ms`, `openCanvasMs: 5,921 ms`, pan p50 `8.32 ms` / p95 `9.97 ms`, 0 page errors).
- `S2(SPEED 24)-PLUS.sketch` (54 MB, ~220 MiB decoded bitmaps): open (`11.5 s`), background pan (`p50 8.33 ms`, `release 23.8 ms`), and drag (`p50 8.34 ms`, `release 782 ms`) passed; rotating the full bitmap board hit the host-owned `256 MiB` GPU memory allowance and failed closed as designed.
- `Figma Draw Playground (Community).fig` (76 MB): explicitly rejected at import by the host-owned `210.5 MB` expanded document allowance (fail-closed).

## Contract & Automated Test Scope

- `node scripts/check-repo-contracts.mjs` — PASSED (0 violations)
- `node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs` — 28/28 PASS
- `bun run --cwd frontend/design-client test:render-contracts` — PASS
- `bun run --cwd frontend/design-mcp test` — 249/249 PASS
- `bun run --cwd frontend/design-client typecheck:build` — PASS (0 errors)
- `cargo test --profile desktop-dev -p futureox-design-desktop-backend` — `workspace_installs_covering_fk_and_partial_indexes_and_uses_indexed_plans` PASS, `catalog::` 2/2 PASS, `tests/workspace.rs` 20/20 PASS, `tests/autosave_failure_recovery.rs` + `tests/suite_desktop_backend.rs` 65/65 PASS
- Frontend Vitest (`desktop-session.test.ts`, `desktop-session-warm-switch.test.ts`, `desktop-transport-autosave-dedupe.test.ts`, `document-residency-cache.test.ts`, `document-residency-surface.test.tsx`, `resident-surface-visibility-resume.test.tsx`, `page-residency-surface-1506.test.tsx`, `resident-budget-failure.integration.test.tsx`, `client.test.ts`) — 131/131 PASS
- Official `frontend/design-desktop/scripts/check-real-canvas-regression.mjs`:
  - `117.sketch --layer=117 --measure-board-release --verify-compositor-pixels` — PASS (all 16 steps including `sqlite-autosave-reopen`)
  - `117.sketch --workspace-cycle-fixture=01有料素材.fig --open-only --measure-workspace-revisit` — PASS (`0 B` `workspace-open-current`, `0.55–0.92 ms` native read, `0.75 ms` first revisit in-page ready)
