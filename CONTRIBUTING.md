# Contributing

[Chinese (docs/zh)](docs/zh/CONTRIBUTING.md)

Thank you for helping build Futureox Design. Code, design feedback, reproductions, documentation, and translations are all welcome; a clearly described small issue is a great first contribution.

Keep discussions respectful, specific, and focused on the problem and improvements.

## Contribution license

Submit original changes under [GNU AGPL version 3 only](LICENSE) (`AGPL-3.0-only`). By contributing, you confirm that you have the right to submit the changes under those terms. Identify any separately licensed material and preserve its notices. See [license coverage](docs/LICENSE_COVERAGE.md).

## Finding a starting point

- Check existing [open issues](https://github.com/luckyzifan/futureox-design-editor/issues) to avoid duplicate reports.
- See the [roadmap](docs/ROADMAP.md) for current priorities, and the [2026-12-23 tracker audit](docs/testing/TRACKER_AUDIT_1696_91_131.md) for current reconciliation status on [#91](https://github.com/luckyzifan/futureox-design-editor/issues/91), [#131](https://github.com/luckyzifan/futureox-design-editor/issues/131), and [#1696](https://github.com/luckyzifan/futureox-design-editor/issues/1696).
- Share your approach in an issue before claiming larger features, new dependencies, or architectural changes.
- Code changes are not required: a clear reproduction, an original minimal fixture, or a documentation fix is valuable on its own.

## Setting up your development environment

Follow the [quick start](README.md#quick-start) to build and run the desktop client. Use the Rust toolchain pinned in [rust-toolchain.toml](rust-toolchain.toml) and `wasm-bindgen-cli 0.2.130`.

Install each frontend package separately and keep its lockfile intact. See the [desktop guide](frontend/design-desktop/README.md#develop-and-test) for Electron development details.

Read the relevant reference before changing a boundary:

| Change area | Read first |
| --- | --- |
| System architecture, data flows, dev workflow, and isolated worktrees | [Architecture & data flow](docs/ARCHITECTURE.md) · [Dev workflow & verification](docs/DEV_WORKFLOW.md) |
| UI, documentation, and repository layout | [Documentation index](docs/README.md) |
| Kernel, file formats, storage, and cross-platform boundaries | [Repository contracts (executable check)](scripts/check-repo-contracts.mjs) · [Language & shader boundaries](docs/LANGUAGE_BOUNDARIES.md) |
| Canvas, rendering, interaction, or performance | [Render flag policy & precision invariants](frontend/design-client/src/kernel/render-flag-policy.ts) · [Rendering skill](.agents/skills/futureox-rendering-first/SKILL.md) |
| Local automation and MCP | [MCP guide](frontend/design-mcp/README.md) |

## Opening a focused pull request

1. Fork the repository and create a branch from the latest `main`.
2. Keep each PR focused on one problem and its related documentation.
3. Run the checks that actually exercise your change and record the exact commands and observed results.
4. Explain the problem solved, user-visible behavior, related issue, and verification scope. Use `Refs #number` for partial fixes; use closing keywords only when the issue is fully resolved.
5. Address review feedback. Contributor attribution is preserved in Git history when merging.

Keep `target/`, `node_modules/`, `dist/`, transient logs, personal configuration, and unauthorized external design files out of commits. New fixtures should be original, publicly redistributable minimal samples with documented provenance.

## Verifying your changes

Pick checks that hit the modified path. For documentation changes, verify facts, links, and formatting. For behavior fixes, demonstrate the baseline failure and candidate pass with the same input.

For daily regression runs, use `node scripts/run-regression-suite.mjs --tier=fast` or the standardized acceptance runner `node scripts/run-acceptance.mjs`. For desktop pixel and performance A/B checks against built artifacts, use the [local regression flow](docs/testing/LOCAL_REGRESSION_FLOW.md).

```bash
# Focused Rust leaf crate or targeted Vitest verification
cargo test --locked --profile desktop-dev --manifest-path design-studio/Cargo.toml -p futureox-design-geometry
bun run --cwd frontend/design-client test --maxWorkers=2 --config camera-handoff.vitest.config.ts
```

After Rust changes, rebuild WASM and affected native binaries (`bun run --cwd frontend/design-client build:kernel:reuse` with `--if-stale`) before citing frontend results. When creating an isolated `git worktree`, initialize it outside the primary checkout with `node scripts/prepare-worktree.mjs --worktree=/abs/wt`, and tear it down immediately once merged or finished. Record long-lived verification conclusions in Markdown and clear raw logs, screenshots, and temporary copies after review. See [local test commands](testing/README.md) and [verification conclusions](docs/verification/README.md).

In your PR, list passing, failing, skipped, and unrun checks separately with reasons. CPU or jsdom runs prove only those paths; real GPU, desktop window, save/reopen, and performance conclusions require their own evidence.

## Documentation, translations, and visual assets

- Use the product name **Futureox Design** and the GitHub repository `luckyzifan/futureox-design-editor`. Keep search terms (such as Rust, vector editor, UI design, and Figma alternative) consistent with implemented features and the current Developer Alpha stage.
- English documentation is the default across the repository, and Chinese documentation is consolidated under `docs/zh/`. Keep [README.md](README.md) and [docs/zh/README.md](docs/zh/README.md) aligned on facts, commands, links, and project stage.
- Separate implemented behavior, verified scope, and future plans; never present local checks as whole-application guarantees.
- Screenshots should show the current application with original examples and documented provenance, reusing existing brand assets from [BRANDING.md](docs/BRANDING.md).

Review the [community scope](docs/COMMUNITY_SCOPE.md) and run `node scripts/check-community-boundary.mjs` after staging. Never submit proprietary source, keys, or customer data.
