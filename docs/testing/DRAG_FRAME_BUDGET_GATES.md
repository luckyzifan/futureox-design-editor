# Drag Frame Budget Gates (Benchmark Thresholds & Variants)

[Chinese (docs/zh)](../zh/verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md)

This document defines the threshold gates and scenario variants for `frontend/design-client/scripts/benchmark-nested-drag.mjs`: how metrics are measured, where thresholds originate, how to run the benchmark, and how verdicts are computed. Published targets come from performance report §8; metrics without a measured basis output `NOT_ASSERTED` rather than invented targets.

## Metric Definitions

| Metric | Definition |
| --- | --- |
| rAF interval P50 / P95 / max | Adjacent deltas (ms) between in-page `requestAnimationFrame` timestamps during drag gestures. P50/P95 use linear interpolation order statistics (R type 7) over merged warm samples. |
| `>25ms` count | Count of merged intervals strictly greater than 25 ms (stall count; exactly 25 ms is not a stall). |
| `releaseMs` | Per-round elapsed time from pointer-up (Node clock) to achieving the exact-frame contract (native-density `detailReady` GPU tile revision advance verified by `assertNativeZoomFrame`); gate checks the worst non-warmup round. |
| Pixel hash | SHA-256 of `canvas.kernel-compositor` on the post-release exact frame (requiring non-empty colored target pixels). |
| `firstReleaseMs` | First gesture after fit-to-view, reported separately from pointer-up to native-density exact frame. Independently gated at <=400 ms for 20,000-leaf `hand-pan` / `hand-pan-25` (and <=150 ms for 3,000-leaf `multi-100`) so warmup never hides cold-gesture stalls. |
| `displayHz` | Host refresh rate from Electron `screen.getPrimaryDisplay().displayFrequency`; when absent or non-positive/non-finite, treated as unknown and fails closed to asserting the 60 Hz tier only with an explanatory note. |

Each variant runs 3 gesture rounds with 24 real pointer steps per round. Round 1 is tracked separately (`firstReleaseMs`); rounds 2–3 are merged for rAF statistics and worst warm `releaseMs`. See `SAMPLING_METHOD` in `frontend/design-client/scripts/drag-benchmark-gates.mjs`.

## Threshold Sources (§8 Targets & Cold Large-Canvas Pan / Multi-Drag)

| Metric | Target | Effective Scope |
| --- | --- | --- |
| rAF interval P95 (60 Hz) | `<= 16.7ms` | `single` variant, 3000 leaves, 60 Hz tier |
| `>25ms` interval count | `= 0` | `single` variant, 3000 leaves, 60 Hz tier (§8 specifies 60 Hz) |
| rAF interval P95 (120 Hz) | `<= 8.3ms` | `single` variant, 3000 leaves, only when measured refresh rate `>= 100Hz` |
| `releaseMs` | 3000 leaves `<= 150ms`; 20000 leaves `<= 400ms` | All variants |
| `firstReleaseMs` | `<= 400ms` (20000 leaves `hand-pan` / `hand-pan-25`); `<= 150ms` (3000 leaves `multi-100`) | Checked independently within the same release budget |

Combinations outside this table (such as 300 leaves, rAF P95 on non-`single` variants, or spike counts on the 120 Hz tier) have no published measured basis; their target stays `null` and they print `NOT_ASSERTED` without affecting the verdict. Each run summarizes as `PASS` (at least one asserted check and all passed), `FAIL` (any asserted check exceeded its threshold), or `NOT_ASSERTED` (zero checks asserted).

## Usage

```bash
bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> {300|3000|20000} \
  [--variant=...] [--thresholds=off|report|strict] [--display-hz=60|120] [--json-out=/abs/report.json] [--trace-json]
```

- Requires `<checkout>/frontend/design-desktop/dist/build-manifest.json` matching the checkout's source fingerprint (verified via `buildInputs`).
- `--thresholds` (default `report`):
  - `report`: computes and prints `PASS`/`FAIL`/`NOT_ASSERTED`, never fails exit status.
  - `strict`: exits `1` when any asserted target is exceeded, and exits `3` when zero checks were asserted (all `NOT_ASSERTED`—an unasserted strict run must not pass).
  - `off`: skips gate evaluation entirely.
- `--display-hz=60|120`: explicitly selects a tier; requesting 120 Hz when the host reports nothing or `< 100Hz` fails closed to the 60 Hz tier and logs why.
- `--json-out`: writes structured JSON (variant, leaf count, `nodesTotal`, `displayHz`, `tierHz`, rAF P50/P95/max, `over25ms`, per-round and worst `releaseMs`, `firstReleaseMs`, pixel hash, sampling method, per-check gate verdicts) with no machine-local paths.
- Missing arguments, `--variant=bogus`, unknown flags, or invalid counts print usage and exit `2`. Pure policy functions (threshold table, quantiles, warmup dropping, tier selection, verdicts, exit codes, scenario plans) are unit-tested without a desktop build in `frontend/design-client/scripts/drag-benchmark-gates.test.mjs`.

## Variants

The default `single` variant preserves backward-compatible output (adding keys only). All variants share the same synthetic document generator (10 artboards x groups x colored mark + fill shapes, 100% original and redistributable):

| Variant | Document & Selection | Gesture | Post-Release Assertion |
| --- | --- | --- | --- |
| `multi-10` / `multi-100` / `multi-500` | Same as `single`; programmatically selects 1 mark + N-1 fills inside artboard 0's group | 3 rounds x 24 steps dragging selection | Uniform selection delta and preserved selection |
| `flow-dragout` | Adds a standalone vertical Auto Layout frame (96x260, 4 children), fits selection to the frame, then selects the last child | 3 rounds dragging child past frame left edge and back in | Exit rounds leave layout flow (absolute or reparented); return round re-enters flow |
| `alt-copy` | Same as `single` | 3 rounds Option/Alt-drag duplicate | Node count increments by exactly +1 per round; selection follows copy; original stays put |
| `cross-parent` | Same density as `single`; mark is a direct child of artboard 0; viewport fits artboards 0 and 1 | 3 rounds dragging mark to artboard 1 center and back | Reparents into artboard 1 on arrival and back to artboard 0 on return |
| `resize` | Same as `single`; viewport fits the mark's artboard | 3 rounds dragging bottom-right `resize-2` handle (`[40, -40, 40]` screen px diagonal) | Width and height grow/shrink matching drag direction |
| `hand-pan` / `hand-pan-25` | Same as `single` (20,000 leaves recommended; `hand-pan-25` starts at 25% zoom); empty selection, focused canvas | 3 rounds x 24 steps holding Space to pan | Camera viewport shifts; release timed to native-density exact frame |

`hand-pan` and `resize` follow the existing interaction helpers in `frontend/design-desktop/test/desktop-review/views.mjs` and the canvas `resize-2` handle.

## Historical Reference Records (Not Strict Gate Runs of This Script)

- [CPU leaf drag follow (2026-12-04)](../zh/verification/CPU_LEAF_DRAG_FOLLOW_20261204.zh-CN.md): Linux VM, software CPU presentation, single text leaf in `117.sketch`, rAF P50 16.7 ms / P95 16.8 ms with one 66.6 ms stall. Predates this gate script and does not represent desktop WebGPU.
- [Fast atomic refinement (2026-12-07)](../zh/verification/FAST_ATOMIC_REFINEMENT_20261207.zh-CN.md): macOS arm64 (M2 Pro, Metal WebGPU) ABBA test of zoom/pan refinement (`pSwaps = 1`, 14/14 frames bit-exact SHA-256). Covers zoom refinement rather than this benchmark's variants.

## Verification Scope & Re-Run Commands

On macOS arm64 (Electron 44.7.0, Metal WebGPU, 120 Hz display, `main` `17bd6a4fb` with release SIMD128 WASM), all variants were exercised with real pointer input, functional postconditions, and exact-frame pixel hashes. Run on a physical desktop GPU host:

```bash
node frontend/design-desktop/scripts/build.mjs --fast   # if dist is stale
for variant in single multi-10 multi-100 flow-dragout alt-copy cross-parent resize hand-pan; do
  bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> 3000 \
    --variant=$variant --thresholds=report --json-out=/abs/path/drag-3000-$variant.json
done
bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> 20000 \
  --variant=multi-500 --thresholds=report --json-out=/abs/path/drag-20000-multi-500.json
bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> 20000 \
  --variant=hand-pan --thresholds=strict --json-out=/abs/path/drag-20000-hand-pan.json
```

Collect data with `report` first, then switch to `strict` for regression gating; for 120 Hz gating, confirm `displayHz >= 100` before running `single`.

`hand-pan-25` zooms to 25% native-density exact frame and pans across three fresh positions (first and subsequent releases must finish within 400 ms on 20,000 leaves; opt-in candidate flag `VITE_DESIGN_ADAPTIVE_PAN_TILES=1` is recorded in `build-manifest.json`):

```bash
bun frontend/design-client/scripts/benchmark-nested-drag.mjs /absolute/checkout 20000 --variant=hand-pan-25 --thresholds=strict --json-out=/absolute/hand-pan-25.json
```

`multi-100` on 3,000 leaves separately gates both first and warm releases at <=150 ms to exact WebGPU frames (opt-in candidate flag `VITE_DESIGN_RIGID_SIBLING_SELECTION=1`, alternated against default builds):

```bash
bun frontend/design-client/scripts/benchmark-nested-drag.mjs /absolute/checkout 3000 --variant=multi-100 --thresholds=strict --json-out=/absolute/multi-100.json
```
