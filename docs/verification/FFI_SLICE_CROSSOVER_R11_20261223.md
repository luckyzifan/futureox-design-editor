# Cross-language FFI slice size, crossover, and concurrency round R11 · 2026-12-23

## Scope and method

- Base: `origin/main` `50df0c585`; branch `perf/r11-ffi-slices-1223`; isolated worktree `ffi-slice-perf-r11`.
- Platform: Apple Silicon (macOS arm64), Rust 1.99.1, `--profile desktop-dev`, `--locked --offline`.
- Five parallel read-only agent audits covered Rust↔native C/C++/asm, JS/TS↔WASM/worker, desktop IPC/stdio/shared-memory, Rust concurrency/chunking, and a full cross-language threshold inventory. Every edited path was checked against the live open-PR exclusion list (final snapshot: 85 open PRs / 589 paths, including open #5635); no claimed file was modified.
- Measurements below are host microbenchmarks, not real-GPU Electron/mobile acceptance. Every optimization was paired with differential/bit-exact or byte-identical tests.

## Measured FFI crossover points (native call vs Rust scalar, Apple arm64)

Each call location has a different crossover, matching the audit finding that fixed slice thresholds cannot be shared blindly. `ratio = scalar_time / native_time`; ratio > 1 means native wins.

| FFI location | Measured crossover / behavior | Decision |
|---|---|---|
| `exact_line_by_exponents` | scalar wins 1–3 samples (ratio 0.55–0.69), native wins ≥4 (2.0–9.1x by 12+–1024) | scalar cutoff `< 4` |
| `box_blur_exact_rgba_line` / `alpha_line` | native wins all 1–1024 (3.1–5.1x) | no scalar cutoff |
| `shade_solid_normal_masked` / `fill_opaque_solid_masked` | native wins all 1–1024 (1.3–2.9x) | no scalar cutoff |
| `surface_alpha_all_finite` | scalar wins ≤4 (0.38–0.69), near equal 6–8, native wins ≥8–12 (1.26–2.1x) | scalar cutoff `< 8` |
| `shadow_alpha_tint_row` | native wins all 1–1024 (2.0–4.1x) | row kernel unchanged; multi-row batch added |
| `simd_aabb_intersect_soa` | scalar wins 1–6 (0.77–0.87), native wins ≥8 (1.9–6.2x) | existing cutoff `8` confirmed optimal |
| `morton_encode_2d_batch` | scalar wins 1–12 (0.63–0.96), native wins ≥16 (1.4x) | existing cutoff `16` confirmed optimal |
| `f32_all_finite` | scalar wins <12–15, native wins strongly from 16 (3.1x) | scalar cutoff `< 16` |
| `f32_straight_rgba8` | scalar ≤11, native wins from 16 (1.45x at 16, 4.8x at 1024) | scalar cutoff `< 12` |
| `premultiplied_srgb8_batch` | scalar wins 1–15 (0.57–0.94), native wins ≥16 (2.5x) | threshold raised `4 -> 16` |
| `apply_tint_pixels` | scalar wins 1 pixel (0.58), native wins ≥2 (1.7–8x) | scalar cutoff `< 2` |
| `diff_span_4b` | clean scan native wins ≥16; dirty scan native wins ≥32 | scalar cutoff `< 32` bytes (worst case) |
| `diff_f32_words` | changed scan scalar wins through 16 words, native wins ≥32 words | scalar cutoff `< 32` words |
| `unorm8_to_f32_slice` | scalar wins ≤12, native wins ≥16 (2.1–4.2x) | scalar cutoff `< 16` bytes |
| `unorm8_to_f32_vec` | allocation-inclusive scalar wins 1 byte only, native wins ≥2 | scalar cutoff `< 2` bytes |
| `bilinear_row_certified` / `bilinear_certified_rgba` | native wins all tested lengths (3x row, 3x single pixel) | no cutoff |
| `sha256_digest` / `sha1_digest` | hardware FFI wins all lengths (4.5–6.8x SHA-256, 2.1–2.9x SHA-1 vs Rust scalar) | no cutoff |
| Base64/JSON plain-ASCII prefix (`16..=` wrapper) | native wins all ≥16, scalar wins below; wrapper threshold 16 already optimal | caller-side guard only |
| `pack_pose_packet` two-block LZ4 | single wins 256 KiB (0.80x); two-block wins 512 KiB (1.23x), 1 MiB (1.51x), 4 MiB (1.76x), 8 MiB (1.89x), 32 MiB (1.92x) | threshold lowered `8 MiB -> 512 KiB` |

## Changes

### FFI call thresholds and buffering

- `design-native-accel/src/scanline_simd.rs`: scalar fallback for `<4`-sample exponent checks.
- `design-native-accel/src/surface_ops_simd.rs`: scalar fallback for `<8`-pixel alpha finiteness checks; added `shadow_alpha_tint_rows` batched wrapper.
- `design-native-accel/src/vector_color_simd.rs`: per-function cutoffs (`f32_all_finite <16`, `f32_straight_rgba8 <12`, `premultiplied_srgb8_batch >=16`).
- `design-native-accel/src/gpu_buffer_simd.rs`: per-call cutoffs for dirty spans/word scans and unorm slice/vec conversions (`<32` bytes, `<32` words, `<16` bytes, `<2` bytes respectively).
- `design-native-accel/src/bilinear_tint_simd.rs`: single-pixel tint stays on Rust scalar; ≥2 uses native.
- `design-native-accel/src/sha256_hw.rs`: `Sha256Stream::update` buffers sub-block appends in Rust (`len < 64 - filled`), crossing to C only for full blocks/finalize; state/`Clone`/`length` semantics unchanged.
- `design-native-accel/csrc/surface_ops_simd.c`: added strided multi-row shadow tint wrapper; `design-kernel/src/renderer/linear_shadow.rs` now batches all translated rows into one FFI call (single row keeps direct row kernel).
- `design-kernel/src/snapshot.rs`, `binfmt.rs`, `design-desktop-backend/src/lib.rs`: guard JSON plain-ASCII SIMD scan on a plain leading byte, avoiding one FFI call per terminator/escape/non-ASCII byte while keeping byte-exact length/serialization logic.

### Slice reuse and batching

- `design-runtime/src/document_transport.rs`: canonical chunk parser fuses backslash/UTF-8 checks into one SIMD plain-ASCII scan; added `chunk_into` reusing one frame buffer; added parity test.
- `design-desktop-backend/src/runtime.rs`: large chunked response writer reuses one chunk frame buffer across all 1 MiB slices instead of allocating a fresh frame per chunk.
- `design-kernel/src/prepare_bin/mod.rs`: lowered two-block parallel LZ4 pose threshold to 512 KiB based on measured crossover; added round-trip/split parity test.
- `design-kernel/src/box_filter/box_alpha.rs` + `box_filter.rs`: unit-alpha bounded box-filter path now enters the bounded `scanline_parallel` worker pool for large surfaces (horizontal row bands and vertical column bands), mirroring the RGBA scratch admission and cancellation probes; tight budgets/ForceSerial fall back to existing serial path.
- `frontend/design-client/src/kernel/scene-image-hydration.ts`: pass only the requested sub-band rows to `srgb8_band_window` instead of copying the entire cached band across JS→WASM; cache keys/fallback/ICC behavior unchanged.
- `frontend/design-client/src/home-artboard-preview-worker.ts`: transfers the owning PNG result buffer via `ownedTileBuffer` without an extra full `slice()` copy.

## Measurements

- **Parallel unit-alpha box filter**, bits equal to serial; 512²/1024² × radius 2/8/32 × horizontal/vertical:
  - 512² speedups **3.13–4.69x** (e.g. radius 8 horizontal 0.862→0.204 ms, vertical 1.150→0.317 ms).
  - 1024² speedups **3.06–4.03x** (e.g. radius 8 horizontal 2.952→0.732 ms, vertical 4.746→1.533 ms).
- **SHA-256 stream buffering** (8 updates then finalize):
  - 1-byte updates **56.5→38.1 ns** (1.48x), 3-byte **61.3→41.7 ns** (1.47x), 8-byte **74.5→51.2 ns** (1.46x), 16-byte **92.2→73.8 ns** (1.25x); 32/63/64-byte workloads unchanged (full-block boundary).
- **Document transport**:
  - Canonical chunk accept 64 KiB raw (87,494-byte frame): min **0.0271→0.0196 ms**, median **0.0312→0.0224 ms** (~1.39x).
  - 1 MiB raw (1,398,216-byte frame): min **0.1765→0.1535 ms**, median **0.2108→0.2015 ms**.
  - `chunk_into` reuse for 64 MiB (64 chunks): alloc min **4.279 ms** / median **5.148 ms** → reuse min **3.459 ms** / median **3.739 ms** (~1.24x min / 1.38x median).
- **Pose packet**: two-block vs single as listed in crossover table; threshold lowered to 512 KiB (1.2–1.9x in 0.5–32 MiB).
- **JSON guard**: 479 KiB document with CJK/emoji/quotes/escapes length scan **0.8275→0.2841 ms** (2.91x), identical 478,901-byte result.
- **Linear shadow multi-row batching**: narrow 8-pixel rows 4/16/64/256 rows **1.23x/1.31x/1.32x/1.37x** faster; 16 rows × 64 pixels **1.30x**; wide 512-pixel rows neutral within ~4% noise; single row bypasses the batch wrapper.
- **PNG band sub-slice**: 2048×512 band window of 64 rows copies **4,194,304→524,288 bytes** (8x less) and call time **0.135→0.071 ms** (~1.9x); new 256-row-band parity test checks bit-identical output for windows in both bands.
- **Home preview**: removes one PNG-sized buffer allocation/copy per preview worker reply; worker reply bytes verified by existing preview tests.

## Verification run (this worktree)

- `node scripts/check-repo-contracts.mjs` → PASSED (0 violations).
- `node scripts/check-ratchets.mjs` → PASSED (15 held/fell, line budgets respected; no new `allow` ratchets).
- `node scripts/check-native-memory-safety.mjs` → PASSED (ASan/UBSan).
- `cargo test --locked --offline --profile desktop-dev -p futureox-design-native-accel --lib` → 86 passed; `--tests` → passed.
- `cargo test ... -p futureox-design-color --lib` → 86 passed (includes new parallel-alpha parity/budget test).
- `cargo test ... -p futureox-design-runtime --lib` → 63 passed (includes new `chunk_into` parity test).
- `cargo test ... -p futureox-design-desktop-backend --lib recovery` → 18 passed; `--lib runtime` → 7 passed.
- `cargo test ... -p futureox-design-kernel --lib linear_shadow` → 2 passed; `snapshot` → 16 passed; `binfmt` → 16 passed; `pose_block` → 2 passed.
- `bun run --cwd frontend/design-client typecheck:build` → exit 0.
- `bun run --cwd frontend/design-client test src/kernel/scene-image-hydration.test.ts src/home-artboard-preview.test.ts src/kernel/tile-readback-transfer.test.ts` → 48 passed.
- `git diff --check` → clean.

Not verified on this host: real-GPU/Electron frame timing/readback, real Windows/Linux/Android/iOS FFI paths, full workspace test suite. Cross-target C syntax/compile checks and native memory safety cover the changed C unit, but do not replace real-device acceptance.
