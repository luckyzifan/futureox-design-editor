# Platform acceptance matrix

This is the single platform-aware entry point for the test matrix that was
previously split across workflow-specific exclusion lists, runner helpers, and
per-script platform assertions.

## Entry points

| Entry point | Scope |
| --- | --- |
| `node scripts/run-platform-matrix.mjs` | OS-isolated host suites plus shared contract, format, layer-conversion, WebGPU, CPU, and Native suites. |
| `node scripts/run-acceptance.mjs` | Seven-stage acceptance pipeline; its `platform-matrix` stage runs the runner above. |
| `node scripts/capture-perf-metrics.mjs` | Content-free JSON footprint/startup/RSS capture for build artifacts and optional Vitest probes. |
| `node scripts/capture-perf-report.mjs --check` | Host microbenchmark regression gate with a saved baseline or absolute ceilings. |

Inspect a plan without executing another OS's tests:

```bash
node scripts/run-platform-matrix.mjs --dry-run --platform=win32 --backends=cpu,webgpu,native
node scripts/run-platform-matrix.mjs --dry-run --platform=darwin --backends=cpu,webgpu,native --cargo
node scripts/run-platform-matrix.mjs --dry-run --platform=linux --backends=cpu,webgpu,native
```

Executing a plan whose `--platform` does not match the host is refused. A
`--dry-run` plan is the only cross-OS inspection mode. Before a plan with
Vitest suites runs, the generated kernel bindings are checked; a missing
`design_kernel.js` or `design_kernel_bg.wasm` fails with the exact
`build:kernel` command instead of a module-resolution stack.

## Platform isolation

| Platform | Platform-only suites | Shared suites |
| --- | --- | --- |
| macOS (`darwin`) | menu bar, window state, settings, app identity, build inputs | contracts, MCP, renderer contracts, formats, layer conversions, CPU/WebGPU/Native |
| Windows (`win32`) | GPU process shell, installer/sign/update feed, release ZIP, process tree | same shared set |
| Linux (`linux`) | DEB install and Linux CPU regressions | same shared set |

A platform-only suite never enters another platform's plan. The runner test
checks this for all three supported platforms and also checks that every
referenced test file exists on disk.

## Shared coverage tags

Every plan returns `requiredCoverage` and a `coverage` list. The required shared
tags are:

- `full-format` — `.fd`, `.sketch`, `.fig`, `.svg`, `.svgz`, `.pdf`, PNG, JPEG,
  WebP, TIFF, GIF, and HEIC import/export and corrupt-input boundaries.
- `layer-conversion` — group/frame/section/graphic wrap and unwrap, reparenting,
  component/instance detachment, boolean operations, auto-layout, masks, and
  multi-page isolation.

Backend tags (`cpu`, `webgpu`, `native`) are validated against the requested
`--backends` list; a requested backend without a suite fails closed. The
matrix also reports `high-zoom-selection`, `gpu-budgets`, `tiles`,
`memory-policy`, `bridge`, and `rust-gpu` where the corresponding suite exists.

## Cleanup contract

Each suite runs with an isolated `TMPDIR`/`TEMP`/`TMP` and
`FUTUREOX_TEST_RUN_DIR`. On POSIX the runner owns a detached process group; on
Windows it uses `taskkill /PID <pid> /T /F`. The report fails when a scratch
directory survives. Packaged GUI journeys use the same ownership rule through
`frontend/design-desktop/scripts/lib/journey-scratch.mjs` and remove their
profile/exports/sidecar directories unless
`FUTUREOX_RETAIN_GUI_JOURNEY_ARTIFACTS=1` is explicitly set.

## Verification boundary

The matrix proves repository contracts, unit/WASM/mounted-JSDOM interactions,
host concurrency/security boundaries, and build/algorithmic performance. It
does not claim packaged Electron GPU visual acceptance, physical scanout,
signed installers, or external-AI-client sessions. Those remain in
`run-desktop-review.mjs`, `release-desktop-session.mjs`, and the checklist in
[RELEASE_DESKTOP_ACCEPTANCE_84_85.md](RELEASE_DESKTOP_ACCEPTANCE_84_85.md).