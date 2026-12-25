# Local Testing Guide

Run the commands below from the repository root. See [CONTRIBUTING.md](../CONTRIBUTING.md) and the [rendering-first skill](../.agents/skills/futureox-rendering-first/SKILL.md) for testing standards and release gates.

Use [Local Regression & Real-Window Performance Acceptance](../docs/testing/LOCAL_REGRESSION_FLOW.md) to pick fast checks, built Electron artifact comparisons, and performance cases.

## Prerequisites

Install the pinned [Rust toolchain](../rust-toolchain.toml), Node.js 26+, Bun 1.5.0 (pinned in `.bun-version`), Python 3, and `wasm-bindgen-cli 0.2.130`. Run the following for initial setup and WASM builds:

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
(cd frontend/design-client && bun install --frozen-lockfile && bun run build:kernel)
(cd frontend/design-desktop && bun install --frozen-lockfile)
```

Windows (PowerShell) uses the same steps with `bun` and `node` on `PATH`:

```powershell
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
Push-Location frontend/design-client; bun install --frozen-lockfile; bun run build:kernel; Pop-Location
Push-Location frontend/design-desktop; bun install --frozen-lockfile; Pop-Location
```

The `.sh` entry points (`test-high-zoom.sh`, `test-new-features.sh`) require `bash` from Git for Windows. Equivalent PowerShell wrappers forward arguments verbatim:

```powershell
powershell -NoProfile -File test-high-zoom.ps1 --list
powershell -NoProfile -File test-new-features.ps1 --log-dir .\test-results
```

If `bash.exe` is unavailable, the wrappers exit with code 2 and explain why instead of pretending the run succeeded. MCP `test:integration` uses named pipes (`\\.\pipe\futureox-design-*`) on Windows, explicitly skipping Unix-socket permission and symlink checks with a reason. On Windows, run desktop host unit tests via `npm run test:windows-ci`, which runs every supported suite and prints the measured reason for every excluded suite or case (see `frontend/design-desktop/test/windows-ci-exclusions.mjs`).

After Rust edits, rebuild the WASM bindings and affected native binaries from current source before running frontend checks. For pure Node contract checks, install only the relevant package dependencies. Fetch Git LFS objects before running external LFS fixtures. Test scripts report missing builds, libraries, or inputs with raw errors.

## Selecting Entry Points by Change Scope

| Scope | Command from Repository Root |
| --- | --- |
| TypeScript & targeted Vitest suites | `(cd frontend/design-client && bun run typecheck)`. Run targeted specs with `bun run test src/<spec>.test.ts` or default Vitest with `bun run test` |
| Shared client Node contracts | `(cd frontend/design-client && bun run test:render-contracts && bun run test:renderer-contracts && bun run test:node-entries)` |
| Camera handoff or high zoom | `(cd frontend/design-client && bun run test --config camera-handoff.vitest.config.ts)` or `bash test-high-zoom.sh` |
| Desktop host contracts | `(cd frontend/design-desktop && bun run build:host && bun run test)` |
| Rust foundation & geometry leaf crates | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-foundation -p futureox-design-noise -p futureox-design-geometry -p futureox-design-runtime` |
| Rust kernel & SQLite backend | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel -p futureox-design-desktop-backend` (add `--no-default-features --lib` to skip optional format subsystems) |
| Standardized 7-stage acceptance & perf gate | `node scripts/run-acceptance.mjs --stages=contracts,concurrency,human-ops,boundaries,perf-gate,cleanup-audit` or `node scripts/capture-perf-report.mjs --check` |
| MCP protocol & client checks | `(cd frontend/design-mcp && npm run check && npm test)` |
| Live local MCP transport | `(cd frontend/design-mcp && npm run test:integration)` using test bridge and real Unix socket / named pipe |
| Electron runtime & packaging | Build the current app first, then run `test:smoke`, `test:e2e-regression`, or package verification per [desktop development](../frontend/design-desktop/README.md#develop-and-test). Run hardware GPU and packaged interaction drivers separately |
| Unified tiered regression pipeline | Build with `node frontend/design-desktop/scripts/build.mjs --release`, then run `node scripts/run-test.mjs -- node scripts/run-regression-suite.mjs` (`--list`, `--tier=fast\|standard\|full`, `--stage=<id>`, `--json-out=/abs/report.json`) |
| Runner & fixture policy tests | `node --test scripts/test-entrypoints.test.mjs scripts/run-regression-suite.test.mjs testing/fixture-policy.test.mjs frontend/design-desktop/test/test-runner.test.mjs` |

See package manifests for exact scripts: [design-client](../frontend/design-client/package.json), [design-desktop](../frontend/design-desktop/package.json), and [design-mcp](../frontend/design-mcp/package.json). `*.test.mjs` suites generally run under Node's test runner while `*.test.ts(x)` run under Vitest. CI coverage is defined in `.github/workflows/`; issue and PR templates do not run tests.

`test:preparation` compares the native `design-prepare` binary built from current source against WASM. Override the binary path with `DESIGN_PREPARE_BINARY` if staged elsewhere:

```sh
cargo build --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --bin design-prepare
(cd frontend/design-desktop && bun run test:preparation)
```

Explicit SQLite/sidecar contract tests require a freshly built `futureox-design-desktop-backend` binary. `DESIGN_TEST_SKETCH`, `DESIGN_TEST_FIG`, and `SKETCH_FIXTURE` accept optional external corpora; setting `DESIGN_REQUIRE_PRIVATE_FIXTURES=1` fails when the first two inputs are missing.

Font generation tests require Python 3.10+ and the pinned [fontTools requirements](font-fixtures-requirements.txt). Install them in a virtual environment and set `PYTHON` to its interpreter. Run `bun run test src/automation/multifont-e2e.test.ts` standalone; temporary fonts and exports are cleaned up automatically unless `MULTIFONT_EVIDENCE` is set for debugging.

## Isolated Temporary Environments

Wrap commands that create test profiles, build copies, or temporary worktrees with [run-test.mjs](../scripts/run-test.mjs):

```sh
node scripts/run-test.mjs -- node --test frontend/design-desktop/test/test-runner.test.mjs
node scripts/run-test.mjs --worktree=baseline=HEAD^ --worktree=candidate=HEAD -- git status --short
```

The runner executes from the calling directory. When `--worktree` is supplied, it checks out committed revisions into detached worktrees accessible under `FUTUREOX_TEST_RUN_DIR/<name>`. Omit `--worktree` to test uncommitted changes in the active tree. Place temporary bundles, SDKs, configs, and generated files inside `FUTUREOX_TEST_RUN_DIR` or its `tmp/` directory.

When creating a manual isolated `git worktree` for parallel development or PR verification, avoid copying `node_modules` or cold-compiling `target/`: run `node scripts/prepare-worktree.mjs --worktree=/abs/path/to/worktree` to symlink all three frontend `node_modules`, CoW-clone `desktop-dev/{deps,build,.fingerprint}` via APFS `cp -cR` / Linux `--reflink` (without `.cargo-lock` contention), and hydrate compiled WASM bindings. Remove temporary worktrees and branches immediately after merge or abandonment. Real-window pixel gates require native-density WebGPU frames by default; pass `--accept-cpu-fallback` (or `FUTUREOX_ACCEPT_CPU_FALLBACK=1`) only when explicitly verifying documented exact-CPU cold-start fallback contracts.

If a worktree is created inside the primary checkout (e.g., `.local/worktrees/`), Cargo merges both `.cargo/config.toml` files and stacks `[target.<triple>] rustflags` twice, invalidating cloned native caches. `prepare-worktree.mjs` flags this via `cargo.stackedConfig: true` and prints `recommendedEnv.CARGO_ENCODED_RUSTFLAGS` (single-copy host flags); export that variable before invoking Cargo in a nested worktree, or place the worktree outside the primary checkout. When rustflags cannot be deduplicated, `cargo.nativeReusable: false` is reported with the reason—do not override it manually.

`run-test.mjs` sets `TMPDIR`, `TMP`, and `TEMP`, terminates tracked child processes on exit, deregisters temporary worktrees, and removes its scratch directory. SIGINT/SIGTERM handling covers the process group on macOS and Linux. Detached browser or Electron sessions must be closed by their own drivers. Prefer running tests in the foreground.

## Output & Verification Conclusions

Ordinary contract tests print to stdout/stderr. High-zoom and feature scripts support `--list` and `--log-dir "$PWD/test-results"`. Pass an explicit output directory when screenshots, CPU profiles, or JSON details are needed:

```sh
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-high-zoom-sketch.mjs \
  --fixture=/absolute/fixture.sketch
```

Add `--output="$PWD/test-results/high-zoom"` for temporary debugging. Private reference corpora are supplied via flags or env vars (`DESIGN_FIGMA_REFERENCES` for a directory containing `cases.json`; `DESIGN_CACHE_FIXTURE` for a local authored document JSON). Cases pinning source or build hashes require matching inputs.

Real Sketch and FIG interactive regression runs use desktop builds from current source, opening files through actual file inputs inside isolated profiles and recording source hashes, screenshots, model geometry, and working-copy reopen results:

```sh
node frontend/design-desktop/scripts/build.mjs --release
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture=/absolute/117.sketch --layer=117
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture=/absolute/test.sketch --material=<layer-name>
node scripts/run-test.mjs -- node frontend/design-desktop/scripts/check-real-canvas-regression.mjs \
  --fixture=/absolute/Figma-817-native-original.fig --layer=02_E-Commerce_Products
```

Use `--material` on large Sketch files to pick one editable asset on a full artboard, and `--open-only` for FIG import and first-frame verification. When comparing two revisions, point `--application` at each worktree's absolute `frontend/design-desktop` directory and write outputs to separate fresh `--output` directories.

### Figma Static Reference CPU Pixel Gate

Build current-source WASM, then run from the repository root. By default this verifies 20 root PNGs with pinned SHA-256 hashes and dimensions plus the in-repo reference pack and declared cases (`--root-only` runs only the root cases):

```sh
node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels
node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels --root-only
node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels --by-exporter
DESIGN_FIGMA_REFERENCES=/absolute/optional-pack \
  node scripts/run-test.mjs -- bun run --cwd frontend/design-client --silent test:figma-pixels
```

`--by-exporter` attributes each PNG to its exporter (`figmaBrowser` for confirmed Chrome UI exports, `figma` for MCP downloads, `unattributed` otherwise) under `countsByExporter`, verifying original PNG hashes and comparing every RGBA byte. The desktop export dialog's "PNG render reference" selector exposes the same target (defaulting to the document setting).

The gate runs the production WASM CPU `figma` path against a built-in deterministic pure-JS PNG decoder with zero Python or Pillow dependency. JSON output records per-case status, diff pixel count, first diff, and both RGBA hashes. Pixel differences, missing images, hash mismatches, or render errors exit `1`. Non-comparable mappings and unconfigured PNGs list their reasons; missing text template PNGs report `missing` (sampling conditions live in `text-2026-10-09/provenance.json` and must never be substituted with synthetic renders). Duplicate reference files in aggregated packs are still verified individually and marked `reused` when document, render parameters, and reference PNG all match.

This gate covers static PNGs and CPU rendering only; native Figma windows, interactive editing, Products, and GPU paths require their own measurements.

### Figma Text Pixel Comparison

Run the generator script inside the Figma calibration file and export selected frames with sRGB settings, preserving `KernelTextQA-*.png` and `KernelTextQA-*@2x.png` filenames. The prep script validates dimensions across seven 1x/2x frame pairs and computes SHA-256 digests. See [create-in-figma.js](../frontend/design-client/public/fidelity/text-2026-10-09/create-in-figma.js).

```sh
node scripts/run-test.mjs -- sh -c '
  pack="$FUTUREOX_TEST_RUN_DIR/text-references"
  node frontend/design-client/scripts/prepare-figma-text-references.mjs "$1" "$pack" &&
    (cd frontend/design-client && DESIGN_FIGMA_REFERENCES="$pack" bun run test:figma-software)
' sh /absolute/path/to/figma-pngs
```

Pass `--prepare-only` to `test:figma-software` to check only manifest, dimensions, and hashes. Both default `figmaSoftware` and optional `--raster-profile=figma` read back RGBA across CPU, WebGPU, and WebGL2; `--raster-profile=figmaBrowser` exercises the product CPU export entry point when comparing browser PNGs. Reports record the active profile and backend.

Record long-lived conclusions in Markdown (see [verification conclusions](../docs/verification/README.md)), keep reproducible assertions, scripts, goldens, and small fixtures in code/fixture trees, and remove transient logs, screenshots, profiles, database copies, and build copies after review.

### ICON100 & Ten Real 117 Import/Export Matrices

Install frontend dependencies, WASM, and matching Playwright Chromium. ICON100 uses Python 3 with Pillow (`PYTHON` overrides the interpreter). Real 117 uses Git LFS fixture `testing/fixtures/user-regression-20261109/117.sketch` and verifies input size and manifest SHA-256:

```sh
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test:matrix-icons
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test:matrix-117-copies
```

Pass a new absolute JSON output path to ICON100, and pass the source file path plus a new absolute JSON output path to the 117 matrix. Scripts use loopback URLs and isolated browser processes while recording commit SHA, worktree status, WASM hash, and browser version.

ICON100 verifies two ZIPs of 100 icons at three PNG scales via an independent Python pixel template. The 117 script runs ten production imports into one empty document, checking nodes, assets, undo/redo, cross-copy edit isolation, and ten real exports after `.fd` reopen.

Dual-backend device-loss recovery requires a graphical desktop and headed Chromium with WebGPU/WebGL2 (or `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome`):

```sh
node scripts/run-test.mjs -- bun run --cwd frontend/design-client test:matrix-device-recovery
```

On each backend it tests pre-submit cancellation, post-first-tile cancellation, actual `GPUDevice` destruction / WebGL context loss via the dev test hook, document switching, fallback/replacement device recovery, editing, undo/redo, and full PNG byte equality.

### Paired Transform, Zoom, and Shadow Comparisons

Build matching kernel and Electron artifacts in both baseline (`BASE`) and candidate worktrees on the same platform, pausing concurrent builds during timing:

```sh
node scripts/run-test.mjs -- bun frontend/design-client/scripts/check-spatial-pose-capacity.mjs
node scripts/run-test.mjs -- bun frontend/design-client/scripts/benchmark-affine-preparation.mjs "$BASE"
CANVAS_NESTED_POSE_METRICS=1 node scripts/run-test.mjs -- bun run --cwd frontend/design-client test --maxWorkers=1 --reporter=verbose --disableConsoleIntercept --silent=false src/canvas-nested-pose.test.ts -t replay
for revision in "$BASE" "$PWD" "$PWD" "$BASE"; do
  node scripts/run-test.mjs -- bun frontend/design-client/scripts/benchmark-nested-drag.mjs "$revision" 20000
done
```

Scene packets run alternately on both WASM builds. Canvas geometry comparison runs the same `canvas-nested-pose.test.ts` across both worktrees. Window replay opens the same generated `.fd` in isolated profiles, programmatically selects a nested leaf, and dispatches real pointer events via Playwright. Optional `--trace-json` records whole-document serialization time and UTF-16 length during edits (keep diagnostic and timed runs separate). `benchmark-nested-drag.mjs` also supports `--variant`, `--thresholds`, and `--json-out` (multi-select, Auto Layout drag-out, Alt-duplicate, cross-parent, resize, hand-pan variants, and §8 threshold gates); see [DRAG_FRAME_BUDGET_GATES.md](../docs/testing/DRAG_FRAME_BUDGET_GATES.md).

Hardware shadow benchmarks load baseline GPU modules and shaders from Git against the same scene packet (omit `--sampled` for single-plane; add `--controls` for blend, HDR, and high-zoom banding):

```sh
node scripts/run-test.mjs -- sh -eu -c '
  node frontend/design-client/scripts/benchmark-shadow-passes.mjs --baseline "$1" --sampled --output "$FUTUREOX_TEST_RUN_DIR/shadows.json"
  cat "$FUTUREOX_TEST_RUN_DIR/shadows.json"
' sh "$(git -C "$BASE" rev-parse HEAD)"
```

Passing a third positional path to `check-real117-append.mjs` writes a private `.fd` arranging ten real imports in a three-column grid to test save/reopen layout, history, and independent edits. The loop below replays that `.fd` in both desktop worktrees, prints compositor pixel hashes, and cleans up screenshots and `.fd` copies on exit (`PLAYWRIGHT_CHROMIUM_CHANNEL=chrome` is also supported):

```sh
node scripts/run-test.mjs -- sh -eu -c '
  out="$FUTUREOX_TEST_RUN_DIR"
  node frontend/design-client/scripts/check-real117-append.mjs "$PWD/testing/fixtures/user-regression-20261109/117.sketch" "$out/import.json" "$out/grid.fd"
  for name in base candidate; do
    tree="$PWD"
    if [ "$name" = base ]; then tree="$1"; fi
    node frontend/design-desktop/scripts/check-real-canvas-regression.mjs --application="$tree/frontend/design-desktop" --open-only --verify-compositor-pixels --fixture="$out/grid.fd" --output="$out/$name"
    cat "$out/$name/result.json"
  done
' sh "$BASE"
```
