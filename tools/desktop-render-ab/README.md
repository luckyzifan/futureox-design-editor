# Electron Large-File Render A/B Harness

Evaluates independent experimental switches and render optimizations in the real Electron desktop editor: first confirming whether the target code path executed work, then comparing interaction latency on identical pixels. Diagnostic counters exist only in local test builds.

## 2026-12-11 Experimental Switch Baseline

**Both experimental switches stay default-off.** Tested at `e5af3476a` on a 958-node artboard from a 228.1 MiB Sketch file, a 20,082-node decoded FIG file, and a 752-node Sketch control on Apple M2 Pro (12-core, 16 GiB, macOS 26.3, Electron 44.7.0, 1280x820 content area, DPR 2; Vite production build, `desktop-dev` WASM/native; host 1-minute load 11.54–26.98):

- **GPU sparse vertex upload**: Checked 211 / 209 / 202 times across the three docs with max vertex input length 0, triggering 0 sparse segmented writes and saving 0 bytes (curve buffers separately uploaded 217.4 MiB). Standalone hardware WebGPU positive control editing two words of a 4 MiB buffer reduced upload bytes from 4,194,304 to 8 with identical 16,384-byte RGBA readback.
- **CPU serial inner scanlines**: Hit only on FIG (60 multi-threaded tile batches, 240 workers, 1,674 threshold hits). Pixels matched, but only 2 of 6 pairs were faster; combined median interaction rose from 3,368.20 ms (off) to 3,856.55 ms (on, +14.5%), and worst release-to-exact latency worsened in all three groups.
- **Pixel exactness**: Across 8 complete A/B groups (32 processes, 288 checkpoints), all 216 same-backend RGBA hash comparisons matched byte-for-byte.
- **Incomplete case**: Large Sketch CPU zoom 50% -> 200% timed out at 180 s both off and on (addressed in the follow-up section below).

### Same-Scene Switch Comparison (ms, off -> on)

| Scenario | Open | Interaction | Interaction Delta | Pair Deltas | Worst Release Settle |
| --- | ---: | ---: | ---: | ---: | ---: |
| GPU Sketch large artboard | 8796.1 -> 5719.6 | 1660.3 -> 1876.5 | +13.0% | 204.0 / 228.2 | 13.7 -> 14.9 |
| GPU FIG | 18837.3 -> 14266.4 | 3822.6 -> 2902.8 | -24.1% | 137.7 / -1977.1 | 158.7 -> 49.8 |
| GPU Sketch control | 2918.1 -> 2617.0 | 2917.7 -> 2913.3 | -0.1% | -1068.6 / 1059.9 | 12.3 -> 23.2 |
| CPU FIG m2 | 21024.2 -> 15742.6 | 5663.8 -> 3611.7 | -36.2% | -1754.1 / -2350.1 | 273.7 -> 352.2 |
| CPU FIG m3 | 15431.7 -> 18553.9 | 3368.2 -> 5197.6 | +54.3% | 1431.9 / 2226.8 | 210.8 -> 722.9 |
| CPU FIG m4 | 9861.1 -> 13546.0 | 1882.4 -> 3339.0 | +77.4% | 2008.6 / 904.6 | 133.4 -> 567.0 |
| CPU Sketch low zoom | 12880.3 -> 8099.8 | 5544.0 -> 4979.2 | -10.2% | 1017.9 / -2147.5 | 917.0 -> 792.7 |
| CPU Sketch control | 3758.6 -> 4266.7 | 7771.3 -> 8269.4 | +6.4% | 197.1 / 799.0 | 2733.9 -> 2641.6 |

See [architecture-probes](../architecture-probes/README.md) for the standalone hardware upload and synthetic CPU tile probes.

## CPU 200% Timeout Fix Retest

At `63b0f18ff`, switching `art` from 50% to 200% exceeded the 256 MiB compositing budget on CPU twice (hitting the 180 s test timeout). Striping eligible nested file-bitmap groups horizontally inside native `render_cpu_frame` while keeping exact bounds, mip levels, masks, blend order, and budgets resolved the timeout at `66a146270` (1280x820 window, DPR 2, 1370x1564 canvas at 200%):

| Metric | Before Fix | After Fix |
| --- | ---: | ---: |
| 50% -> 200% | 180 s timeout | 5/5 ready, median 1,428.1 ms |
| 200% peak compositing ledger | 450.1 MiB (512 MiB reference) | 168.1 MiB (-62.7%) |
| Shaded pixels / cumulative surface pixels / layers | 17,965,105 / 62,115,800 / 167 | 17,965,105 / 62,115,800 / 167 |

All 274 full-frame RGBA hash comparisons matched byte-for-byte (`53325dc4eb39bf47a40073ad2e4e762b0ebbb359a5ca6c71790fdf92e7426be2` at 200%). Re-verify with `node tools/desktop-render-ab/matrix.mjs zoomfix cpu art`.

## 3200% Glass & 752-Node Sketch Retests

### Exact Filter Support & Tiles at 3200% Glass (`f0a563d2f` -> `c72a60831`)

Tracing exact refraction, dispersion, bilinear neighbor, and Gaussian filter footprints for single analytic glass layers reduced corner direct-draw and tile-stitch deltas vs. uncached reference from 1,070 and 1,064 differing channel bytes down to **0**, and WASM readback vs. PNG deltas from 1,016 down to **0**, while accelerating direct draw from 2,991.44 ms to 627.27 ms (-79.0%) and tile stitch from 2,431.38 ms to 1,622.80 ms (-33.3%) within the 256 MiB budget.

### 752-Node Sketch Return-Pan Optimization

Retaining both start and latest pan frames inside the existing 2-slot / 32 MiB cache eliminated unnecessary reverse-pan filter overdraw (219 -> 60 device px). Across 8 alternating real-window runs each:
- Swapping only `design-prepare`: total interaction 19,709.4 -> 14,134.6 ms (-28.3%), return pan 6,227.2 -> 569.2 ms.
- Full builds: total interaction 9,035.5 -> 5,288.8 ms (-41.5%), return pan 3,130.1 -> 278.1 ms.
- All 189 full-frame RGBA hash comparisons matched byte-for-byte.

### 3200% Glass Peak Compositing Memory & CPU Ray/Filter/Dispersion Series

Follow-up commits progressively reduced peak compositing memory and CPU wall time on the 640x480 DPR 1 3200% glass fixture in visible Electron 44.7.0 CPU windows (Apple M2 Pro, macOS 26.3, `desktop-dev` `design-prepare`, zero differing RGBA bytes across every check):

1. **In-place blur buffer handoff** (`245467498` -> `d0368665e`, Electron `536b43e36` -> `a847b0575`):
   - Peak compositing memory: corner 94.7 -> 55.6 MiB (-41.3%), edge 95.9 -> 56.8 MiB (-40.8%), interior 99.5 -> 59.7 MiB (-40.0%).
   - Exact display P50: corner 661.5 -> 453.0 ms, edge 659.4 -> 469.3 ms, interior 288.5 -> 258.0 ms (0 diff pixels across 24 frames).
2. **Ray-sampling bounds & single-channel dispersion** (`484343334` -> `21b95b98c`):
   - Native process CPU P50: corner 809.2 -> 663.6 ms, edge 870.7 -> 708.4 ms, interior 615.5 -> 604.5 ms (peak memory unchanged to the byte; 0 diff pixels across 48 wall-clock + 24 CPU frames).
3. **Low-load retest (#2485) & per-pass regional box filter** (`c4ad336a8` -> `#2485` -> `4d1037a5c`, >=67% host idle):
   - Exact display P50: corner 350.8 -> 226.4 -> 180.4 ms, edge 342.8 -> 259.5 -> 226.2 ms, interior 144.7 -> 156.5 -> 111.6 ms (18 frames bit-exact; exact byte peaks 58,277,328 / 59,519,760 / 62,602,896).
4. **Precomputed dispersion weights & shared/1D interpolation** (`bb782d7d0` -> `6e98e0c2f`, 4 alternating A/B rounds at >=67% idle):
   - Exact display P50: corner 186.4 -> 146.9 ms (-21.2%), edge 235.0 -> 171.9 ms (-26.9%); native draw P50 corner -22.0%, edge -28.0% (16 frames bit-exact; full kernel `--lib` 1114 passed, 0 failed, 9 ignored).

## Re-Running the Matrix

Requires a desktop session, hardware WebGPU, installed desktop dev dependencies, Rust toolchain, and Git LFS fixtures in a fresh isolated worktree:

```sh
export CARGO_BUILD_JOBS=2 RUST_TEST_THREADS=2
python3 design-studio/scripts/build-web.py --profile desktop-dev --if-stale
node tools/desktop-render-ab/renderer.mjs
python3 tools/desktop-render-ab/native.py desktop-dev
node tools/desktop-render-ab/renderer.mjs stage
node --test tools/desktop-render-ab/compare.test.mjs
node tools/desktop-render-ab/matrix.mjs m2 gpu art
node tools/desktop-render-ab/matrix.mjs m2 gpu dense
node tools/desktop-render-ab/matrix.mjs m2 cpu dense
node tools/desktop-render-ab/matrix.mjs m1 cpu art
node tools/desktop-render-ab/matrix.mjs m2 cpu art-low
node tools/desktop-render-ab/matrix.mjs m2 cpu icons
node tools/desktop-render-ab/matrix.mjs m4 gpu icons
node tools/desktop-render-ab/matrix.mjs m3 cpu dense
node tools/desktop-render-ab/matrix.mjs m4 cpu dense
```

- `art`: 239,179,555-byte Sketch fixture, third artboard on the first navigation page; `art-low` separately tests 25%/50%/100% zoom without masking 200% failures.
- `icons`: 5,013,257-byte, 752-node Sketch control.
- `dense`: 649,304-byte compressed FIG fixture (15 pages, 20,082 decoded nodes).
- Inputs must match SHA-256 digests in [manifest.json](../../testing/fixtures/user-regression-20261109/manifest.json). Host pins 768 MiB document allowance and 1,024 MiB GPU working budget.
- Groups run serially in off, on, on, off order, writing content-free results under `.local/ab/results/` (no screenshots, document payloads, node IDs, or raw errors). Always pick a new label on reruns; never splice partial groups.

## Readings & Verdict Rules

Interaction time sums two 16-step Space-pan drags (96x64 CSS px round-trip), three zoom steps (50%, 200%, 100%), arrow-key nudge, and undo from dispatch to sharp frame (readback, validation, save, and exit sit outside timed intervals). rAF P95 measures page callback cadence, not physical display FPS; this workload differs from [DRAG_FRAME_BUDGET_GATES.md](../../docs/testing/DRAG_FRAME_BUDGET_GATES.md).

Checkpoints require visible non-preview frames, matching camera/DPR, hardware WebGPU (`fallback=false`) on GPU runs, non-blank validation via [window.mjs](../../frontend/design-desktop/test/desktop-review/window.mjs), and SHA-256 RGBA equality across same-backend switch toggles. `observed` requires measurable byte savings or blocked nested scanlines on both `on` rounds; `bothPairsFaster` requires both adjacent pairs to improve. Independently verify any 4-file group with:

```sh
node tools/desktop-render-ab/compare.mjs .local/ab/results/m2-?-gpu-?-art.json
```
