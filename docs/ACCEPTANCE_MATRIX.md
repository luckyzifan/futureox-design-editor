# Platform- and Backend-Isolated Acceptance Matrix

`scripts/run-acceptance-matrix.mjs` provides a single machine-readable entrypoint for repository verification across operating systems and rendering backends.

## Platform Isolation Rules

- **Windows (`win32`)**: Executes Windows desktop host suites (`test:windows-ci`), Windows packaging/signing/installer suites, and Windows SQLite workspace path durability tests. Never runs macOS- or Linux-only lanes.
- **macOS (`darwin`)**: Executes macOS desktop host suites, Metal/native GPU contracts, and macOS packaging/font-outline checks. Never runs Windows- or Linux-only lanes.
- **Linux (`linux`)**: Executes Linux desktop host suites, Linux MIME/desktop contracts, Rust workspace checks, and cross-platform common suites. Never runs Windows- or macOS-only lanes.

Foreign-platform lanes are recorded explicitly as `not_run` with a machine-readable reason (`platform_isolated:...`) rather than silently skipped as passing.

## Common Cross-Platform Matrix

Every platform shares the common matrix covering:

- **Repository & render-policy contracts**: `scripts/check-repo-contracts.mjs`, `render-flag-policy.test.mjs`, `render-diagnostics.test.mjs`, `render-policy.test.ts`
- **Render backends**: `cpu`, `webgpu`, and `native` (`futureox-design-gpu`)
- **File formats & hierarchy conversion**: `.fd`, `.fig`, `.sketch`, `.svg`, raster imports, and container/layout hierarchy conversion suites
- **MCP adapter**: `frontend/design-mcp` unit and transport suites

## Commands

```bash
# Inspect the acceptance plan for the current host without executing commands
node scripts/run-acceptance-matrix.mjs --plan

# Inspect the Windows or macOS plan on any host
node scripts/run-acceptance-matrix.mjs --platform=win32 --plan
node scripts/run-acceptance-matrix.mjs --platform=darwin --plan

# Run common + current-platform lanes with isolated temp cleanup
node scripts/run-acceptance-matrix.mjs --json

# Capture cross-dimensional machine-readable performance metrics
node scripts/capture-perf-metrics.mjs --output=perf-report.json
```

## Cleanup Guarantees

- Every matrix and performance run creates an isolated scratch root via `scripts/lib/test-scratch.mjs` and deletes it inside `finally`.
- On Windows, `stopTestTree()` terminates the entire descendant process tree via `taskkill /PID <pid> /T /F`; on POSIX it signals the detached process group (`-pid`).
- Unit tests never write evidence into the repository's `test-results/` directory unless `FUTUREOX_TEST_RESULTS_DIR` is explicitly configured.
