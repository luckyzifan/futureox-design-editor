---
name: futureox-incremental-test-runner
description: Run Futureox Design Rust, TypeScript, Electron desktop, and MCP test suites incrementally without redundant recompilation or unwanted GitHub Actions CI runs, using the 9-crate split workspace, selective Cargo features, platform-aware suite routing, and build-artifact freshness checks.
---

# Futureox Design: Incremental Test Runner & Local Merge Policy (No Redundant Recompilation, No Unwanted GitHub Actions)

Use this workflow whenever running tests, compiling Rust/WASM crates, or merging changes so Rust crates, WASM bindings, and Vite/Electron bundles are compiled **at most once per source change** and **never trigger unwanted GitHub Actions CI runs**.

## 1. Pick the Cheapest Test Tier That Covers Your Change

Always start from the lowest tier that exercises the modified layer and stop once the required boundary is verified:

| Tier | Compiles Rust/WASM? | Scope | Command |
| --- | --- | --- | --- |
| **Tier 0 — Zero compile (<10s)** | No | Repo contracts, license coverage, script hygiene, pure TS render contracts, MCP adapter, desktop host JS syntax & pure unit tests | `node scripts/check-repo-contracts.mjs`<br>`node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs scripts/run-regression-suite.test.mjs scripts/run-desktop-review.test.mjs`<br>`bun run --cwd frontend/design-client test:render-contracts`<br>`bun run --cwd frontend/design-client test:node-entries`<br>`bun run --cwd frontend/design-client test:renderer-contracts`<br>`bun run --cwd frontend/design-mcp check && bun run --cwd frontend/design-mcp test && bun run --cwd frontend/design-mcp test:integration`<br>`bun run --cwd frontend/design-desktop build:host` |
| **Tier 1 — Reuse WASM bindings** | Only if Rust kernel inputs changed | TypeScript typecheck & targeted Vitest suites | `bun run --cwd frontend/design-client build:kernel:reuse`<br>`bun run --cwd frontend/design-client typecheck`<br>`bun run --cwd frontend/design-client test -- --maxWorkers=2 <specific.test.ts>` |
| **Tier 2 — Incremental Rust leaf/selective checks** | Incremental only (`desktop-dev` profile or `--no-default-features`) | Targeted leaf crate tests or selective kernel checks | `CARGO_TARGET_DIR=<shared-target-dir> cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p <leaf-crate>`<br>`CARGO_TARGET_DIR=<shared-target-dir> cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --no-default-features --lib` |
| **Tier 3 — Reuse desktop build** | Only if `dist/build-manifest.json` is stale | Desktop host tests needing sidecars/agent & Electron E2E | `node frontend/design-desktop/scripts/build.mjs --fast --if-stale`<br>`node scripts/run-regression-suite.mjs --tier=fast\|standard` |

## 2. Avoid Repeated WASM & Desktop Rebuilds (`--if-stale` + Cross-Worktree Cache)

- **WASM kernel (`design-studio/scripts/build-web.py`)**:
  - Pass `--profile desktop-dev --if-stale` (or `bun run --cwd frontend/design-client build:kernel:reuse`) during development and test iteration.
  - `--if-stale` hashes all Rust/Cargo/vendor inputs (`design-foundation`, `design-noise`, `design-geometry`, `design-runtime`, `design-kernel`, `vendor/*`) and verifies generated files (`src/generated/design-kernel/*` + `public/kernel/design_kernel_bg.wasm`). When unchanged, it skips `cargo rustc` and `wasm-bindgen` in <0.2s.
  - Fresh worktrees automatically hydrate verified WASM bindings from `~/.cache/futureox-build/wasm/<sha256>` (override via `FUTUREOX_BUILD_CACHE_DIR`, disable via `FUTUREOX_BUILD_CACHE_DIR=0`), rejecting tampered cache entries by SHA-256.
  - `build-web.py` passes `--crate-type=cdylib` via `cargo rustc` only for `wasm32-unknown-unknown`, keeping `futureox-design-kernel` as a pure `rlib` on native hosts so macOS/Linux/Windows builds never link an unused ~45 MiB native shared library.
  - Reserve `--profile release` (Thin LTO + `codegen-units = 1`) for final release packaging or performance benchmarks.
- **Desktop bundle (`frontend/design-desktop/scripts/build.mjs`)**:
  - Pass `--fast --if-stale` when preparing Electron tests. If `dist/build-manifest.json` and all staged runtime files already match current sources and profile, the entire build is skipped immediately.
- **Unified regression runner (`scripts/run-regression-suite.mjs`)**:
  - Reuses existing built artifacts by design and fails fast (`exit 2`) if prerequisites are missing rather than silently recompiling.

## 3. Rust 9-Crate Workspace Split, Dependency Unification & Selective Compilation

The Rust workspace (`design-studio/Cargo.toml`) splits foundational math, LUTs, 2D vector geometry, and runtime/IO admission out of `futureox-design-kernel` so they compile once in parallel and stay cached across kernel edits:

- **`futureox-design-foundation` (`crates/design-foundation`)**: Leaf crate for `math`, `figma_sampling`, `error_codes` (canonical cross-boundary error constants mirrored 1:1 in `frontend/design-client/src/kernel/error-codes.ts`), `render_cancellation`, and `memory` ledgers (depends only on `serde`).
- **`futureox-design-noise` (`crates/design-noise`)**: Leaf crate owning all 11 deflated numerical LUTs (~11.6 MiB compressed / ~26.7 MiB raw), `clip_weight`, and `gabor` displacement fields. Compiles once and avoids re-embedding `.rodata` LUT sections when editing `futureox-design-kernel`.
- **`futureox-design-geometry` (`crates/design-geometry`)**: Pure 2D vector paths (`path`, `rounded`), boolean curves (`boolean`, `boolean_properties`), bounds, analytic segments, snapping, spatial smart guides, tile/zoom planning, and software sampling primitives (~9,000+ lines; depends only on `futureox-design-foundation`, `serde`, `serde_json`).
- **`futureox-design-runtime` (`crates/design-runtime`)**: Host-owned `capacity` admission (owns Windows-only `sysinfo`), streaming `large_json` scanner/copy-through exporter, bounded content-free `render_telemetry`, native `worker_pool`, and optional `ffmpeg_encode` (`video-export` feature).
- **Workspace dependency unification**: Keep shared native dependencies (`tokio`, `serde_json`, `sha2`, `base64`, `image`) feature-unified in `[workspace.dependencies]` and referenced via `<dep>.workspace = true` so Cargo compiles a single `rlib` across `design-kernel`, `design-gpu`, `design-desktop-backend`, `design-agent`, and `sqlx`.
- **Selective compilation on `futureox-design-kernel`**:
  - `default = ["pdf-interop", "heic-export", "video-export", "svg-export", "sketch-legacy-plist", "fig-zstd", "extra-raster-formats"]` keeps production/release builds 100% complete.
  - When iterating on core rendering, layout, scene graph, or GPU packets, skip optional format subsystems and their external crates (`plist`, `ruzstd`, `image/{webp,gif,tiff}`):
    ```bash
    CARGO_TARGET_DIR=<shared-target-dir> cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --no-default-features --lib
    CARGO_TARGET_DIR=<shared-target-dir> cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --no-default-features --lib --target wasm32-unknown-unknown
    ```
  - Enable single format boundaries selectively with `--no-default-features --features <feature>` (`pdf-interop`, `heic-export`, `video-export`, `svg-export`, `sketch-legacy-plist`, `fig-zstd`, `extra-raster-formats`).
- **Low-resource multi-agent concurrent isolation (avoid worktree sprawl)**:
  - **Skip creating a worktree** for read-only audits or single-agent Tier 0/1 edits that can run directly on a local branch in the primary checkout.
  - **Reuse 1–2 persistent slot worktrees** when reviewing/testing batches of PRs (`git checkout -f --detach origin/main`) instead of creating one worktree per PR (`pr-1..pr-20`), so incremental Cargo/tsbuildinfo caches are reused in place.
  - When a fresh isolated worktree is needed, bootstrap it in one command (<2s, ~0 extra disk):
    ```bash
    node scripts/prepare-worktree.mjs --worktree=/abs/path/to/worktree
    ```
    This symlinks `frontend/{design-client,design-desktop,design-mcp}/node_modules` strictly to the primary repository (never run `bun install` inside temporary worktrees and never symlink to another temporary worktree), CoW-clones `desktop-dev/{deps,build,.fingerprint}` via `scripts/seed-cargo-target.mjs` (`cp -cR` on macOS APFS / `--reflink=always` on Linux — **0 extra physical disk blocks** and **0 `.cargo-lock` contention**), and hydrates prebuilt WASM bindings.
  - **Never point multiple concurrent agents at the same `CARGO_TARGET_DIR`**: Cargo holds an exclusive `.cargo-lock` (`Blocking waiting for file lock on build directory`) and differing feature/branch flags cause incremental cache ping-pong. (Only a single solo agent may share `CARGO_TARGET_DIR`.)
  - Cap per-agent parallelism (`CARGO_BUILD_JOBS=2`, `RUST_TEST_THREADS=2`, `vitest run --maxWorkers=2`) so concurrent agents do not thrash host CPU cores or unified memory (e.g. 12 cores / 16 GiB RAM).
  - Unchanged WASM bindings hydrate automatically across worktrees from `~/.cache/futureox-build/wasm/<inputSha256>` (`build-web.py --if-stale`, overrideable via `FUTUREOX_BUILD_CACHE_DIR`) without invoking Cargo.
  - Scope Cargo commands to the affected crate (`-p futureox-design-foundation`, `-p futureox-design-noise`, `-p futureox-design-geometry`, `-p futureox-design-runtime`, `-p futureox-design-kernel`, `-p futureox-design-gpu`, `-p futureox-design-desktop-backend`, `-p futureox-design-agent`, `-p splash-glyph`) and specific `--test <target>` instead of compiling all 240+ integration test binaries at once.
  - Periodically prune orphaned old hashes in the primary repo's `design-studio/target/debug` when `desktop-dev` is the active profile.
  - **Mandatory teardown**: as soon as a worktree's work is merged/pushed or abandoned, tear it down via `git-isolated-worktree-cleanup` so `target/`, `dist/`, and worktree registrations never accumulate on disk.

## 4. Platform-Aware Test Routing

Do not run OS-specific suites on the wrong host; report skipped platform boundaries honestly:

- **Cross-platform (macOS / Linux / Windows)**:
  - `scripts/check-repo-contracts.mjs`, `scripts/*.test.mjs`
  - `frontend/design-client`: `typecheck`, `test:render-contracts`, `test:node-entries`, `test:renderer-contracts`, Vitest unit suites
  - `frontend/design-mcp`: `check`, `test`, `test:integration` (auto-skips Unix socket tests on Windows and Windows named-pipe tests on Unix)
  - Rust workspace unit & cross-platform integration tests
- **macOS (`darwin`)**:
  - Full `frontend/design-desktop` unit suite (`bun run --cwd frontend/design-desktop test`)
  - macOS-only suites (`sketch-menubar-1264`, `check-sketch26-*`, `#[cfg(target_os = "macos")]` Rust tests)
- **Windows (`win32`)**:
  - Use `npm run test:windows-ci` in `frontend/design-desktop` (enforces `test/windows-ci-exclusions.mjs` explicitly with no silent passes)
  - Windows-only tests (`windows-shell`, `windows-installer`, `windows-sign`, `release-windows-current`, `#[cfg(windows)]` Rust tests, named-pipe MCP test)
- **Linux (`linux`)**:
  - `linux-mime-and-pending-menu`, `#[cfg(unix)]` / `#[cfg(target_os = "linux")]` Rust tests, Unix-socket MCP integration
- **WASM (`wasm32-unknown-unknown`)**:
  - `cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --target wasm32-unknown-unknown`

## 5. Git Commit, Merge & Push Policy — Do NOT Trigger GitHub Actions

Repository workflows (`.github/workflows/repo-contracts.yml` on `push` + `pull_request`, and `windows-workspace-path.yml` / `release-windows-desktop.yml` on `pull_request`) spawn heavy Linux and Windows 2022/2025 runners. **Never trigger GitHub Actions unless the user explicitly asks to run remote CI.**

1. **Never push temporary/feature branches to `origin`**: Keep feature and worktree branches strictly local; pushing any unguarded branch triggers `repo-contracts.yml` (`on: push`).
2. **Never open or update a GitHub Pull Request (`gh pr create`) when Actions must stay off**: GitHub Actions **ignores `[skip ci]` on `pull_request` events**, so opening or updating a PR always triggers remote workflows.
3. **Verify locally first, merge locally into `main`, and include `[skip ci]` in the `HEAD` commit message**:
   - Run the required local verification tiers (Sections 1–4) before merging.
   - Merge into local `main` so the tip (`HEAD`) commit message contains `[skip ci]` (either fast-forward a commit whose subject/body ends with `[skip ci]`, or merge a multi-commit branch via `git merge --no-ff <branch> -m "Merge <branch>: <summary> [skip ci]"`).
   - When pushing `main` to `origin` (`git push origin main`), `repo-contracts.yml` (`on: push`) inspects the pushed `HEAD` commit for `[skip ci]` and skips all remote jobs, while `windows-workspace-path.yml` and `release-windows-desktop.yml` do not run on `push`.
4. **Confirm zero remote runs & clean up isolated worktrees**:
   - After pushing `origin/main`, verify with `gh run list --branch main --limit 3` (when `gh` is available) that no new workflow run was queued for the pushed SHA.
   - Immediately remove finished isolated worktrees and temporary local branches (`git worktree remove --force <wt> && git worktree prune && git branch -d <branch>`).

## 6. Honest Verification Scope

- Never extrapolate `typecheck`, Vitest/jsdom, or `--if-stale` artifact reuse into real-GPU Electron GUI acceptance.
- Always state which commands ran locally, which platform/targets and Cargo feature sets were verified, whether compiled artifacts were reused or freshly built, and confirm whether remote GitHub Actions runs were skipped.
