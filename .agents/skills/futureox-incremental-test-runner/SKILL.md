---
name: futureox-incremental-test-runner
description: Run Futureox Design pure-local desktop Rust, TypeScript, Electron desktop, and MCP test suites incrementally without redundant recompilation or unwanted GitHub Actions CI runs, using the split Rust workspace, selective Cargo features, platform-aware suite routing, build-artifact freshness checks, and flamegraph/multi-language profiling accelerators.
---

# Futureox Design: Incremental Test Runner & Local Merge Policy (No Redundant Recompilation, No Unwanted GitHub Actions)

Use this workflow whenever running tests, compiling Rust/WASM crates, or merging changes so Rust crates, WASM bindings, and Vite/Electron bundles are compiled **at most once per source change** and **never trigger unwanted GitHub Actions CI runs**.

## 1. Pick the Cheapest Test Tier That Covers Your Change

Always start from the lowest tier that exercises the modified layer and stop once the required boundary is verified:

| Tier | Compiles Rust/WASM? | Scope | Command |
| --- | --- | --- | --- |
| **Tier 0 — Zero compile (<10s)** | No | Repo contracts (including `pure-local-desktop-only` gate blocking any collaboration/Web-backend code), license coverage, script hygiene, pure TS render contracts, MCP adapter, desktop host JS syntax & pure unit tests | `node scripts/check-repo-contracts.mjs`<br>`node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs scripts/run-regression-suite.test.mjs scripts/run-desktop-review.test.mjs scripts/profile-flame.test.mjs`<br>`bun run --cwd frontend/design-client test:render-contracts`<br>`bun run --cwd frontend/design-client test:node-entries`<br>`bun run --cwd frontend/design-client test:renderer-contracts`<br>`bun run --cwd frontend/design-mcp check && bun run --cwd frontend/design-mcp test && bun run --cwd frontend/design-mcp test:integration`<br>`bun run --cwd frontend/design-desktop build:host` |
| **Tier 1 — Reuse WASM bindings** | Only if Rust kernel inputs changed | TypeScript typecheck & targeted Vitest suites | `bun run --cwd frontend/design-client build:kernel:reuse`<br>`bun run --cwd frontend/design-client typecheck`<br>`bun run --cwd frontend/design-client test -- --maxWorkers=2 <specific.test.ts>` |
| **Tier 2 — Incremental Rust leaf/selective checks** | Incremental only (`desktop-dev` profile or `--no-default-features`) | Targeted leaf crate tests or selective kernel checks | `CARGO_TARGET_DIR=<shared-target-dir> cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p <leaf-crate>`<br>`CARGO_TARGET_DIR=<shared-target-dir> cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --no-default-features --lib` |
| **Tier 3 — Reuse desktop build** | Only if `dist/build-manifest.json` is stale | Desktop host tests needing sidecars/agent & Electron E2E | `node frontend/design-desktop/scripts/build.mjs --fast --if-stale`<br>`node scripts/run-regression-suite.mjs --tier=fast\|standard` |

## 2. Avoid Repeated WASM & Desktop Rebuilds (`--if-stale` + Cross-Worktree Cache)

- **WASM kernel (`design-studio/scripts/build-web.py`)**:
  - Pass `--profile desktop-dev --if-stale` (or `bun run --cwd frontend/design-client build:kernel:reuse`) during development and test iteration.
  - `--if-stale` hashes all Rust/Cargo/vendor inputs (`design-foundation`, `design-native-accel`, `design-noise`, `design-geometry`, `design-color`, `design-raster`, `design-runtime`, `design-formats`, `design-gpu-packet`, `design-kernel`, `vendor/*`) and verifies generated files (`src/generated/design-kernel/*` + `public/kernel/design_kernel_bg.wasm`). When unchanged, it skips `cargo rustc` and `wasm-bindgen` in <0.2s.
  - Fresh worktrees automatically hydrate verified WASM bindings from `~/.cache/futureox-build/wasm/<sha256>` (override via `FUTUREOX_BUILD_CACHE_DIR`, disable via `FUTUREOX_BUILD_CACHE_DIR=0`), rejecting tampered cache entries by SHA-256.
  - `build-web.py` passes `--crate-type=cdylib` via `cargo rustc` only for `wasm32-unknown-unknown`, keeping `futureox-design-kernel` as a pure `rlib` on native hosts so macOS/Linux/Windows builds never link an unused ~45 MiB native shared library.
  - Reserve `--profile release` (Thin LTO + `codegen-units = 1`) for final release packaging or performance benchmarks.
- **Desktop bundle (`frontend/design-desktop/scripts/build.mjs`)**:
  - Pass `--fast --if-stale` when preparing Electron tests. If `dist/build-manifest.json` and all staged runtime files already match current sources and profile, the entire build is skipped immediately.
- **Unified regression runner (`scripts/run-regression-suite.mjs`)**:
  - Reuses existing built artifacts by design and fails fast (`exit 2`) if prerequisites are missing rather than silently recompiling.

## 3. Rust Workspace Split, Dependency Unification & Selective Compilation

The Rust workspace (`design-studio/Cargo.toml`) splits foundational math, LUTs, 2D vector geometry, color/blend, hardware SIMD/CoreText FFI, and runtime/IO admission out of `futureox-design-kernel` so they compile once in parallel and stay cached across kernel edits:

- **`futureox-design-foundation` (`crates/design-foundation`)**: Leaf crate for `math`, `figma_sampling`, `error_codes` (canonical cross-boundary error constants mirrored 1:1 in `frontend/design-client/src/kernel/error-codes.ts`), `render_cancellation`, and `memory` ledgers (depends only on `serde`).
- **`futureox-design-native-accel` (`crates/design-native-accel`)**: The only crate with audited `unsafe` FFI. C11 SIMD byte scanners — `json_plain_ascii_prefix` (NEON + SSE2 + scalar) and `canonical_base64_decoded_len` (NEON + SSE2 + scalar, so x86_64 Windows/Linux/macOS are accelerated too, not just ARM64) — differential-tested against scalar oracles. Cross-verified: `zig cc` compiles `csrc/simd_scan.c` for `x86_64-linux-gnu`, `x86_64-windows-gnu`, `aarch64-linux-gnu`; an x86_64 macOS differential harness run under Rosetta and a native ARM64 harness each pass ~12.1M checks with 0 failures. Also an in-process macOS CoreText C ABI PingFang outline bridge (`#ifdef __APPLE__`, correctly absent on Windows/Linux) replacing the old Swift `readLine`/JSON subprocess. `build.rs` compiles `csrc/*.c` with the cached `cc` crate; `wasm32` skips the C build and uses scalar fallbacks.
- **`futureox-design-noise` (`crates/design-noise`)**: Leaf crate owning all 11 deflated numerical LUTs (~11.6 MiB compressed / ~26.7 MiB raw), `clip_weight`, and `gabor` displacement fields. Compiles once and avoids re-embedding `.rodata` LUT sections when editing `futureox-design-kernel`.
- **`futureox-design-geometry` (`crates/design-geometry`)**: Pure 2D vector paths (`path`, `rounded`), boolean curves (`boolean`, `boolean_properties`), bounds, analytic segments, snapping, spatial smart guides, tile/zoom planning, and software sampling primitives (~9,000+ lines; depends only on `futureox-design-foundation`, `serde`, `serde_json`).
- **`futureox-design-color` (`crates/design-color`)**: Extended-range linear/Display-P3/HDR `color`, premultiplied `blend`, `color_controls`, ICC/cICP `image_color`, `image_mipmap`, `image_plane`, and `scanline_parallel`. Split out of the kernel so color/blend edits do not recompile the 180k-line kernel; `extra-raster-formats` forwards to `image/{webp,gif,tiff}`.
- **`futureox-design-gpu-packet`** owns the shared shader sources and the FGSC frame codec. Both the WASM and desktop build fingerprints cover its manifest, sources, and shaders.
- **`futureox-design-runtime` (`crates/design-runtime`)**: Host-owned `capacity` admission (owns Windows-only `sysinfo`), streaming `large_json` scanner/copy-through exporter (now SIMD-accelerated via `design-native-accel`), bounded content-free `render_telemetry`, native `worker_pool`, and optional `ffmpeg_encode` (`video-export` feature).
- **Workspace dependency unification**: Keep shared native dependencies (`serde_json`, `sha2`, `base64`, `image`) feature-unified in `[workspace.dependencies]` and referenced via `<dep>.workspace = true` so Cargo compiles a single `rlib`. `zip` uses `deflate-flate2-zlib-rs` (portable SIMD inflater) instead of the default `deflate` feature, dropping the heavy `zopfli` compressor from the lockfile.
- **`design-gpu` production binary is tokio-free**: `design-render` (`crates/design-gpu/src/main.rs`) drives `wgpu` adapter/device/map callbacks through a 30-line `#![forbid(unsafe_code)]` `poll::block_on` (std `Waker`/`thread::park`) instead of a Tokio runtime, reactor, timer wheel, and thread pool. `tokio` remains only in `[dev-dependencies]` for `#[tokio::test]` integration tests/benches. `design-desktop-backend` opens SQLite stores with direct `.await` (no `spawn_blocking`+`block_on` nesting). `design-agent` is intentionally left unchanged.
- **`mimalloc` global allocator on native binaries**: `design-desktop-backend`, `design-gpu`, and the kernel's native bins (`design-prepare`, `render`, `sketch_import`) set `#[global_allocator] static GLOBAL: mimalloc::MiMalloc`. In `design-kernel` the dependency is target-gated `cfg(not(target_arch = "wasm32"))` and the allocator statics are `#[cfg(not(target_arch = "wasm32"))]`, so the WASM lib never links mimalloc (verified absent from the wasm32 cargo tree). Allocation-only change — document semantics and rendered pixels are unaffected. MIT notices for `mimalloc`/`libmimalloc-sys` are staged via `release-component-inventory.mjs --write-notices`.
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
  - Scope Cargo commands to the affected crate (`-p futureox-design-foundation`, `-p futureox-design-native-accel`, `-p futureox-design-noise`, `-p futureox-design-geometry`, `-p futureox-design-color`, `-p futureox-design-runtime`, `-p futureox-design-kernel`, `-p futureox-design-gpu`, `-p futureox-design-desktop-backend`, `-p futureox-design-agent`, `-p splash-glyph`) and specific `--test <target>` instead of compiling all 240+ integration test binaries at once.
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

## 7. Performance Profiling, Multi-Language Accelerators & Bun/Electron Fast Paths

Use the right language for each layer; do not force everything through Rust/TS. Rendering exactness and host-owned policy still govern every path below.

- **Flamegraph (火炬图) & cross-process tracing**:
  - **Unified full-stack entry: `scripts/profile-flame.mjs --target=samply|cdp|inferno|xctrace`** (pure Node, `--dry-run` prints the plan, usage errors fail closed with exit 2; workflow doc: [全栈火焰图 profiling](../../../docs/verification/FULL_STACK_FLAMEGRAPH_PROFILING_20261211.zh-CN.md)):
    - `samply` wraps any Electron/Node benchmark command with `samply record --save-only` and samples the **whole process tree** — Electron main + Helper (Renderer/GPU), every Rust sidecar they spawn, and user-space GPU driver frames (off-CPU samples on macOS show lock/IPC waits as stacks). `--keep-names` first rebuilds the WASM kernel with `build-web.py --profile profiling --keep-names` (retains the WASM name section) and the four native sidecars with `cargo build --profile profiling` + `RUSTFLAGS=-C force-frame-pointers=yes`; `--stage-sidecars` copies those profiling binaries into desktop `dist/{bin,sidecar}` so the wrapped Electron run executes them.
    - `cdp` converts existing V8 `.cpuprofile` JSON (single file or the `profile-canvas.mjs` `cpu-profiles.json` envelope) into folded stacks + speedscope JSON + a self-contained interactive inferno-style flamegraph HTML — pure JS, zero external deps. `inferno` renders the same folded stacks through the real `inferno-flamegraph` binary (`cargo install inferno`) and fails closed when it is absent.
    - `xctrace` (macOS only) wraps `xcrun xctrace record --template 'Metal System Trace'` for Metal API/GPU hardware timelines plus process-tree CPU samples; open the `.trace` in Instruments or export with `xcrun xctrace export`.
  - `node frontend/design-desktop/scripts/profile-canvas.mjs FIXTURE.fd OUT_DIR` emits, per sampled target, a standalone `flamegraph-<target>.svg` (V8 self-time from `samples`+`timeDeltas`, subtree-width frames) **and** a bounded `trace.json` from Electron `contentTracing` (`disabled-by-default-v8.cpu_profiler,v8,ipc,gpu,blink,cc,toplevel`, `recordUntilFull`). Opt-in `DESIGN_PROFILE_CDP_TRACING=1` (default off) additionally starts renderer CDP `Tracing.start` (`devtools.timeline,v8.execute,disabled-by-default-v8.cpu_profiler,gpu`, `ReturnAsStream` + `recordUntilFull`) alongside `Profiler.start` and streams it to `cdp-trace.json` in bounded 1 MiB `IO.read` chunks. Load either trace in Perfetto / `chrome://tracing` to see Renderer↔Main↔worker↔stdio waits that a renderer-only CPU profile hides as idle gaps.
  - For native Rust/C/Swift mixed stacks, build with the symbol-retaining profile and sample with `samply` (install once: `cargo install --locked samply`):
    ```bash
    cargo build --profile profiling --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --bin design-render
    samply record design-studio/target/profiling/design-render --serve --backend metal
    ```
    `[profile.profiling]` inherits `release` with `debug = "line-tables-only"`, `strip = "none"`, `lto = false`, `codegen-units = 16` (fast profiling relinks); add `-C force-frame-pointers=yes` via `RUSTFLAGS` (what `profile-flame.mjs --keep-names` does) so samplers unwind optimized stacks. `.cargo/config.toml` sets `-C split-debuginfo=unpacked` on macOS to skip slow `dsymutil` (RUSTFLAGS shadows it, so the script re-adds it). `[profile.desktop-dev.package."*"] opt-level = 2` keeps third-party crates fast while workspace crates stay `opt-level = 1` for quick incremental links.
- **C11 SIMD + CoreText C ABI (`design-native-accel`)**: JSON plain-ASCII scanning and canonical Base64 validation run as 16-byte NEON **and SSE2** in C (both ARM64 and x86_64 accelerated), differential-tested against scalar oracles for every byte/alignment. Portability is proven, not assumed: `zig cc` cross-compiles the scanner for Linux x64 / Windows x64 / Linux ARM64, and an x86_64 differential harness run under Rosetta plus a native ARM64 harness each pass ~12.1M checks with 0 failures. macOS PingFang glyph outlines are read in-process through a CoreText C ABI (`pthread_once`-cached faces) instead of spawning the Swift `futureox-sketch-font-outlines` helper and parsing its stdout JSON; the Swift helper remains only as a fallback when the C bridge is unavailable.
- **`mimalloc` native allocator**: the backend, GPU renderer, and kernel native bins use `mimalloc::MiMalloc` as `#[global_allocator]` (target-gated off `wasm32`). This is the obvious remaining allocation squeeze for the high-churn scene/tile/JSON workloads; it changes allocation only, never rendering math. Verify with the release component inventory after `--write-notices` stages its MIT license.
- **Go parallel build-input hasher (opt-in)**: `tools/fastscan` (goroutines + `crypto/sha256`, hardware SHA on arm64) hashes build inputs in parallel. `scripts/fastscan.mjs` defaults to the byte-identical Node path; set `FUTUREOX_FASTSCAN=1` with a built binary (`bun run --cwd frontend/design-desktop fastscan:build`, or `FUTUREOX_FASTSCAN_BIN`) to delegate. `scripts/fastscan.test.mjs` proves Go and Node digests are identical and skips the Go case when `go` is absent.
- **Bun single-process host syntax gate**: `build:host` now runs `node scripts/check-host-syntax.mjs` (bounded parallel `node --check`, ESM-correct) instead of 22 serial cold Node starts; `build:host:bun` runs the same gate through `Bun.Transpiler` in one process. Both fail closed on any syntax error and check every `src/`+`scripts/` module (a superset of the old list).
- **Electron streaming + V8 code cache**: the `design-app://` scheme registers `codeCache: true` (V8 bytecode cache for hashed immutable JS) and `stream: true`; `isolated-session.mjs` streams assets ≥1 MiB (the ~28 MiB WASM kernel and ~17 MiB CJK fonts) via `Readable.toWeb(createReadStream(...))` with `Content-Length` from `stat`, so Chromium compiles WASM while bytes arrive and the main process never buffers a whole font/WASM. Small assets keep the buffered path; all CSP/nosniff/Cache-Control headers and `resourcePath` security checks are unchanged.
