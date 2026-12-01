# USWDS colors text baselines (issue #82)

Linux cloud VM. No Mac, Sketch, Electron, or Metal. The full-page native export that produced the historical 1.31% figure is not in this tree, so that screen was not re-run and the issue stays open.

## Independent reference

Public file `color reference/uswds-colors.sketch` from [uswds/uswds-for-designers](https://github.com/uswds/uswds-for-designers). Page `USWDS colors`, artboard `uswds-colors` (3193×3821). Text is unembedded Public Sans and Roboto Mono. Sketch stored native text previews in `text-previews/text-previews.pdf` (Quartz PDFContext, macOS 10.15.7, 2020-11-02).

Those text matrices are the reference. They are not this renderer's output. For the fixed line boxes that dominate the page, the drawn baseline is the nearest document point of half-leading, and x stays fractional:

| Text | Face | Size | Line box | PDF baseline | PDF x |
| --- | --- | ---: | ---: | ---: | ---: |
| `50v` | Public Sans Regular | 12 | 12 | 10 | 0.458 |
| `5` | Public Sans Regular | 14 | 24 | 17 | 0 |
| `blue cool` | Public Sans Light | 20 | 24 | 19 | 0 |

`50v` is PDF page 1, 22×12 pt. Poppler 24.02.0 `pdftoppm -r 72` rasterized that page once. That PNG is the pixel reference for the crop. It is Poppler's raster of Sketch's vectors, not a Mac screen capture.

## What was wrong

With the same Public Sans files, main `ccaa2ea1` already matched x (0.458 and 0). It drew the unrounded half-leading baseline:

| Text | Main y | Absolute error vs PDF |
| --- | ---: | ---: |
| `50v` | 10.350 | 0.350 |
| `5` | 17.075 | 0.075 |
| `blue cool` | 19.250 | 0.250 |

Color was already the encoded value. The opaque text core was `[46, 46, 46, 255]` (`#2e2e2e`). A 16×16 swatch `color(srgb 0.9058823529411765 0.9490196078431372 0.9607843137254902)` was `[231, 242, 245, 255]` on both analytic and figma profiles.

## Change

Sketch text whose paragraph minimum and maximum line heights are equal and positive now sets `lineBoxBaseline` to `nearest-point`. Layout rounds only that baseline. Authored paragraphs without the flag stay unrounded. x is not snapped. Thresholds are unchanged. The default font substitution for a missing face is unchanged.

## Candidate vs main

Same fonts, same 1× viewport, same channel thresholds (`delta > 0`, `> 1`, `> 2`).

| Check | Main | Candidate |
| --- | ---: | ---: |
| `50v` baseline error | 0.350 | 0 |
| `5` baseline error | 0.075 | 0 |
| `blue cool` baseline error | 0.250 | 0 |
| `50v` x error | 0 | 0 |
| Analytic crop, delta > 0 | 139 / 264 | 130 / 264 |
| Analytic crop, delta > 1 | 136 / 264 | 121 / 264 |
| Analytic crop, delta > 2 | 132 / 264 | 117 / 264 |
| Figma crop, delta > 0 | 131 / 264 | 127 / 264 |
| Figma crop, delta > 1 | 130 / 264 | 124 / 264 |
| Figma crop, delta > 2 | 124 / 264 | 120 / 264 |
| Text core / swatch | exact | exact |

Commands:

```
USWDS_FONT_DIR=/tmp/uswds/fonts cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test sketch_uswds_colors_measure -- --nocapture
cargo test --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test sketch_uswds_colors_measure --test sketch_native_display --test sketch_native_preview_contract --test sketch_text_attrs --test sketch_text_behaviour --test text_paragraph
```

The second command exited 0 after the fix (3 + 4 + 5 + 4 + 7 + 4 tests).

## Not run

- Full artboard versus a Sketch native page export. The 1.31% / 71% figure was not remeasured.
- Mac, Electron, Metal, or a GUI.
- Roboto Mono glyph identity. The PDF subset did not shape `(0.178)` on this VM, so that face was not used as a pixel oracle. Its PDF baseline is still the same nearest-point rule (size 12, line 16, baseline 13).

## 2026-11-13 unspecified line boxes

Fixed line boxes were already on the nearest point. Labels with no minimum/maximum line height were still on the raw font metrics. Public Sans Bold at 12px drew baseline 11.4 and advanced 14.1. Quartz text previews of the colors-page columns are baseline 11, then +14 (the nearest point of the ascender and of the font line box). By the last row that was 1.3px, and analytic coverage of the unrounded column was channel delta > 16 on 908/2240 pixels, max 255.

The unspecified Sketch line box now rounds that ascender and that line pitch with ties-to-even. Fixed boxes are unchanged. Editor text with `lineHeightAuto` off stays on the 1.35 floor.

Same Public Sans / Roboto Mono files, poppler 24.02.0 `pdftoppm -r 72`, analytic profile, Linux, no Metal:

| Crop | Pixels with delta > 16 | Max channel delta |
| --- | ---: | ---: |
| `Old` 20×14, before (unrounded analytic) | 103 / 280 | 149 |
| `Old` after | 22 / 280 | 45 |
| Column `5…90` 16×140, before | 908 / 2240 | 255 |
| Column after | 285 / 2240 | 64 |
| `Changed values in 2.6.0` after | 402 / 5256 | 62 |
| `50v` analytic delta > 0 | 130 / 264 (unchanged) | 53 |

952 shipped text-preview pages (Public Sans Regular/Light/Bold/SemiBold and Roboto Mono Regular) match the Quartz text matrices: max baseline error 0. Eleven centered labels differ in x by at most 0.048px (6 or 8 font units of kerning). Three pages that use Lucida Grande or Public Sans Thin were not shaped.

Full poppler sweep of those 952 pages, analytic, same fonts: colors-page text crops have 42,653 pixels with channel delta > 16. The artboard is 3193×3821 = 12,200,453 pixels. That is 0.3496% of the artboard, under the historical >16/255 on >1% screening line. The largest single-pixel delta in the sweep is 88. Swatches were not re-composited; this counts text-preview pixels only. A Mac Sketch export, Electron, and Metal were not run (`/dev/dri` is absent; SwiftShader is not Metal).

## 2026-11-17 exact mask bytes

Baseline is `origin/main` `e9be5eb4056c1f8d1828715a65ca8b0032736327`. The text-preview PDF and the four committed crops were recreated from `uswds/uswds-for-designers` `color reference/uswds-colors.sketch` (git blob `74ae49acd2b62e9db96abd2753d57dc0319b02bc`, file SHA-256 `64ae57e92d8500e003334f5cdaeab37089af5d43e1f8825e180ae34eafbfe995`). `text-previews.pdf` SHA-256 `e24a3037ad80eb614ec17681c79e7f4d61d426dbadc5737389bd3436ce9f9ae6`. Poppler 24.02.0 `pdftoppm -r 72` reproduced `uswds-50v-sketch-preview.png`, `uswds-old-sketch-preview.png`, `uswds-column-sketch-preview.png`, and `uswds-changed-sketch-preview.png` byte for byte. The vendored Public Sans and Roboto Mono files match `fonts/public-sans.zip` and `fonts/roboto-mono.zip` in that repository byte for byte. Embedded subset outlines for the compared glyphs match those files; this is not a missing-font fallback.

On that baseline the analytic area program turned each FreeType coverage byte into a full-width rectangle of height `byte/255`. Eight horizontal samples then kept only a multiple of 1/8. Colors-page text, same command as below:

| | Main `e9be5eb4` | This change |
| --- | ---: | ---: |
| Pixels with channel delta 0 | 346,095 / 475,258 | 474,139 / 475,258 |
| Pixels with delta 1…16 | 128,476 | 454 |
| Pixels with delta > 16 | 687 | 665 |
| Max channel delta | 65 | 59 |
| `50v` / `Old` / column / `Changed values in 2.6.0` delta > 0 | 121 / 108 / 827 / 1,173 | 0 / 0 / 0 / 0 |
| Sweep wall time, debug, one thread | 25.02 s | 25.22 s and 25.84 s |

The rectangles are now `byte/255` wide and one pixel tall, so every sample span carries that fraction. CPU stamps the same eight additions directly. Figma profiles still draw outlines. Thresholds are unchanged. The 665 pixels still above 16 are labels whose advances differ from the Quartz text matrix by 1–8 font units and then cross Splash's quarter-pixel truncation; that position gap is not closed here. No Mac, Sketch, Electron, Metal, or full-page native export was run.

## 2026-11-28 re-measurement on main

Baseline `origin/main` `daf00d556`, macOS arm64, CPU only, no Metal. The
committed crops and the shipped text matrices were re-run, not the full page:

```
cargo test --locked --manifest-path design-studio/Cargo.toml \
  -p futureox-design-kernel --test sketch_uswds_colors_measure -- --nocapture
```

8 passed, 0 failed, 1 ignored (`poppler_preview_pixel_sweep` needs
`USWDS_PREVIEW_PNG`). Measured, same crops and thresholds as above:

| Check | Result |
| --- | ---: |
| `50v` analytic delta > 0 / > 1 / > 2 | 0 / 0 / 0 (max 0) |
| `50v` Figma delta > 0 / > 1 / > 2 | 127 / 124 / 120 (max 62) |
| `Old` / column / `Changed values in 2.6.0` delta > 0 | 0 / 0 / 0 (max 0) |
| Quartz text matrices, 952 pages | max baseline error 0, max x error 0.048 |

The analytic text path is still exact. The Figma crop does not use the
FreeType mask: `geometry_snapshot.rs` keeps glyph outlines whenever
`compatible` is set, and `sketch/preview/display.rs` requests
`RasterProfile::Figma` for the display snapshot. That outline path is the
remaining text-adjacent class; it was not changed here because the Figma
profile has its own measured outputs.

Not run: the full 3193×3821 artboard against a native page export, so the
historical 1.31% / 71% figures are still unreproduced. `uswds-colors.sketch`
and `text-previews.pdf` are not in the tree, the GitHub tree request returned
no data from this machine, and `pdftoppm` is absent. No Mac Sketch export,
Electron, Metal, or WebGPU.

## 2026-11-29 imported line boxes

Baseline `origin/main` `b8d76fb36872279a820eca4df212e7d7bafa28b7`. Linux x86_64, CPU analytic, Poppler 24.02.0. No Metal, Electron, or a hardware WebGPU device.

A run color turns the layer into one derived vector span. The mask was only substituted when `lineBoxBaseline` was `nearest-point` and `sketchLineSpacingBehaviour` was stored. USWDS colors labels with no minimum or maximum line height keep the default spacing code 2, so that binding is absent. Those spans stayed on glyph outlines. Imported `Old` was then 22/280 pixels with channel delta > 16 (max 45). A two-run column (`S` in Public Sans Bold, the numbers in Regular, both `#000000`) was 225/2464 (max 88). The synthetic nodes without a run color were already on the mask and were not this class.

The same span now keeps the source glyphs when the line box is a Sketch mask box (fixed nearest-point, font leading, fixed advance, or the unspecified 1.35 auto box) and the layer is still native Sketch text. Several same-color runs that paint as one span share that mask. A second color stays on outlines. The official WebGPU scene for this fill is the eight-span area program (program header 0), not uploaded coverage bytes. CPU stamp bits match that eight-span integral for every coverage byte 1..=255 and for two adjacent partial pixels.

Real layers from `uswds-colors.sketch` (`64ae57e92d8500e003334f5cdaeab37089af5d43e1f8825e180ae34eafbfe995`), fonts embedded, analytic 1×, versus the Poppler rasters:

| Crop | delta > 0 | delta > 16 | max |
| --- | ---: | ---: | ---: |
| `Old` | 0 / 280 | 0 | 0 |
| Column `5…90` | 0 / 2240 | 0 | 0 |
| `Changed values in 2.6.0` | 0 / 5256 | 0 | 0 |
| `50v` | 0 / 264 | 0 | 0 |
| Bold `S` + Regular column | 0 / 2464 | 0 | 0 |

The 952-page analytic sweep on this baseline, before this span change, was colors-page text 638/475258 pixels with delta > 16 (0.134% of that neighborhood, 0.0052% of the 3193×3821 artboard, max 59). That is under the historical >16/255 on >1% line. The sweep was not repeated after the span change; those oracle nodes have no run color and do not take this path. Thresholds were not raised. Figma-profile outline sampling is unchanged (`50v` Figma delta > 0 remains 127/264).

Not run: wasm32 (FreeType is not linked there, so that build still keeps outlines), a hardware WebGPU readback, Electron, Metal, and the full artboard against a Sketch page export.

## 2026-11-30 Quartz hyphen pairs

Baseline `b9dbd144ff3518612ababbc482742d20da8bab22`. Linux x86_64, CPU analytic, Poppler 24.02.0 `pdftoppm -r 72`. No `/dev/dri`, no Metal.

The 952 text matrices still had a horizontal residual: Public Sans Regular hyphen–1 was 16 design units left of the Quartz advance (GPOS kern -151, PDF TJ 68, effective kern -135), and hyphen–7 was 12 design units left (GPOS -232, PDF TJ 110.5, effective kern -220). Centered labels that contain those pairs sat up to 0.048px off the text matrix. Same command as the 2026-11-29 sweep, before this change: colors-page text 638/475258 pixels with channel delta > 16 (0.0052% of the 3193×3821 artboard, max 59).

Sketch line-box layout now adds those two design-unit gaps for `PublicSans-Regular` only. Figma line metrics are unchanged. After the change, same crops and the same sweep:

| Check | Before | After |
| --- | ---: | ---: |
| 952 text matrices, max baseline error | 0 | 0 |
| 952 text matrices, max x error | 0.048 | 0 |
| Analytic `50v` / `Old` / column / changed / Indigo / two-run column, delta > 0 | 0 | 0 |
| Colors-page pixels with delta > 16 | 638 / 475258 | 467 / 475258 |
| Artboard share | 0.0052% | 0.0038% |
| Max channel delta | 59 | 53 |

`gray-cool-70` moved from a 12-unit hyphen gap onto the Quartz gap and its remaining error is the older 1-unit advance leak; that crop's over-16 count rose from 20 to 36 while the page total fell. Thresholds were not raised.

Electron on this machine, `--core-cpu-only`, opened the public `uswds-colors.sketch` on the CPU surface (`CPU · 70 ms · 195 图层`, raster profile analytic). Imported labels still store `fontId` `default` until a host face is substituted, so that window is not the Public Sans pair measurement.

Not run: wasm32, hardware WebGPU, Metal, and the full artboard against a Sketch page export.

### 2026-12-01 native glyph replay

The original Sketch 69.2 file enables identity color controls on the `50v` and `Indigo 30v` text layers. Import preserves that setting. On `d65237e06`, its presence made the native renderer use outlines and changed 130 of 264 and 326 of 732 pixels respectively against the archived Quartz PDF crops. Allowing identity color adjustments in the existing mask check restores both crops exactly. A separate test exercises an active brightness adjustment through the established outline path.

The checked-in layer records match their full archive records. At 72 DPI, pages 1 and 23 of the source PDF reproduce both checked-in PNGs byte-for-byte in RGBA. The full sweep matches the #1457 closure across the same 952 pages, with 467 of 475,258 Colors-page pixels above 16 codes. Local Sketch 2025.1.3 exported the original layers at 22×11 and 59×12. The original archive references Public Sans by name, and this host resolves those names to Helvetica. The exact crop comparison uses the pinned Public Sans bytes and the archived 22×12 and 61×12 references.
