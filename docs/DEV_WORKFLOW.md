# Development Workflow, Skills, Isolated Worktrees & Tiered Verification

This guide summarizes the standard day-to-day engineering workflow for Futureox Design: **routing project skills, setting up external isolated Git worktrees, keeping ratchets green, running 4-tier honest verification, and tearing down temporary workspaces cleanly**.

> Related reading: [Chinese (docs/zh)](zh/DEV_WORKFLOW.md) · [AGENTS.md](../AGENTS.md) · [System architecture & data flows](ARCHITECTURE.md) · [Standardized acceptance flow](testing/STANDARD_ACCEPTANCE_FLOW.md) · [Local regression & real-window A/B review](testing/LOCAL_REGRESSION_FLOW.md)

---

## 1. Rule Hierarchy & Project Skill Routing Table

Repository norms are organized into two layers:
1. **Non-negotiable global invariants**: [AGENTS.md](../AGENTS.md) (6 principles + core gate commands) and mechanical scripts (`scripts/check-repo-contracts.mjs`, `scripts/check-ratchets.mjs`).
2. **Domain-specific skills** under `.agents/skills/`: kept concise without duplicating rules, loaded on demand based on change scope:

| Skill | When to Read | Core Responsibilities & Deliverables | Related Docs / Scripts |
| --- | --- | --- | --- |
| [futureox-design-development](../.agents/skills/futureox-design-development/SKILL.md) | Architecture boundaries, shared edit transactions, polyglot/C++/mobile FFI, localization, splitting large files, safe cleanup | Preserve pure-local scope, single Rust semantics, canonical error codes, 3000-line/ratchet caps, and safe dead-code removal | [ARCHITECTURE.md](ARCHITECTURE.md) · [LANGUAGE_BOUNDARIES.md](LANGUAGE_BOUNDARIES.md) |
| [futureox-rendering-first](../.agents/skills/futureox-rendering-first/SKILL.md) | Canvas correctness, drag/zoom jank, frame pacing, CPU/GPU optimizations, shaders, exact export & readback | Protect exact output, keep experiments opt-in/default-off, separate 4 timing metrics, require cold/warm split + alternating A/B + negative controls | [LOCAL_REGRESSION_FLOW.md](testing/LOCAL_REGRESSION_FLOW.md) · [DRAG_FRAME_BUDGET_GATES.md](testing/DRAG_FRAME_BUDGET_GATES.md) |
| [futureox-incremental-test-runner](../.agents/skills/futureox-incremental-test-runner/SKILL.md) | Local verification after code changes, Cargo feature isolation, WASM/desktop artifact reuse, isolated worktree setup | Pick the narrowest effective checks, isolate Cargo workspace features, verify `--if-stale` manifests, cap host concurrency | [STANDARD_ACCEPTANCE_FLOW.md](testing/STANDARD_ACCEPTANCE_FLOW.md) · `scripts/prepare-worktree.mjs` |
| [futureox-windows-ai-testing](../.agents/skills/futureox-windows-ai-testing/SKILL.md) | Windows desktop/GUI/GPU testing, DX12/FXC/DXC/Vulkan acceptance, Playwright Electron or packaged EXE runs | Guarantee automatic default-workspace selection, avoid/intercept Win32 native modal dialogs, run physical Windows x64 byte-exact render acceptance | [PLATFORM_ACCEPTANCE_MATRIX.md](testing/PLATFORM_ACCEPTANCE_MATRIX.md) · `test:windows-render` |
| [repo-storage-shrink](../.agents/skills/repo-storage-shrink/SKILL.md) | Post-merge/push/abandonment worktree & branch teardown, build artifact stripping, `.git` and stale cache compaction | Skip active processes & primary checkout safely, preserve test comparison outputs, support `--backup-dirty` and `--archive-unmerged` zero-loss cleanup | `.agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs` |

---

## 2. End-to-End Standard Development Flow

```mermaid
flowchart LR
    S1["1. Sync baseline\ngit fetch origin main"] --> S2["2. Create external worktree\ngit worktree add + prepare-worktree.mjs"]
    S2 --> S3["3. Code within boundaries & ratchets\n(3000-line cap / sibling submodules)"]
    S3 --> S4["4. Tiered verification\nL0 static gates -> L1 incremental -> L2 acceptance -> L3 real-GPU A/B"]
    S4 --> S5["5. Honest report & land\nOpen PR or authorized ff merge to main"]
    S5 --> S6["6. Immediate teardown\nRemove temp worktree, branch & compiled copies"]
```

### Step 1: Verify Baseline & Revision

Before implementing, reviewing, or benchmarking, check the real working tree status and base revision—never assume a module or script exists from memory:

```bash
git fetch origin main
git status --short --branch
git rev-parse --short origin/main
```

### Step 2: Create an External Isolated Branch & Zero-Copy `git worktree`

For parallel tasks or clean baseline comparisons, use an isolated branch and `git worktree` following three hard rules:

1. **Place the worktree OUTSIDE the primary repository directory** (e.g., `../wt-<topic>`, never inside a subdirectory of the primary checkout):
   Cargo merges every `.cargo/config.toml` walking upward from the working directory. Nesting a worktree inside the primary checkout appends `[target.<triple>] rustflags` twice, invalidating every native build fingerprint and preventing cache reuse.
2. **Initialize in seconds with `scripts/prepare-worktree.mjs`** (no fresh `bun install` or cold Cargo build):

```bash
# Create an isolated branch & worktree outside the primary checkout from origin/main
git worktree add -b feat/<topic> ../wt-<topic> origin/main

# Zero-copy hydration: symlink frontend/*/node_modules + CoW-clone desktop-dev Cargo cache + hydrate WASM
node scripts/prepare-worktree.mjs --worktree="$(cd ../wt-<topic> && pwd)" --profile=desktop-dev
```

On macOS, a new worktree for a renderer-only change can reuse a trusted local desktop-dev output from another worktree of this repository. Use this option during initialization, before creating the destination desktop output. It skips Cargo cache seeding. Keep the same toolchain environment, native features and render flags for the subsequent build.

```sh
node scripts/prepare-worktree.mjs --worktree=/abs/new-tree --mac-renderer-from=/abs/built-tree
cd /abs/new-tree
node frontend/design-desktop/scripts/build.mjs --fast --if-stale
```

The opt-in path checks the source and cloned manifests and native digests. A renderer change still requires the normal build to refresh the UI. A stale output, cross-target build, missing addon reference, changed native inputs or a different build context stops reuse. Run ordinary worktree preparation and build if reuse is unavailable. The logical size of a copy-on-write tree does not measure additional physical disk consumption.

3. **Concurrency & isolation boundaries**:
   - If a nested worktree is unavoidable, export `recommendedEnv.CARGO_ENCODED_RUSTFLAGS` reported by `prepare-worktree.mjs` so rustflags do not stack.
   - Give concurrent builds separate `CARGO_TARGET_DIR` values and cap at `CARGO_BUILD_JOBS=2`, `VITEST_MAX_WORKERS=2` (or `--concurrency=1`) on busy hosts.
   - **Never touch uncommitted changes in the primary checkout or another session/agent's worktree.**

### Step 3: Code Within Boundaries & Ratchets

- **Focused diffs**: Keep each branch/PR scoped to one problem; do not mix unrelated refactors, temporary logs, personal configs, or unauthorized design files.
- **Line-count caps & ratchets**:
  - No shipped source file may exceed **3000 lines**, and files already recorded in `scripts/ratchet-baseline.json` may only shrink, never grow.
  - Extract new logic into focused sibling submodules instead of appending to capped files (such as `Canvas.tsx`, `App.tsx`, or `Inspector.tsx`).
  - When a refactor lowers a ratchet metric, lock in the improvement with `node scripts/check-ratchets.mjs --lower-baseline` (raising a count requires a deliberate, reviewed baseline edit—never a flag).
- **Artifact refresh after Rust edits**:
  - Refresh client WASM bindings: `bun run --cwd frontend/design-client build:kernel:reuse` (`--if-stale`).
  - Fast desktop iteration: `node frontend/design-desktop/scripts/build.mjs --fast --if-stale` (`desktop-dev` profile: opt-level 1, no LTO, 16 codegen units, incremental).
  - If an edit touches native headers, build scripts, or shader inputs outside the fingerprint list, omit `--if-stale` or rebuild in a clean output directory.
  - Formal release or final performance acceptance always uses `--release` builds validated against `build-manifest.json` (`assertCurrentDesktopBuild`).

---

## 3. Four-Tier Verification Matrix

Start at the narrowest boundary exercised by the change and escalate deliberately—avoid unnecessary full rebuilds while never skipping required contracts.

### L0: Fast Static Gates & Cross-Repo Smoke (Run on Every Change)

Requires no Rust/WASM rebuild or Electron packaging; verifies architecture contracts, debt ratchets, render flag policy, desktop host unit tests, MCP, and script entry points in seconds:

```bash
node scripts/check-repo-contracts.mjs
node scripts/check-ratchets.mjs
node scripts/run-regression-suite.mjs --tier=fast
```

For documentation or skill updates, also run the script contract suites:

```bash
node --test scripts/repo-contracts.test.mjs scripts/check-ratchets.test.mjs scripts/test-entrypoints.test.mjs scripts/bun-version.test.mjs
```

### L1: Incremental Targeted Verification by Boundary

| Changed Area | Focused Command(s) |
| --- | --- |
| **Rust leaf crate / logic** | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p <crate-name>` |
| **Cargo feature isolation** (prevents workspace default features masking gaps) | `cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features`<br>`cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-kernel --lib --no-default-features --target wasm32-unknown-unknown`<br>`cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --lib`<br>`cargo check --locked --manifest-path design-studio/Cargo.toml -p futureox-design-mobile-ffi --lib` |
| **Shaders (WGSL / GLSL)** | `python3 design-studio/scripts/generate-rational-glsl.py --check`<br>`python3 design-studio/scripts/generate-bounded-sampling-glsl.py --check`<br>`python3 design-studio/scripts/generate-certified-rational-glsl.py --check`<br>`cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-gpu --test suite_gpu_shaders` |
| **Canvas scheduling & render policy** | `bun run --cwd frontend/design-client test:render-contracts`<br>`bun run --cwd frontend/design-client test --maxWorkers=2 src/kernel/tile-scheduler.test.ts src/kernel/navigation-refinement.test.ts src/kernel/gpu/raster-queue-pacer.test.ts src/kernel/frame-measurements.test.ts` |
| **Electron main-process modules** | `bun run --cwd frontend/design-desktop build:host:bun` (rapid feedback) -> `bun run --cwd frontend/design-desktop build:host` (Node syntax check) -> affected `node --test frontend/design-desktop/test/<suite>.test.mjs` |
| **Native C/C++17 & mobile FFI** | `cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-native-accel --lib`<br>`node scripts/verify-native-accel-cross.mjs --require-zig --json`<br>`node scripts/verify-mobile-bindings.mjs` |
| **Local Go dev tools** | `(cd tools/fastscan && go vet ./... && go test -race ./...)`<br>`(cd tools/rendercheck && go vet ./... && go test -race ./...)` |
| **Local MCP adapter** | `bun run --cwd frontend/design-mcp check && bun run --cwd frontend/design-mcp test` |

### L2: Standardized 7-Stage Acceptance & OS-Partitioned Matrix

Run for cross-module changes, concurrency/security boundaries, or performance gates:

```bash
# Preview the execution plan on this OS (highlights reusable contract steps)
node scripts/run-acceptance.mjs --dry-run

# Run full 7-stage acceptance (contracts / platform-matrix / concurrency / human-ops / boundaries / perf-gate / cleanup-audit)
node scripts/run-acceptance.mjs --concurrency=auto

# Inspect or run the OS-partitioned matrix (native OS + shared suites, explicitly separating cpu/webgpu/native)
node scripts/run-platform-matrix.mjs --dry-run

# Standard/full regression including built Electron product suites
node scripts/run-regression-suite.mjs --tier=standard
```

### L3: Real-Window Electron & Hardware GPU Alternating A/B Acceptance

Any change to rendering pipelines, shaders, frame scheduling, large-file cold open, interactive feel, or packaging requires real Electron / hardware GPU evidence—never substitute L0–L2 runs:

1. **macOS Metal real-window functional & alternating A/B review** (see [LOCAL_REGRESSION_FLOW.md](testing/LOCAL_REGRESSION_FLOW.md)):
   ```bash
   # List available tiers and cases
   node scripts/run-desktop-review.mjs --list

   # Candidate smoke check
   node scripts/run-desktop-review.mjs --tier=smoke --candidate=/abs/path/to/candidate

   # Paired two-worktree alternating (--rounds=2) byte-exact pixel + timing comparison
   node scripts/run-desktop-review.mjs --tier=quick \
     --baseline=/abs/path/to/main-wt --candidate=/abs/path/to/candidate-wt \
     --fixture-dir=/abs/path/to/fixtures --rounds=2 --json-out=/abs/path/to/qa.json
   ```
   - Verdict criteria: exact final frame camera, physical dimensions, DPR, and RGBA SHA-256 must match byte-for-byte; include negative controls; report cold start and steady motion separately; never label software rAF or submit counts as physical display FPS.
2. **Windows x64 hardware GPU & GUI acceptance** (follow [futureox-windows-ai-testing](../.agents/skills/futureox-windows-ai-testing/SKILL.md)):
   - Always use isolated profiles (`--desktop-acceptance-profile` / `--desktop-isolated-profile`) or pre-seeded `workspace-selection-v1.json` so native Win32 chooser dialogs never block `app.firstWindow()`.
   - Run `bun run --cwd frontend/design-desktop test:windows-ci` (listing exclusions explicitly) and physical-host `bun run --cwd frontend/design-desktop test:windows-render` / `test:windows-native-gpu` (verifying CPU, DX12/FXC, Vulkan, and DX12/DXC byte equality).
3. **Packaged bundle & 12-step real-machine acceptance** (see [RELEASE_DESKTOP_ACCEPTANCE_84_85.md](testing/RELEASE_DESKTOP_ACCEPTANCE_84_85.md)):
   ```bash
   bun run --cwd frontend/design-desktop package:native
   bun run --cwd frontend/design-desktop verify:package
   ```

---

## 4. Honest Reporting & Pre-Merge Checklist

Before opening a PR or landing on `main`:

- [ ] **Aligned to baseline**: Fetched `origin/main` and rebased or fast-forwarded cleanly with no conflict markers.
- [ ] **Mechanical gates green**: `check-repo-contracts.mjs`, `check-ratchets.mjs`, and relevant L0–L3 checks pass; ran `--lower-baseline` if a ratchet decreased.
- [ ] **No leaked secrets or machine-local paths**: Zero user home paths (such as `/Users/<user>/...` or `C:\Users\<user>\...`), temporary tokens, unauthorized design files, or large build artifacts.
- [ ] **Honest verification scope**: Separate **passed / failed / skipped / not run** commands with short SHA, build profile (`desktop-dev` vs `release`), OS, and GPU adapter; never extrapolate unit or CPU runs into real-GPU Electron acceptance.
- [ ] **Push conventions**: Never push temporary branches unrequested; when authorized to land/push directly to `main`, follow the repository `[skip ci]` commit suffix convention and **never force-push `main`**.

---

## 5. Immediate Post-Task Worktree & Storage Teardown

**Mandatory lifecycle rule**: Release temporary isolated worktrees, temporary local branches, and compiled build copies immediately after merge, push, or abandonment, retaining only long-lived test comparison results (`.md`, `.json`, `.rgba`, `shots/`).

### 5.1 Remove a Single Isolated Worktree Immediately

Switch out of the worktree, verify no unsaved work remains, and tear down both worktree and branch:

```bash
# Confirm the worktree is merged/pushed and clean
git -C /abs/path/to/wt-<topic> status --short

# Remove worktree, prune metadata, and delete the merged local branch
git -C /abs/path/to/main-repo worktree remove --force /abs/path/to/wt-<topic>
git -C /abs/path/to/main-repo worktree prune
git -C /abs/path/to/main-repo branch -d feat/<topic>
```

### 5.2 Repo-Wide Safe Storage Shrink (`repo-storage-shrink`)

To reclaim disk space across historical merged worktrees/branches, compiled artifacts, and stale build caches, run the bundled zero-dependency script (fail-closed by default; protects running processes, the primary checkout, active branches, and test comparison files):

```bash
# Step 1: Always preview first
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs --dry-run

# Step 2: Execute standard safe cleanup
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs

# Preview only yesterday's branches and worktrees
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs --date yesterday --dry-run

# Zero-data-loss cleanup including dirty/unmerged idle worktrees
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs --backup-dirty --archive-unmerged

# Add --protect-codex to skip all codex/* resources
```

Verify three things after cleanup:
1. `git worktree list` and `git branch` retain only `main` and genuinely active work.
2. `git status --short` in the primary checkout is untouched.
3. Compare `df -h` physical free space before vs. after (logical `du` overstates savings on APFS/CoW).

---

## 6. Common Engineering Pitfalls

| Symptom | Root Cause | Standard Fix |
| --- | --- | --- |
| `cargo` recompiles all dependencies from scratch inside an isolated worktree | Worktree was created inside the primary checkout, stacking `.cargo/config.toml` `rustflags` twice | Move the worktree **outside** the primary checkout and re-run `scripts/prepare-worktree.mjs` |
| `--if-stale` reports a cache hit even though changes did not take effect | Modified a native header, shader, or build script not listed in the fingerprint manifest | Re-run without `--if-stale` once and inspect `build-inputs.mjs` / `build-web.py` |
| `check-ratchets.mjs` fails on line count | An edit pushed a shipped source file over 3000 lines or above its recorded baseline | Extract new logic into a focused sibling submodule instead of growing the capped file |
| Windows automated tests hang on `app.firstWindow()` | Non-isolated launch opened the blocking Win32 native workspace chooser modal | Launch with `--desktop-isolated-profile` / `--desktop-acceptance-profile` or pre-seed `workspace-selection-v1.json` |
| `check-repo-contracts.mjs` reports local path or broken link violations | `.md` or `SKILL.md` contains a machine-local absolute path or outdated relative link | Replace with relative repository links or generic placeholders (`/abs/path/to/...`) |
