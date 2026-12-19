---
name: futureox-worktree-cleanup
description: Remove git worktrees and isolated branches on Windows without following NTFS junctions into the main checkout. Use whenever deleting, pruning, or cleaning up worktrees, isolated branches, or their build directories (for example "删除隔离分支", "delete isolated branches", "remove worktrees", "free disk space by removing worktree folders"), and before running git worktree remove, rm -rf, or Remove-Item -Recurse on any worktree.
---

# Futureox Design: Worktree Cleanup on Windows

Isolated worktrees on this project are often wired to the main checkout with directory junctions (`mklink /J`): `frontend/*/node_modules`, `frontend/design-client/public/kernel`, and `frontend/design-client/src/generated` point back into the main checkout to save install and build time.

Git for Windows 2.45 `git worktree remove --force` **follows a junction and deletes the target's contents**. Removing one such worktree that way emptied the main checkout's `node_modules` and kernel artifacts. `git status` and `git add -A` read through junctions the same way, so they report and snapshot another checkout's files as if they were part of the worktree.

Treat every worktree directory as if it contained the main checkout.

## 1. Fix the set of worktrees before doing anything

Run `git worktree list` and classify each entry:

- **Keep**: the main worktree, worktrees another session is still using, and anything the user did not ask to clean.
- **Remove**: what remains.

Write the paths down. Do not operate on "whatever is listed at deletion time": other sessions create worktrees while you work.

## 2. Check for running work

A worktree in use is skipped and reported, not forced. Look for:

- a process whose command line, current directory, or loaded modules name the directory (the bundled script checks the command line; an editor with the folder open, or a watcher holding a handle, is only visible as a failed or partial delete);
- files changed in the last few minutes;
- another agent session that owns the worktree and is still running.

## 3. Remove worktrees with the bundled script

`scripts/remove-worktree-safely.ps1` refuses the main worktree, directories that are not worktrees, and directories a running process names. For a worktree it:

1. records `refs/backup/worktree-cleanup-<date>/heads/<branch>` for the tip;
2. when the tree is dirty, adds `wip/<branch>`, a commit on top of the tip holding the uncommitted and untracked work;
3. deletes every junction and symlink as a link, without descending into it;
4. prunes the worktree registration.

The branch itself is left in place. Run it from the repository root:

```powershell
# Preview: lists every link with its target and what would be removed
powershell -NoProfile -ExecutionPolicy Bypass -File .agents/skills/futureox-worktree-cleanup/scripts/remove-worktree-safely.ps1 D:\src\app-wt-a D:\src\app-wt-b -WhatIf

# Remove clean worktrees
powershell -NoProfile -ExecutionPolicy Bypass -File .agents/skills/futureox-worktree-cleanup/scripts/remove-worktree-safely.ps1 D:\src\app-wt-a D:\src\app-wt-b

# Remove a worktree with uncommitted changes (snapshotted to wip/<branch> first)
powershell -NoProfile -ExecutionPolicy Bypass -File .agents/skills/futureox-worktree-cleanup/scripts/remove-worktree-safely.ps1 D:\src\app-wt-a -Force

# What is left of a worktree whose .git file is already gone
powershell -NoProfile -ExecutionPolicy Bypass -File .agents/skills/futureox-worktree-cleanup/scripts/remove-worktree-safely.ps1 D:\src\app-wt-a -Leftover -Repo D:\src\app
```

A refusal is a reason to investigate, not a reason to add a switch. `-Force`, `-Leftover`, and `-SkipProcessCheck` are for cases you have confirmed by hand.

## 4. Delete the branches only after the worktrees are gone

```bash
git branch -D <branch>    # the tip is already under refs/backup/worktree-cleanup-<date>/heads/
git worktree list         # confirm what remains
```

Report what was removed, what was kept and why, and where the backups are.

## 5. Restoring

```bash
git for-each-ref refs/backup/worktree-cleanup-<date>
git worktree add <path> refs/backup/worktree-cleanup-<date>/heads/<branch>   # the branch tip
git worktree add <path> refs/backup/worktree-cleanup-<date>/wip/<branch>     # the tip plus the uncommitted work
```

Delete the backup refs once the removal is known to be right. Until then they keep the commits alive.

## Do not create junctions into another checkout

Share `CARGO_TARGET_DIR` between worktrees instead of linking `node_modules` or build outputs. A junction saves minutes once and turns every later removal into a hazard.
