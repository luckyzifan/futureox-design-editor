# Native / architecture performance round R10 · 2026-12-23

## Scope

- Base: `origin/main` `50df0c585`; branch `perf/r10-native-arch-1223`.
- Platform: Apple Silicon (macOS arm64), Rust 1.99.1, `--profile desktop-dev`, `--locked --offline`.
- All edited paths were checked against both the initial exclusion snapshot and the latest live open-PR list (73 open PRs / 497 claimed paths at final check); no claimed path was modified. Cargo dependencies/lockfile, `build.rs`, `lib.rs`, and claimed native/GPU/CSS files were left untouched.
- This is a pure-local desktop optimization round; no collaboration/Web surface was added. Exact output, rounding, serialization order, fail-closed admission, and native memory safety were preserved.

## Changes

### Native asm / SIMD / C++

- `design-studio/crates/design-native-accel/csrc/aarch64_blur_pixel_kernels.S`:
  - Added AArch64 leaf kernels `futureox_asm_aarch64_mipmap_byte_2x2` (two adjacent 2×2 byte-domain outputs per iteration: finite-check, clamp, ×255, round-ties-even, ordered sum, ×0.25, compensated exact `/255`) and `futureox_asm_aarch64_mipmap_linear_2x2` (ordered four-tap sum starting from `+0.0`, ×0.25). Both use only AAPCS64 caller-saved registers and return failure before writing a non-finite pair so the C++ caller recomputes through the existing exact scalar path.
- `design-studio/crates/design-native-accel/csrc/image_mipmap_simd.cpp`:
  - Wired both AArch64 kernels into the tight mipmap native path for full 2×2 rows/even column pairs, retaining scalar/NEON/SSE2 tails and whole-image fallback on non-finite input. The fallback overwrites every byte of partially written output.
- `design-studio/crates/design-native-accel/csrc/unorm255_simd.hpp`, `gpu_buffer_simd.cpp`, `box_blur_simd.cpp`:
  - Added the exact compensated NEON reciprocal-correction helper for unsigned-byte→f32 lanes and replaced portable NEON `vdivq_f32(..., 255)` loops with it. This targets non-asm AArch64 builds (Windows ARM64) while the AArch64 assembly/AVX paths stay unchanged. Inputs are only +0.0/positive integers from unsigned byte conversion, so no signed-zero blend is needed.
- `design-studio/crates/design-native-accel/src/image_mipmap_simd.rs`:
  - Added tight byte/linear parity tests across odd/even sizes/tails and a destination-untouched check on invalid dimensions.
- `design-studio/crates/design-gpu/src/serve_protocol.rs`:
  - Chunked `loadChunk` decoding now validates and decodes once through `canonical_base64_decode_append` directly into spare capacity, removing the separate canonical scan and `Vec::resize(..., 0)` zero-fill. Added canonical trailing-pad-bit rejection tests (`AB==`, `YR==`).
- `design-studio/crates/design-desktop-backend/src/large_document/opening.rs`:
  - Opening preview reads no longer clone the whole `Catalog` on every poll; only the emitted slice/pages/bounds are copied under the lock.

### Rust architecture / allocation cleanup

- `design-kernel/src/font.rs` / `pdf_import.rs`: PDF text import reads the cached `Arc<TextLayout>` via `node_measure_shared` instead of deep-cloning a full layout per text operator.
- `design-kernel/src/text_model.rs`: ASCII text validation uses byte length as the UTF-16 code-unit count fast path.
- `design-kernel/src/renderer/pan_pixels.rs`: integer pan shift uses direct directional loops instead of allocating a boxed dynamic iterator per pan.
- `design-kernel/src/scene.rs`, `navigation_image.rs`: multi-megabyte data-URI dedupe/LOD maps use the existing `foldhash` dependency instead of SipHash.

### Desktop JS / worker boundaries

- `frontend/design-desktop/src/workspace-sqlite-worker.mjs`: deflated document JSON is validated once after frame copy (streaming UTF-8 + SWAR validation), removing the duplicate full-document validation pass.

### Shaders (WGSL)

- `frontend/design-client/src/kernel/gpu/compositor-solid-shaders.ts`: replaced eager `select(at(...), integerSample(...))` on both analytic-solid miss paths with explicit branches so the unchosen texture path (four extra `at` loads for `integerSample`) is not evaluated.
- `frontend/design-client/src/kernel/gpu/texture-prefix.wgsl`: non-box `prefixScan` returns immediately after the acceptance barrier when `scanAccepted == 0`, skipping all Blelloch barriers/stores for declined lines.
- `frontend/design-client/src/kernel/gpu/canvas-texture-filter.ts`: `texPerlin` computes `seedPlan(channel, octave)` once and passes it to all four `texGrad` calls (6 instead of 24 evaluations per fragment).
- `frontend/design-client/src/kernel/gpu/solid-bins.wgsl.ts`: replaced dynamic `vec2<u32>` component writes in the binning loop with two scalar accumulators and one construct (FXC/Naga-safe, removes select-chain lowering).

### CSS / production build

- `frontend/design-client/vite.config.ts`: target pinned Electron 44.7.0's Chromium 152 (`target: 'chrome152'`) and disable the Vite modulepreload polyfill. This shrinks production CSS (avoiding unnecessary lowering) and JS without changing runtime semantics.

## Measurements (same host, before vs after)

Benchmarks are microbenchmarks, not real-GPU Electron acceptance.

- **Tight mipmap, 2048×2048 RGBA f32 → 1024×1024** (`image_mipmap_simd.cpp`, 5 runs each):
  - linear: baseline min **2.281 ms** → new min **2.207 ms** (~3.2% faster; input bandwidth bound).
  - byte-domain: baseline min **3.531 ms** → new min **2.436 ms** (~1.45× faster, 31% lower).
  - Exact parity: standalone A/B diff against the baseline C++ over widths/heights 1..34, special bits, all `-0/+0` blocks, and 1024² random data → bit-identical outputs; `futureox-design-color` special-bit test passed.
- **Portable NEON unorm conversion compiled without `FUTUREOX_HAVE_AARCH64_ASM`** (4096 pixels × 1000 reps in-cache, 15 runs, min; this is the Windows/non-asm ARM64 path, not the macOS asm path):
  - `unorm8_to_f32`: baseline **1.71–1.80 ms** → new **1.15 ms** (~1.5× faster).
  - `premultiplied_srgb8_to_f32`: baseline **2.21–2.23 ms** → new **2.08 ms** (~1.06× faster).
  - Standalone exhaustive byte/tail parity harness printed `ok`; Rust `box_blur_simd`/`gpu_buffer_simd` tests passed.
- **Chunked `loadChunk` core decode, 16 MiB raw / ~21.3 MiB canonical base64** (old scan+zero-fill+decode vs new `canonical_base64_decode_append`, 9 iterations):
  - baseline min **2.848 ms**, median **2.983 ms** → new min **1.408 ms**, median **1.626 ms** (~2.0× min, ~1.83× median faster).
- **Vite production build** (`VITE_SOURCEMAP=0`, 4 runs each, deterministic output bytes):
  - total CSS **758,116 → 707,897 bytes** (**−50,219 bytes, −6.62%**).
  - total JS **14,406,202 → 14,405,563 bytes** (−639); entry **1,196,152 → 1,196,101** (−51); linked preload JS −666 bytes; 8 preloads unchanged.
  - median build wall time **1305 ms → 1178 ms** (noisy shared host; directional only).
  - No `vite/modulepreload-polyfill` reference in either entry; output tests passed.
- **Shader changes**: verified by source-contract tests and Naga cross-backend shader suite (16 passed, 17 GPU-host tests ignored). No real-GPU timing/capture was available on this host; no GPU speedup is claimed.

## Verification run (this worktree)

- `node scripts/check-repo-contracts.mjs` → PASSED (0 violations).
- `node scripts/check-ratchets.mjs` → PASSED (15 held/fell, file line budgets respected).
- `node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs` → 45 passed.
- `node scripts/check-native-memory-safety.mjs` → PASSED (ASan/UBSan smoke).
- `cargo test -p futureox-design-native-accel --lib` → 87 passed; `--tests` → passed; `futureox-design-color --lib image_mipmap` → 9 passed.
- `cargo test -p futureox-design-gpu --lib serve_protocol` → 12 passed; `futureox-design-gpu --test suite_gpu_shaders` → 16 passed, 17 ignored (GPU host).
- `cargo test -p futureox-design-desktop-backend --lib opening` → 9 passed.
- `cargo test -p futureox-design-kernel --lib exact_viewport` → 21 passed; `text_model` → 5 passed. Broader runs each had one failure: `scene::storage_layout_tests::frozen_vector_capacity...` (untouched struct-size assertion) and `pdf_import::node_budget_is_enforced` (host-memory-scaled threshold; fixture expects a fixed 40k count). Counts: scene 56 passed/1 failed, pdf_import 33 passed/1 failed.
- `bun run --cwd frontend/design-client typecheck:build` → exit 0; `test:render-contracts` → 132 passed.
- Focused Vitest: 7 shader/contract files 50 passed; 6 texture-prefix files 64 passed.
- `bun run --cwd frontend/design-mcp test` → 264 passed.
- Node desktop tests (`workspace-sqlite-worker`, `renderer-bundle-coldstart`, `production-assets`, `build-inputs`) → 31 passed.
- Cross-target compile checks: x86_64 C++ syntax check passed for `gpu_buffer_simd.cpp`/`box_blur_simd.cpp`; AArch64 Linux and macOS assembly object compiles passed.
- `git diff --check` → clean.

Not verified on this host: real Windows ARM64 execution of the portable NEON path, real-GPU Electron/WebGPU frame timing or pixel readback, and full workspace `cargo test` (host time/build contention and unrelated environment failures above).
