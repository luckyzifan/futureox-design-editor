# Stroke Marker & Large-Blur Calibration (2026-10-11)

Goal: calibrate stroke-cap geometry constants in `design-kernel/src/stroke/markers.rs` to match Figma external pixels and add a larger blur probe covering the 256 px noise-tiling blind spot.

## Verified Facts (Reusable Without Figma)

- **Official stroke-cap enum** (`@figma/plugin-typings` `plugin-api.d.ts`, captured 2026-10-11):
  `StrokeCap = NONE | ROUND | SQUARE | ARROW_LINES | ARROW_EQUILATERAL | DIAMOND_FILLED | TRIANGLE_FILLED | CIRCLE_FILLED`.
  Connectors have separate ERD variants. **There is no `SQUARE_FILLED` and no `BAR`**; Forma's square/bar caps are product additions outside Figma comparison.
- **Official geometry semantics** ([Figma Help: Apply and adjust stroke properties](https://help.figma.com/hc/en-us/articles/360049283914-Apply-and-adjust-stroke-properties)):
  Line arrow consists of **two lines at 45 degrees from the endpoint** using the **same stroke weight** as the path, at fixed non-adjustable length; Triangle/Reverse triangle/Diamond dimensions are undocumented. Note that `markers.rs` previously used a half-angle of `atan(0.5) ~= 26.57 deg` instead of 45 deg—a direct candidate for external pixel deltas to backfill once calibration PNGs are collected.
- Legacy `.fig`/REST enum names (verified against fig2sketch `converter/style.py` and `shape_path.py`):
  `LINE_ARROW` and `TRIANGLE_ARROW` are legacy names that should map on import.
- **GRAIN has no seed**: Decoding `testing/fixtures/design/figma-materials-native-2026-10-08.fig` with `import-fig.ts::decodeFig` showed all 9 `GRAIN` effects carry only `noiseSize`, `clipToShape`, `radius`, etc., with zero `seed` keys across the document. Although Kiwi schema marks `seed` optional, Figma UI never writes it—the noise field is a deterministic function of `noiseSize`. See `grain-ramp-analysis.py` in this directory for statistical structure analysis of the GRAIN displacement field.
- **Measured frost noise period**: Row/column autocorrelation of `optics-2026-10-08/OpticsQA-frost-{1,2.01,4}-4x.png` after a 2 px high-pass filter (`noise-periodicity.py`) shows positive peaks of 0.42–0.88 at every integer multiple of lag 64 (64/128/192/256/320/384/448), negative peaks around -0.47 to -0.55 at odd multiples of 32 (96/160/288), and ~0 elsewhere. That matches a 3-octave, 32 px base-grid Perlin gradient-noise fingerprint (anti-correlated at adjacent grid points, in-phase at integer multiples); the lift at 448 is low-frequency content leakage rather than period evidence. **Unlike frost, GRAIN shows no tiling within 64 px** (see `grain-ramp-analysis.py`).
- **Blur noise blind spot**: Existing BlurQA fixtures are all 128x128 and cannot fit a 256 px period; Figma's blur noise dithering reported by Bjango (`bjango.com/articles/blurradiuscomparison`: 256x256 tiling, ~1/255 darker overall) is unobservable in that corpus. Board B's 640x512 probe closes that blind spot.

## Usage

1. Evaluate `create-in-figma.js` in this directory inside Figma's plugin console (or via MCP).
2. Export all `KernelMarkerQA-*` (PNG 1x and 4x) and `KernelBlurQA-*` (PNG 1x) in sRGB, named by case ID inside this directory.
3. Calibration derivation:
   - Cap geometry constants = `(per-end renderBounds overhang beyond NONE baseline) / strokeWeight`; 10 weights test linearity (if nonlinear, record piecewise or additive constant terms).
   - Verify whether `ARROW_EQUILATERAL` is an exact equilateral triangle (60-degree apex) using the 4x PNG.
   - Run `noise-periodicity.py` on the blur PNGs to test for a 256 px period; if present, extract the periodic noise table and add a post-tent dithering stage; if absent, record "no dithering on export path" and close the hypothesis.
4. After updating constants in `markers.rs`, run `tests/stroke_markers.rs` and existing GPU parity checks.

## Boundaries

- Floating-point `absoluteRenderBounds` readings are for rapid ratio derivation only; final calibration must match exported PNG bytes.
- Board B's backdrop-blur probe assumes Figma export matches on-canvas backdrop handling; if they diverge, record separately rather than merging into conclusions.
