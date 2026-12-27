# Verification Conclusions

Markdown verification records capture the exact scope supported by a real test run. See [local test commands](../../testing/README.md) for reproduction entry points and [CONTRIBUTING.md](../../CONTRIBUTING.md) for submission standards.

## Active Testing & Acceptance Guides

Active operational guides live in [`docs/testing/`](../testing/):

- [Standardized 7-stage acceptance flow](../testing/STANDARD_ACCEPTANCE_FLOW.md)
- [Platform acceptance matrix](../testing/PLATFORM_ACCEPTANCE_MATRIX.md)
- [Local regression & real-window A/B review flow](../testing/LOCAL_REGRESSION_FLOW.md)
- [Drag frame budget gates & benchmark variants](../testing/DRAG_FRAME_BUDGET_GATES.md)
- [Release desktop & MCP acceptance (#84 / #85)](../testing/RELEASE_DESKTOP_ACCEPTANCE_84_85.md)
- [2026-12-23 tracker audit (#1696 / #91 / #131)](../testing/TRACKER_AUDIT_1696_91_131.md)

## Required Details for a Verification Record

- Date, OS, and architecture. For visual or timing runs, also include hardware, GPU/driver, DPR, window size, build profile, and relevant feature switches.
- Tested commit or working-tree diff, toolchain versions, WASM/native artifact provenance, and fixture IDs/hashes (separately for baseline and candidate).
- Exact commands, inputs, reusable scripts, expected assertions, observed results, and boundaries—listing passed, failed, skipped, and unrun scopes separately.
- Quality, performance, or release conclusions must state the active thresholds, observed numbers, and rejection conditions. Retain summaries, key metrics, and hashes; clear transient debug outputs after review.

## Verification records

- [Recent results and referenced guides in Chinese](../zh/verification/README.md)
- [Earlier English reports at the archived revision](https://github.com/luckyzifan/futureox-design-editor/tree/ccf417636c40628cadc924e285c0638238f54e4f/docs/verification)
- [Earlier Chinese reports at the archived revision](https://github.com/luckyzifan/futureox-design-editor/tree/ccf417636c40628cadc924e285c0638238f54e4f/docs/zh/verification)
