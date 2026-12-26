# Local Regression & Real-Window Performance Acceptance Flow

[Chinese (docs/zh)](../zh/verification/LOCAL_REGRESSION_FLOW.zh-CN.md)

## Daily Fast Run

```bash
node scripts/run-regression-suite.mjs --tier=fast
node scripts/run-regression-suite.mjs --tier=fast --concurrency=1
node scripts/run-regression-suite.mjs --list
```

The `fast` tier uses Node, Bun, and installed frontend JS dependencies to cover the repository contract gates in `AGENTS.md`, render flag policy, Electron host unit suites, MCP tests, and acceptance runner tests. It requires no Rust compilation, generated WASM, Electron build, or local download fixtures. The static checks stage is capped at 40 seconds; desktop host and MCP stages are capped at 25 seconds. GitHub's repository-contracts workflow runs the same entry-point and comparator suites.

Use `--stage=client-domain-vitest` to run layout, clipping, local tile, camera handoff, creation, and FIG protocol tests against existing WASM. `--tier=standard` adds built Electron product regression. `--tier=full` adds Sketch interoperability and Figma calibration checks. Compiling Cargo tests run only when `--stage=rust-kernel-and-interop` is explicitly selected (5-minute stage cap).

## Concurrency Control & Failure Evidence

Fast, standard, and full runs execute at most 2 commands in parallel per parallelizable stage by default. Pass `--concurrency=1` when RAM is tight or other compilations are running; values `1` through `8` or `auto` (up to 4) are supported. Queue wait time counts against the stage timeout. Direct Node test and Vitest invocations cap at 2 workers (1 in serial mode), though package scripts may still spawn child processes.

Parallel runs retain the last 512 KiB of stdout and stderr per command (noting omitted byte counts if truncated) and report results in declared order. Spawn failures and timeouts (even with exit code 0) fail the stage and mark subsequent stages `NOT_RUN`. `--json-out` requires an absolute path and records chosen concurrency, first failing command, and exit code.

For platform-partitioned checks, inspect the plan with `node scripts/run-acceptance.mjs --dry-run --stages=contracts,platform-matrix`. Four identical checks overlap between those stages and are reused only when they pass within the same invocation; see [STANDARD_ACCEPTANCE_FLOW.md](STANDARD_ACCEPTANCE_FLOW.md).

## Preparing & Reusing Builds

1. Check out the current `main` baseline and the actual merged candidate tree separately. Both sides must match on Electron version, build profile, and compile-time feature switches.
2. Each worktree must have a `frontend/design-desktop/dist` matching its source fingerprint. Build explicitly once with `node frontend/design-desktop/scripts/build.mjs --fast` (or two `--release` builds for release-profile comparisons) with package dependencies installed per the quick start.
3. The real-window runner reads each worktree's `build-manifest.json`, verifies source and runtime artifact freshness, and checks matching profile, platform, arch, Electron version, and native features. Reports record manifest and WASM hashes. Review scripts and documentation sit outside the runtime fingerprint so existing artifacts can be reused. If `main` or the candidate head advances before merge, refresh the merged tree and retest affected cases.

## macOS Real-Window Review

```bash
node scripts/run-desktop-review.mjs --list
node scripts/run-desktop-review.mjs --tier=smoke --candidate=/absolute/candidate
node scripts/run-desktop-review.mjs --tier=quick \
  --baseline=/absolute/main --candidate=/absolute/candidate \
  --fixture-dir=/absolute/Downloads --json-out=/absolute/pr-qa.json
node scripts/run-desktop-review.mjs --case=cold-111-forward --case=cold-111-reverse \
  --baseline=/absolute/main --candidate=/absolute/candidate \
  --fixture-dir=/absolute/Downloads --rounds=2 --json-out=/absolute/111-qa.json
```

`smoke` covers overlapping drags, placeholder layer creation, and component shortcuts in both UI layouts. `quick` exercises canvas interactions across both layouts plus real `117.sketch` deep text and vector drags. Functional assertions run on the candidate build; performance cases pair both builds. Use repeatable `--case` flags to run affected scenarios, or `--tier=full` for all locally runnable cases (large-file refinement cases carry separate timeouts listed by `--list`).

Real-window performance comparisons use fresh user profiles, visible Electron windows, hardware WebGPU, and real pointer, wheel, and keyboard input. Both A and B pin a 1,024 MiB host GPU budget (`image-pressure-256` uses 256 MiB on both sides). `--rounds=2` reverses execution order on the second round. Continuous drags default to 3 repeats (`--repeats` accepts 1–5).

Passing the same worktree for both `--baseline` and `--candidate` calibrates host noise while keeping strict pixel equality; timing anomalies are recorded under `TIMING_VARIANCE`. Real performance acceptance always compares two separate worktrees.

Run the six round-trip and resize cases explicitly with local fixture copies. Each FD cycle starts from the previous copy. The readback checks cover the active page's pixels and selected fields across the document. They do not certify other applications' native formats.

In drag reports, `-held` measures the pointer-down interval. A missing first moving pose is recorded as `null` in `-first-motion`. The comparison reports paired counts in `incomplete` and fails if the candidate loses a previously observed pose. These measurements describe application observations. They do not measure physical display refresh.

```bash
node scripts/run-desktop-review.mjs --candidate=/absolute/candidate \
  --fixture-dir=/absolute/private-copies --json-out=/absolute/new-review.json \
  --case=fd-reopen-sketch117 --case=fd-reopen-fig --case=fd-reopen-glass \
  --case=child-resize-sketch117 --case=child-resize-fig --case=child-resize-glass
```

| Case(s) | Exercise & Assertion |
| --- | --- |
| `siblings-figma`, `siblings-sketch` | Drag a back layer inside an offset artboard while verifying front-layer occlusion; create a rectangle and verify placeholder world position, cleanup, and undo restore. |
| `drag-117`, `quick-undo-117` | Continuously drag deep vector and text nodes, measuring release, undo, and motion frames; quick undo fires ~46 ms after release (recording actual interval) with byte-exact pixel undo check. |
| `fd-reopen-sketch117`, `fd-reopen-fig`, `fd-reopen-glass` | Export three successive FD copies through the file menu, open each as a new document, and check layer order, geometry, text runs, instances and exact pixels at the same camera. |
| `child-resize-sketch117`, `child-resize-fig`, `child-resize-glass` | Drag, rotate, drag again and resize a nested layer. Undo all four operations, redo them and undo again. Compare target, parent, effect settings, size, transform and pixels after each history step. |
| `cold-111-forward`, `cold-111-reverse` | Fresh window into a real source artboard; after 200% sharp frame, select and drag a deep shadowed ellipse, recording pre-release motion frames, exact final frame, and undo. |
| `cold-sketch`, `cold-fig` | Cold local import to first native sharp frame; compares elapsed time, canvas dimensions, sample rate, and pixels. |
| `navigate-sketch`, `navigate-fig` | 200%, 50%, 150%, 100% zoom, Space pan, forward/reverse continuous wheel; measures time to sharp frame and static pixels. |
| `image-window`, `image-pressure-256` | Locate shadowed small layer inside S7 Dual Plus on large file; tests 50%/100%/226.7% under normal budget and 100%/50% under tight 256 MiB budget. |
| `dense-topology` | Real-file overview, full artboard refinement, and 1000x700 window; requires native sharp frame at every step. |
| `document-opening`, `source-opening`, `source-menu-opening` | Open normal FIG and large Sketch via import and file menu; checks failure cleanup, continuous progress handoff from load to canvas, and indicator dismissal once a real frame or preview appears. |
| `workspace-opening-figma`, `workspace-opening-sketch` | Open two local projects in both UI layouts; verifies first-load state, tab switches, Sketch shortcuts, and Home revisit canvas/loading state. |
| `layout-shortcuts`, `layout-isolation`, `compact-chrome`, `selection-colors` | Layer selection, layout shortcut isolation, component source/instance swapping, compact window chrome, and selection colors. |
| `library-operations`, `resource-actions`, `font-roundtrip` | Real-window external library edits, resource copy/delete, font weights, export, and round-trip re-import. |
| `native-formats`, `native-sketch-export`, `wide-gamut-effects`, `metal-shader-exactness` | Existing FIG, Sketch, PNG, wide-gamut effects, and Metal shader readback checks (`--list` marks cases requiring native Sketch). |
| `native-frame-recovery` | Launches the Metal sidecar directly, injects a malformed request between valid frames, and checks error reporting, subsequent backend stability, and both RGBA frames. |
| `native-fig-assets` | Re-imports a synthetic document round-tripped through Figma Desktop, verifying variable collections, modes, shared fills, and bindings (explicit opt-in). |

Local fixtures are named `111.sketch`, `117.sketch`, `Figma-817-native-original.fig`, `test.sketch`, and `topology-verified-20261027.sketch`. The runner reads only files needed by selected cases and copies them into temp directories for fresh window runs, recording fixture keys, lengths, and hashes.

Native Sketch cases use Sketch 2026.4.1 `sketchtool` supplied via `--sketchtool=/absolute/Sketch.app/Contents/MacOS/sketchtool` or `SKETCHTOOL`. For native Figma checks, open `frontend/design-desktop/test/desktop-review/native-assets.fd`, export `.fig`, import into Figma Desktop Drafts, open Variables and Styles panels, Save local copy as `native-assets.fig`, and run `--case=native-fig-assets --fixture-dir=/absolute/return`.

Packaged HDR and software-reference checks use [check-canvas-interaction.mjs](../../testing/README.md) against a verified bundle:

```bash
node frontend/design-desktop/scripts/check-canvas-interaction.mjs \
  --app=/absolute/tagged/Futureox.app/Contents/MacOS/futureox-desgin \
  --hdr-fixture=/absolute/hdr.fd --cache-probe
node frontend/design-desktop/scripts/check-canvas-interaction.mjs \
  --app=/absolute/tagged/Futureox.app/Contents/MacOS/futureox-desgin \
  --software-fixture=/absolute/software.fd
```

## Merge Gate Criteria

Camera, physical canvas dimensions, DPR, and exact-frame RGBA SHA-256 hashes must match byte-for-byte. Performance checks evaluate medians, worst samples, and motion-frame drops, with separate tolerances for first-frame, navigation, and single edits. Cross-platform shared rendering changes use macOS real-window results as merge evidence; Windows-specific changes follow Windows acceptance rules.

Exit code `0` means selected cases passed; `1` means an acceptance or pixel failure; `2` means invalid arguments or unmet preconditions; `124` indicates a regression-suite stage timeout. JSON reports preserve actual status and duration for every step, marking unexecuted items `NOT_RUN`.
