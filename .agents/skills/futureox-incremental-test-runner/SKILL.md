---
name: futureox-incremental-test-runner
description: Run Futureox Design Rust, TypeScript, Electron desktop, and MCP test suites incrementally without redundant recompilation, using platform-aware suite routing and build-artifact freshness checks.
---

# Futureox Design: Incremental Test Runner (No Redundant Recompilation)

Use this workflow whenever running tests or verifying changes so Rust crates, WASM bindings, and Vite/Electron bundles are compiled **at most once per source change** instead of rebuilt on every test invocation.

## 1. Pick the Cheapest Test Tier That Covers Your Change

Always start from the lowest tier that exercises the modified layer and stop once the required boundary is verified:

| Tier | Compiles Rust/WASM? | Scope | Command |
| --- | --- | --- | --- |
| **Tier 0 — Zero compile (<10s)** | No | Repo contracts, script hygiene, pure TS render contracts, MCP adapter, desktop host JS syntax & pure unit tests | `node scripts/check-repo-contracts.mjs`<br>`node --test scripts/repo-contracts.test.mjs scripts/test-entrypoints.test.mjs scripts/run-regression-suite.test.mjs scripts/run-desktop-review.test.mjs`<br>`bun run --cwd frontend/design-client test:render-contracts`<br>`bun run --cwd frontend/design-client test:node-entries`<br>`bun run --cwd frontend/design-client test:renderer-contracts`<br>`bun run --cwd frontend/design-mcp check && bun run --cwd frontend/design-mcp test && bun run --cwd frontend/design-mcp test:integration`<br>`bun run --cwd frontend/design-desktop build:host` |
| **Tier 1 — Reuse WASM bindings** | Only if Rust kernel inputs changed | TypeScript typecheck & targeted Vitest suites | `bun run --cwd frontend/design-client build:kernel:reuse`<br>`bun run --cwd frontend/design-client typecheck`<br>`bun run --cwd frontend/design-client test -- --maxWorkers=2 <specific.test.ts>` |
| **Tier 2 — Incremental Rust tests** | Incremental only (`desktop-dev` profile) | Targeted Rust crate/integration tests | `CARGO_TARGET_DIR=<shared-target-dir> cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p <crate> --test <suite>` |
| **Tier 3 — Reuse desktop build** | Only if `dist/build-manifest.json` is stale | Desktop host tests needing sidecars/agent & Electron E2E | `node frontend/design-desktop/scripts/build.mjs --fast --if-stale`<br>`node scripts/run-regression-suite.mjs --tier=fast\|standard` |

## 2. Avoid Repeated WASM & Desktop Rebuilds (`--if-stale`)

- **WASM kernel (`design-studio/scripts/build-web.py`)**:
  - Pass `--profile desktop-dev --if-stale` (or `bun run --cwd frontend/design-client build:kernel:reuse`) during development and test iteration.
  - `--if-stale` hashes the kernel Rust/Cargo/vendor source inputs and verifies all generated files (`src/generated/design-kernel/*` + `public/kernel/design_kernel_bg.wasm`). When unchanged, it skips `cargo build` and `wasm-bindgen` in <0.2s.
  - Reserve `--profile release` (Thin LTO + `codegen-units = 1`) for final release packaging or performance benchmarks.
- **Desktop bundle (`frontend/design-desktop/scripts/build.mjs`)**:
  - Pass `--fast --if-stale` when preparing Electron tests. If `dist/build-manifest.json` and all staged runtime files already match current sources and profile, the entire build is skipped immediately.
- **Unified regression runner (`scripts/run-regression-suite.mjs`)**:
  - Reuses existing built artifacts by design and fails fast (`exit 2`) if prerequisites are missing rather than silently recompiling.

## 3. Share `CARGO_TARGET_DIR` Across Isolated Worktrees

Fresh Git worktrees start with an empty `design-studio/target/`, which triggers multi-minute cold rebuilds of `wgpu`, `sqlx`, `reqwest`, and `design-kernel`.

- Export a shared `CARGO_TARGET_DIR` pointing at a persistent target directory using the same pinned toolchain (`rust-toolchain.toml`) before running `cargo check`, `cargo test`, or `build-web.py`.
- Use `--profile desktop-dev` (no Thin LTO, 16 codegen units, incremental enabled) for iterative Rust test runs instead of `--release`.
- When running multiple Rust test filters against the same crate, compile once with `cargo test --no-run` and then invoke filtered test names so Cargo reuses the compiled test binary.
- Scope Cargo commands to the affected crate (`-p futureox-design-kernel`, `-p futureox-design-gpu`, `-p futureox-design-desktop-backend`, `-p futureox-design-agent`) and specific `--test <target>` instead of compiling all 240+ integration test binaries at once.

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

## 5. Honest Verification Scope

- Never extrapolate `typecheck`, Vitest/jsdom, or `--if-stale` artifact reuse into real-GPU Electron GUI acceptance.
- Always state which commands ran, which platform/targets were verified, and whether compiled artifacts were reused or freshly built.
