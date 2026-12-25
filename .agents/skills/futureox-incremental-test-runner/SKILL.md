---
name: futureox-incremental-test-runner
description: Select and run local Futureox Rust, WASM, Electron, Bun and MCP checks. Verify incremental artifacts, native feature combinations and platform coverage before reporting results.
---

# Incremental Futureox verification

Start at the affected boundary. Use the checkout's `design-studio/Cargo.toml`, lockfiles and package scripts. Check `git status --short --branch` before assuming a recent module or script exists. Keep the source revision, target, feature set and profile together in the report.

## Route local checks

Use the [repository verification commands](../../../AGENTS.md) for shared contracts and [dev workflow & verification guide](../../../docs/DEV_WORKFLOW.zh-CN.md) for the 4-tier test & isolated worktree lifecycle. Add only the checks that exercise the change.

| Change | Focused check |
| --- | --- |
| Fast cross-repo gate | `node scripts/check-repo-contracts.mjs && node scripts/check-ratchets.mjs && node scripts/run-regression-suite.mjs --tier=fast` |
| Standardized / OS matrix | `node scripts/run-acceptance.mjs --dry-run` or `node scripts/run-platform-matrix.mjs --dry-run` (`docs/testing/STANDARD_ACCEPTANCE_FLOW.md`) |
| Canvas scheduling | From `frontend/design-client` run `bun run test --maxWorkers=2 src/kernel/tile-scheduler.test.ts src/kernel/navigation-refinement.test.ts src/kernel/gpu/raster-queue-pacer.test.ts src/kernel/frame-measurements.test.ts`. Add host policy and HUD tests when present |
| Desktop modules | `bun run --cwd frontend/design-desktop build:host:bun` for rapid feedback, `bun run --cwd frontend/design-desktop build:host` for Node syntax, then affected Electron or host tests |
| Shaders (WGSL / GLSL) | `python3 design-studio/scripts/generate-rational-glsl.py --check`, `generate-bounded-sampling-glsl.py --check`, `generate-certified-rational-glsl.py --check`, and `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --test suite_gpu_shaders` |
| Native image sampling | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --test suite_image` and affected `--lib` tests |
| Native C/C++ & mobile FFI | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib`, `node scripts/verify-native-accel-cross.mjs --require-zig --json`, and `node scripts/verify-mobile-bindings.mjs` |
| Go dev tools | `(cd tools/fastscan && go vet ./... && go test -race ./...)` and `(cd tools/rendercheck && go vet ./... && go test -race ./...)` |
| MCP | Use the package's `check`, `test` and applicable integration tests. A Bun bundle check alone does not exercise Node transports |

## Isolate Cargo features

Run independent commands for each requested deliverable. A desktop workspace build can enable features through other packages or dev dependencies. Inspect `cargo tree --locked --manifest-path design-studio/Cargo.toml -e normal,build -p PACKAGE -f '{p} {f}'` when results disagree.

```sh
cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features
cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown
cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib
```

Where the mobile package exists, check `-p futureox-design-mobile-ffi --lib` separately. If a feature is missing, keep the failing minimal case. Label extra features as a diagnostic control. For FFI delivery, test a linked caller with the real target SDK. Report object compilation, Swift type checking, JNI stubs, installed packages and device execution separately. Windows GNU checks cannot certify MSVC.

## Reuse only verified artifacts

- For client tests requiring generated bindings run `bun run --cwd frontend/design-client build:kernel:reuse`. For desktop tests start with `node frontend/design-desktop/scripts/build.mjs --fast --if-stale`, then verify the manifest with `assertCurrentDesktopBuild`. Use release builds for release comparisons.
- Check `design-studio/scripts/build-web.py`, `frontend/design-desktop/scripts/build-inputs.mjs` and packaging checks when dependencies change. Include local crates, build scripts, native headers, shaders and resource inputs. A cache hit is inconclusive when the changed file is absent. Build in a fresh output directory or rebuild without `--if-stale` in that case.
- Use `node scripts/prepare-worktree.mjs --worktree=/abs/wt` (or `scripts/seed-cargo-target.mjs`) to symlink `node_modules`, CoW-clone `desktop-dev` Cargo caches, and hydrate WASM in isolated worktrees. Place worktrees **outside** the primary checkout so `.cargo/config.toml` `rustflags` do not stack twice; if stacked, export the reported `recommendedEnv.CARGO_ENCODED_RUSTFLAGS`. Give concurrent builds separate `CARGO_TARGET_DIR` values and cap at `CARGO_BUILD_JOBS=2` / `VITEST_MAX_WORKERS=2` on a busy machine.
- Use the matching OS for desktop tests (and follow [Windows AI testing](../futureox-windows-ai-testing/SKILL.md) on Windows). Windows host subsets, Linux integration tests and macOS menu tests cover different paths. Keep skips and failures visible. For latency use [rendering checks](../futureox-rendering-first/SKILL.md) and `scripts/run-desktop-review.mjs`. Inspect `node scripts/profile-flame.mjs --help` before selecting a profiler.

## Finish locally

Report what ran, failed, was reused or remained untested. Avoid remote Actions unless requested. Do not push temporary branches or open PRs for local verification. For an authorized main push follow the repository's `[skip ci]` convention. Merge or publish only within the requested scope. Immediately remove temporary worktrees, local branches, and compiled build artifacts once merged, pushed, or discarded using [repo storage shrink](../repo-storage-shrink/SKILL.md).
