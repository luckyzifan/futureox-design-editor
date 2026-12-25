---
name: futureox-rendering-first
description: Use for Futureox canvas correctness, frame pacing and latency, CPU or GPU optimizations, exact output, resource ownership and render diagnostics.
---

# Futureox rendering checks

## Keep the output contract

- Preserve PNG, export, readback, HDR, settled frames and software-reference results. Keep interactive experiments strictly host opt-in, test default-off and retain a control. Check `frontend/design-client/src/kernel/render-flag-policy.ts` for existing switches.
- The host owns refresh, power, execution and memory policy. Documents, renderer storage and caller fields cannot select or widen budgets. Drop stale work before publishing. Retire resources only after the owning submission completes. Never silently replace rejected work with a lower quality result.
- Keep the desktop renderer local. Keep diagnostics disabled by default, bounded and immutable to callers. Restrict output to aggregates without identifiers, paths, content, coordinates or raw exceptions.

## Investigate a frame complaint

1. Trace the active path through `ProgressiveSurface.tsx`, `tile-scheduler.ts`, `navigation-refinement.ts` and `gpu/raster-queue-pacer.ts`. Where present, verify the display and power bridge for startup and cross-display moves. A budget only gates subsequent work. Visible work, one slow tile and pending GPU work can outlast it.
2. Separate UI rAF intervals, worker queue submissions, changed-camera submissions, input-to-submit and release-to-exact latency. Read `frame-measurements.ts` for timestamps and histogram limits. Report bucketed P95 as an upper bound. Never label software observations as physical FPS. Missing samples are unavailable.
3. Use an isolated Electron profile and a known fixture. Record revision, build profile, actual backend, adapter, resolution, DPR, refresh, power and flags. Check that the camera moves, the final detail frame arrives, and the process exits. Report CPU, browser, Electron and device results separately.
4. Compare the same input and viewport in alternating order. Separate cold start from steady motion. Include a negative workload, such as solid fills for an image change. Compare every expected output byte outside the timed interval. Track P50/P95, stalls, peak bytes and failures. Keep diagnostics overhead visible.

## Review likely costs

Inspect repeated image admission, long cache keys, mip selection, field generation, uploads, pass/submission counts, and readback separately. Keep resource identity, color domain, image adjustments and authorization intact. Preserve nonzero mip levels and file-backed resolution when reusing a base image. Keep `design-gpu` strictly `#![forbid(unsafe_code)]`, treat WGSL (`design-studio/crates/design-gpu-packet/shaders`) as the single editable shader source, and verify GLSL generators (`--check`) plus `cargo test -p futureox-design-gpu --test suite_gpu_shaders` on shader edits. Include scalar, SIMD, WASM and GPU parity tests for the paths touched.

See [local regression & Mac desktop A/B review](../../../docs/verification/LOCAL_REGRESSION_FLOW.zh-CN.md) (`scripts/run-desktop-review.mjs`), [drag frame budget gates](../../../docs/verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md), and [standardized acceptance flow](../../../docs/testing/STANDARD_ACCEPTANCE_FLOW.md) for current harnesses and thresholds.
