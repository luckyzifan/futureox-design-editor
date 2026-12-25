---
name: repo-storage-shrink
description: Universal local Git repository storage shrinker for any project (Rust, Node, Bun, Electron, Python, Go, monorepos). Safely deletes dated (e.g. yesterday's) or merged isolated Git worktrees and local branches (including idle codex/* worktrees and branches, with optional --protect-codex, --backup-dirty, and --archive-unmerged zero-data-loss guards), strips unused compiled build artifacts while preserving test result files, trims stale auto-discovered build caches (Rust target/ incremental/examples/cross-debug and large stale JS bundler caches) without disrupting active builds, and compacts .git/ and .git/lfs/. Use whenever the user asks to delete yesterday's or old isolated branches/worktrees, clean codex worktrees/branches, remove unused build artifacts, reclaim disk space, or shrink local repo storage.
---

# Universal Repo Storage Shrink & Isolated Branch Cleanup

Project-agnostic workflow and zero-dependency Node script to reclaim real disk
space across **any** local Git repository while keeping active processes, warm
builds, and test result files intact.

## Safety Invariants (Fail-Closed by Default)

1. **Zero hardcoding — auto-discovers repo layout**:
   - Auto-detects the default base branch (`origin/HEAD`, `main`, or `master`).
   - Dynamically discovers all symlinks inside worktrees (up to depth 4, excluding
     nested child worktrees) for both inbound-reference checks and safe
     pre-removal unlinking.
   - Auto-discovers Rust `target/` directories next to `Cargo.toml` (up to depth
     2) and large stale JS caches (`.vite`, `.turbo`, `.parcel-cache`,
     `.next/cache`, `node_modules/.cache` >= 50 MiB).
2. **Never disturbs live or active work**:
   - Never removes the primary repo, default branch (`main`/`master`), `HEAD`, or
     any branch checked out in a surviving worktree.
   - Skips any worktree, artifact dir, or cache referenced by a running OS
     process (`ps -eo pid=,args=`) or by inbound symlinks from surviving worktrees.
   - Skips worktrees/branches modified within `--min-age-minutes` (default `30`).
3. **Zero-data-loss handling for dirty & unmerged work (including `codex/*`)**:
   - Includes idle, clean, merged `codex` worktrees and `codex/*` branches by
     default (pass `--protect-codex` to skip all `codex` resources).
   - **Fail-closed by default** on dirty worktrees and unmerged commits: skips
     them unless explicitly opted in with:
     - `--backup-dirty`: saves `status.txt`, `unstaged.patch`, `staged.patch`,
       and small untracked files (`< 5 MiB`) to
       `<repo>/.local/cleanup-backup-<YYYYMMDD>/` before removing the worktree.
     - `--archive-unmerged`: records unmerged commit tips under
       `refs/archive/stale-<YYYYMMDD>/*` before deleting the branch/worktree.
4. **Preserves all test comparison result files**:
   - **Keep**: reports (`*.md`, `*.html`, `*.json`, `*.log`, `*.txt`), pixel dumps
     (`*.rgba`), screenshots (`shots/`), run outputs (`runs/`, `raw/`, `results/`),
     fixtures (`fixtures/`), test helper tools (`tools/`), evidence zips
     (`*-evidence.zip`), backup dirs (`*cleanup-backup-*`), and scripts.
   - **Remove**: packaged `.app` copies (excluding `tools/*.app`), compiled
     bundle/checkout dirs (`app-host/`, `builds/` subdirs while keeping top-level
     result/log files, `main-builds/`, `bundles*`, `build-*`, `bench-dist-*`,
     `bench-base*`, `bench-cand`, `baseline-repo`, `*-wasm`, `source*`,
     `latest-<hex-sha>`), `.wasm` >= 1 MiB, and nested `target/`/`node_modules/`
     inside artifact directories (never inside registered worktrees).
5. **Keeps active builds warm & Git safe for concurrent worktrees**:
   - Never wipes Rust `deps/`, `build/`, `.fingerprint/`, or recent sessions
     (`< --cache-stale-hours`, default `6`).
   - Runs `git worktree prune`, `git lfs prune` (when LFS is present), and
     `git gc --prune=2.days.ago` (refuses `--gc-prune now`).

## Workflow

Run the bundled zero-dependency Node script
[shrink-repo-storage.mjs](./scripts/shrink-repo-storage.mjs) from the repository
root (or pass `--repo /path/to/any-repo` to clean another repository).

### Step 1: Always preview first (`--dry-run`)

```bash
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs \
  --repo /path/to/repo \
  --dry-run
```

Preview **yesterday's** isolated branches/worktrees + artifact & cache shrink:

```bash
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs \
  --repo /path/to/repo \
  --date yesterday \
  --dry-run
```

### Step 2: Execute safe storage shrink

Standard repo-wide shrink (idle clean merged branches/worktrees including `codex`,
compiled artifacts, stale build caches, Git LFS & safe GC):

```bash
node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs \
  --repo /path/to/repo
```

Common variations:

- **Full sweep including dirty/unmerged idle worktrees with zero data loss**
  (auto-backs up dirty diffs to `.local/cleanup-backup-<YYYYMMDD>/` and archives
  unmerged tips to `refs/archive/stale-<YYYYMMDD>/*`):
  ```bash
  node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs \
    --repo /path/to/repo \
    --backup-dirty \
    --archive-unmerged
  ```
- **Clean yesterday's isolated branches/worktrees + shrink storage**:
  ```bash
  node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs \
    --repo /path/to/repo \
    --date yesterday
  ```
- **Skip `codex` resources**: add `--protect-codex`.
- **Also prune >7d standalone scratch build targets (`cargo-target*` / `wt-target`)**:
  ```bash
  node .agents/skills/repo-storage-shrink/scripts/shrink-repo-storage.mjs \
    --repo /path/to/repo \
    --scope all \
    --scratch-root ~/.gemini/antigravity/brain \
    --scratch-stale-days 7
  ```
- **Custom artifact directory or extra Cargo target**:
  pass `--artifact-dir <dir>` and/or `--cargo-target <dir>` (repeatable).
- **Machine-readable output**: add `--json`.

### Step 3: Post-Cleanup Verification

1. Confirm `git -C <repo> status --short` in the primary repo is unchanged.
2. Confirm `git -C <repo> worktree list` and `git -C <repo> branch` retain only
   the default branch and active work.
3. Compare `df -h <repo>` before vs. after (report **physical** reclaimed GiB;
   on APFS/CoW filesystems logical `du` totals exceed physical freed blocks).
4. If `--backup-dirty` or `--archive-unmerged` ran, report the backup directory
   path and `refs/archive/` namespace so nothing is hidden from the user.
