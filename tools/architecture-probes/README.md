# Cross-Language Performance & Render Precision Probes

The three initial comparison rounds used baseline `306aebb022c0cd77d67704c163cef5ceb2fc6c18`. Baseline and candidate both run with the default render policy; only explicitly labeled experiments are toggled on. Production code on `main` has zero dependency on these probe scripts.

## Changes & Boundaries Tested

1. **Build inputs & framing**: Added [preparation-methods-v1.ts](../../frontend/design-desktop/src/preparation-methods-v1.ts) and [futureox-desgin-32.png](../../frontend/design-desktop/assets/branding/futureox-desgin-32.png) to [build-web.py](../../design-studio/scripts/build-web.py) WASM input fingerprinting. When either changed, baseline reused a stale key while candidate invalidated it. Preparation requests frame under a 68 MiB line cap (including newline), splitting an exact 71,303,168-byte body into 68 legal chunks (checked at +/-1 byte boundaries). The SQLite channel keeps its 64 MiB payload limit.
2. **Desktop responsiveness**: [sidecar.mjs](../../frontend/design-desktop/src/sidecar.mjs) picks the decode thread based on verified total length; the SQLite worker owns chunk assembly, full JSON parse, and document serialization while the main thread still validates chunk envelopes, offsets, and byte budgets, applies stdout backpressure while decoding, preserves receipt ordering, and never publishes later successes after a failure.
3. **Native transport**: Backend and preparation processes share [document_transport.rs](../../design-studio/crates/design-runtime/src/document_transport.rs), borrowing JSON fields, decoding directly into destination buffers, and reusing existing C SIMD canonical Base64 checks while preserving per-process line caps, chunk ordering, padding, and arrival-sized allocation.
4. **Edit snapshots**: Reuses key ordering on certified immutable transform chains while keeping plain objects, own properties, and frozen semantics. Active previews are reused only when editor, source snapshot, and every matrix match verbatim and are invalidated on commit. Negative zero and component-reference owners fall back conservatively.
5. **GPU & CPU opt-in switches**: `VITE_DESIGN_SPARSE_VERTEX_UPLOAD=1` attempts segmented writes (up to 8 segments via IEEE bit comparison, falling back to single write if too dense/fragmented and dropping mirrors on failure) on same-size display vertex buffers only (never readback, HDR, or software reference). `CORE_TILE_SERIAL_SCANLINES=1` suppresses inner scanline threading when outer native tile workers are already parallel. Both remain default-off with cancellation, sampling, shaders, and memory budgets unchanged.
6. **Format & render modules**: [archive.rs](../../design-studio/crates/design-kernel/src/interop/archive.rs) shares ZIP32 directory preflight between enumeration and extraction while rejecting budget overflow, forged lengths, duplicate paths, and symlinks. FIG rewrites read the archive once and native imports move decoded image buffers directly. [suffix-demand.ts](../../frontend/design-client/src/kernel/gpu/suffix-demand.ts) was extracted out of the renderer keeping exports unchanged.

## Local Comparison Results

Measured 2026-12-11 on macOS 26.3 arm64 (Apple M2 Pro, 16 GiB, Node 26.0.0, Bun 1.4.0, Rust 1.99.1, Electron 44.7.0). Round 1 compared an unmodified local baseline checkout; rounds 2–3 exported fresh baseline trees from the same commit. Concurrent builds ran during all three rounds (round 3 under lighter load), so absolute times should not be compared across scales or rounds.

| Observation | Baseline | Candidate | Interpretation |
| --- | ---: | ---: | --- |
| External WASM input edits change reuse key | 0 / 2 | 2 / 2 | Positive controls on two Rust sources still pass |
| Max line length on exact 68 MiB request (incl. newline) | 71,303,169 B | 1,398,189 B | All 68 candidate frames stay within cap |
| Base64 length validation on 1 MiB raw data | 1.726 ms | 0.250 ms | 41,472 differential checks match; validation only |
| First + last vertex word edited | 4,194,304 B | 8 B | 1 write -> 2 writes; standalone hardware WebGPU matches |
| Synthetic scanline task across 4 parallel tiles | 17.001 ms | 5.901 ms | Extra-thread rows 1,536 -> 0; float bits identical |
| Native FIG image handoff (4 MiB total) | 2.855 ms | 0.004 ms | All 8 buffer addresses preserved; ownership handoff only |

Both builds used `desktop-dev` with standard SIMD (`1a060aa15c5d` vs `d38bf7799f44`). All 36 WASM outputs (865,613 bytes total) matched byte-for-byte (combined SHA-256 `1435d9331317cecc5318592e0bf174332113f86ae3d3d5ead74b1c7a386c5c82`). Hardware WebGPU runs reported `fallback=false` with identical 16,384-byte frames (`e34cc7ad29500a40183ea7a3103ae9ba1b2c7d54c67e907eb687aaba28286e06`).

### Local Pose Publishing

Same-process medians (`baseline -> candidate`, ms, 16 trials per scale per side):

| Nodes | Round 1 | Round 2 | Round 3 | Round 3 Repeated Same Input |
| ---: | ---: | ---: | ---: | ---: |
| 3,000 | 7.49 -> 5.27 | 3.63 -> 0.94 | 2.46 -> 0.92 | 2.53 -> 0.016 |
| 20,000 | 447.75 -> 127.26 | 126.35 -> 38.77 | 37.36 -> 8.90 | 34.36 -> 0.024 |
| 40,000 | 84.69 -> 25.78 | 494.57 -> 150.48 | 76.71 -> 21.01 | 81.56 -> 0.024 |

### Response Decode Tradeoffs

Medians across 6 trials per side (ms). `64 MiB` fits in 1 frame; `64 MiB + 1 B` splits into 65 frames. Final-frame synchronous call and final-frame-to-document-ready overlap and must not be added:

| Response Size | Round | Final Frame Sync Call | Final Frame to Document Ready |
| --- | ---: | ---: | ---: |
| 64 MiB | 1 | 0.21 -> 6.80 | 1,815 -> 2,403 |
| 64 MiB | 2 | 0.17 -> 15.37 | 2,835 -> 2,803 |
| 64 MiB | 3 | 0.07 -> 0.84 | 891 -> 782 |
| 64 MiB + 1 B | 1 | 1,384.51 -> 7.57 | 2,241 -> 3,179 |
| 64 MiB + 1 B | 2 | 1,033.51 -> 1.86 | 1,454 -> 1,852 |
| 64 MiB + 1 B | 3 | 684.31 -> 2.09 | 1,128 -> 1,053 |

Chunked responses improve **main-thread responsiveness**, while end-to-end wait increased +42% / +27% in rounds 1–2 and dropped -7% in round 3 (process CPU rose 178.7 -> 234.7 ms and 197.3 -> 250.2 ms due to worker handoff). This synthetic test excludes disk I/O, Rust work, earlier chunks, and real first-frame paint.

## Re-Running Probes

Run from the candidate repository root with matching client/desktop dependencies, Rust toolchain, and `wasm-bindgen-cli`. `BASE` points to a checked-out baseline repository root with installed frontend dependencies. Runs execute in A, B, B, A order dropping the first warmup pair:

```sh
node tools/architecture-probes/paired.mjs "$BASE" pose
node tools/architecture-probes/paired.mjs "$BASE" transport
python3 tools/architecture-probes/inputs.py
node tools/architecture-probes/bench.mjs framing
python3 tools/architecture-probes/scanners.py
python3 tools/architecture-probes/fig-images.py
```

### Float, PNG, Device & Parallel Verification

Build both WASM kernels identically with `python3 design-studio/scripts/build-web.py --profile desktop-dev --if-stale`:

```sh
node tools/architecture-probes/precision.mjs \
  "$BASE/frontend/design-client/src/generated/design-kernel" \
  frontend/design-client/src/generated/design-kernel
node tools/architecture-probes/bench.mjs geometry
frontend/design-desktop/node_modules/.bin/electron tools/architecture-probes/electron-geometry.cjs
cargo run --offline --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml \
  -p futureox-design-color --example nested_bands
```

- `precision.mjs` compares 36 non-empty WASM outputs byte-for-byte across three zoom levels (analytic, Figma, and software raster RGBA/PNG plus out-of-gamut linear float, Display-P3, and Rec.2100 PQ PNG).
- `electron-geometry.cjs` uses a temporary local profile and real WebGPU device on a minimal two-triangle 4 MiB vertex-buffer scene (not full editor acceptance).
- `nested_bands` compares 4 parallel 512x512 synthetic CPU tiles bit-for-bit across float channels with inner scanline threading on vs. off.

## Regression Scope & Promotion Gate

At the time of capture, repo contracts (0 violations), entrypoints (25), render contracts (108), MCP (210), renderer contracts (55), client typecheck, desktop transport/capacity tests, WASM build tests, targeted Vitest suites, and Chromium Headless Shell 153 `test:render-alignment` (89/89 with sparse upload off and on, max channel delta 0) passed. Full Rust workspace, full continuous editor gestures, cross-platform release, and signing acceptance were not run.

Never promote an experimental switch from a single micro-benchmark. Before altering default display paths, validate real-window frame intervals, release-to-exact settle, and pixel hashes under [DRAG_FRAME_BUDGET_GATES.md](../../docs/testing/DRAG_FRAME_BUDGET_GATES.md) and test cross-platform behavior separately.
