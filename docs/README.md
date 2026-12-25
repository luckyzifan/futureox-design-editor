# Documentation Index

Executable contracts and tests are the source of truth for engineering rules:

- Repository boundaries, Electron hygiene, and link checks: `node scripts/check-repo-contracts.mjs`
- Debt that may only fall (ratchets) and file line budgets: `node scripts/check-ratchets.mjs`, baseline in `scripts/ratchet-baseline.json`
- Render flag polarity and precision invariants: `frontend/design-client/src/kernel/render-flag-policy.ts`
- Automation/MCP operation coverage manifest: `frontend/design-client/src/automation/operation-coverage.ts`

## Kept Reference & Human Documentation

- Architecture, data flow & engineering workflow: [ARCHITECTURE.md](ARCHITECTURE.md) · [DEV_WORKFLOW.md](DEV_WORKFLOW.md) · [LANGUAGE_BOUNDARIES.md](LANGUAGE_BOUNDARIES.md)
- Project overview: [README.md](../README.md) · [CONTRIBUTING.md](../CONTRIBUTING.md) · [Chinese documentation (docs/zh)](zh/README.md)
- End-user desktop usage & roadmap: [USAGE.md](USAGE.md) · [ROADMAP.md](ROADMAP.md)
- Plugin format/API/platform support matrix and gaps (2026-12-20): [PLUGIN_SUPPORT_MATRIX_20261220.md](PLUGIN_SUPPORT_MATRIX_20261220.md)
- Native CLI plugin ABI v1 / v2 (2026-12-20): [NATIVE_PLUGIN_ABI_20261220.md](NATIVE_PLUGIN_ABI_20261220.md)
- Testing, acceptance & tracker status: [STANDARD_ACCEPTANCE_FLOW.md](testing/STANDARD_ACCEPTANCE_FLOW.md) · [PLATFORM_ACCEPTANCE_MATRIX.md](testing/PLATFORM_ACCEPTANCE_MATRIX.md) · [RELEASE_DESKTOP_ACCEPTANCE_84_85.md](testing/RELEASE_DESKTOP_ACCEPTANCE_84_85.md) · [LOCAL_REGRESSION_FLOW.md](testing/LOCAL_REGRESSION_FLOW.md) · [DRAG_FRAME_BUDGET_GATES.md](testing/DRAG_FRAME_BUDGET_GATES.md) · [TRACKER_AUDIT_1696_91_131.md](testing/TRACKER_AUDIT_1696_91_131.md)
- Verification records: [verification/README.md](verification/README.md)
- Desktop, MCP, and testing guides: [design-desktop README](../frontend/design-desktop/README.md) · [design-mcp README](../frontend/design-mcp/README.md) · [testing README](../testing/README.md)
- Bundled/runtime-referenced guides: [ELECTRON_LOCAL_MCP.md](ELECTRON_LOCAL_MCP.md) · [FIGMA_MCP_FACADE.md](FIGMA_MCP_FACADE.md) · [FIGMA_PLUGIN_HOST_V1.md](FIGMA_PLUGIN_HOST_V1.md)
- Branding, licenses, and provenance: [BRANDING.md](BRANDING.md) · [LICENSE_COVERAGE.md](LICENSE_COVERAGE.md) · [PUBLICATION_ASSET_INVENTORY.md](PUBLICATION_ASSET_INVENTORY.md) · [UI_ASSET_PROVENANCE.md](UI_ASSET_PROVENANCE.md) · [FFMPEG_LINUX_PROVENANCE.md](FFMPEG_LINUX_PROVENANCE.md) · [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)
