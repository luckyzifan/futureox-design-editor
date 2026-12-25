# Documentation Index

Executable contracts and tests are the source of truth for engineering rules:

- Repository boundaries, Electron hygiene, and link checks: `node scripts/check-repo-contracts.mjs`
- Debt that may only fall (ratchets) and file line budgets: `node scripts/check-ratchets.mjs`, baseline in `scripts/ratchet-baseline.json`
- Render flag polarity and precision invariants: `frontend/design-client/src/kernel/render-flag-policy.ts`
- Automation/MCP operation coverage manifest: `frontend/design-client/src/automation/operation-coverage.ts`

## Kept Reference & Human Documentation

- Architecture, data flow & engineering workflow: [ARCHITECTURE.zh-CN.md](ARCHITECTURE.zh-CN.md) · [DEV_WORKFLOW.zh-CN.md](DEV_WORKFLOW.zh-CN.md) · [LANGUAGE_BOUNDARIES.zh-CN.md](LANGUAGE_BOUNDARIES.zh-CN.md)
- Project overview: [README.md](../README.md) · [README.zh-CN.md](../README.zh-CN.md) · [CONTRIBUTING.md](../CONTRIBUTING.md)
- End-user desktop usage & roadmap: [USAGE.zh-CN.md](USAGE.zh-CN.md) · [ROADMAP.md](ROADMAP.md)
- Plugin format/API/platform support matrix and gaps (2026-12-20): [PLUGIN_SUPPORT_MATRIX_20261220.zh-CN.md](PLUGIN_SUPPORT_MATRIX_20261220.zh-CN.md)
- Native CLI plugin ABI v1 / v2 (2026-12-20): [NATIVE_PLUGIN_ABI_20261220.zh-CN.md](NATIVE_PLUGIN_ABI_20261220.zh-CN.md)
- Testing, acceptance & tracker status: [STANDARD_ACCEPTANCE_FLOW.md](testing/STANDARD_ACCEPTANCE_FLOW.md) · [PLATFORM_ACCEPTANCE_MATRIX.md](testing/PLATFORM_ACCEPTANCE_MATRIX.md) · [RELEASE_DESKTOP_ACCEPTANCE_84_85.md](testing/RELEASE_DESKTOP_ACCEPTANCE_84_85.md) · [LOCAL_REGRESSION_FLOW.zh-CN.md](verification/LOCAL_REGRESSION_FLOW.zh-CN.md) · [TRACKER_AUDIT_1696_91_131_20261223.zh-CN.md](verification/TRACKER_AUDIT_1696_91_131_20261223.zh-CN.md)
- Desktop, MCP, and testing guides: [design-desktop README](../frontend/design-desktop/README.md) · [design-mcp README](../frontend/design-mcp/README.md) · [testing README](../testing/README.md)
- Bundled/runtime-referenced guides: [ELECTRON_LOCAL_MCP.zh-CN.md](ELECTRON_LOCAL_MCP.zh-CN.md) · [FIGMA_MCP_FACADE.md](FIGMA_MCP_FACADE.md) · [FIGMA_PLUGIN_HOST_V1.md](FIGMA_PLUGIN_HOST_V1.md)
- Branding, licenses, and provenance: [BRANDING.md](BRANDING.md) · [LICENSE_COVERAGE.md](LICENSE_COVERAGE.md) · [PUBLICATION_ASSET_INVENTORY.md](PUBLICATION_ASSET_INVENTORY.md) · [UI_ASSET_PROVENANCE.md](UI_ASSET_PROVENANCE.md) · [FFMPEG_LINUX_PROVENANCE.md](FFMPEG_LINUX_PROVENANCE.md) · [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)
