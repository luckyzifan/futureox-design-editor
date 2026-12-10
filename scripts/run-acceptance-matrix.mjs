// Unified platform- and backend-isolated acceptance matrix runner.
//
// Enforces two strict boundaries:
//   1. Platform isolation: Windows-only checks run only on win32, macOS-only
//      checks run only on darwin, and Linux-only checks run only on linux.
//      Foreign platform checks are never silently skipped as passing — they
//      are recorded explicitly as `not_run` with a machine-readable reason.
//   2. Backend & domain clarity: Every lane declares its backend scope
//      (`none` | `cpu` | `webgpu` | `native` | `all`) and format/hierarchy
//      coverage, and executes inside an isolated scratch temp directory that
//      is always removed in `finally`.
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runBoundedCommand } from './lib/bounded-command.mjs'
import { resolveCommand } from './lib/resolve-tool.mjs'
import { createTestScratch } from './lib/test-scratch.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bunCmd = resolveCommand(process.env.BUN_EXECUTABLE || 'bun')

export const SUPPORTED_PLATFORMS = Object.freeze(['win32', 'darwin', 'linux'])
export const SUPPORTED_BACKENDS = Object.freeze(['cpu', 'webgpu', 'native'])

/**
 * Single source of truth for acceptance matrix lanes across Win / Mac / Linux
 * and common cross-platform backend, format, and hierarchy checks.
 */
export const ACCEPTANCE_LANES = Object.freeze([
  {
    id: 'common-repo-contracts',
    scope: 'common',
    platforms: ['win32', 'darwin', 'linux'],
    backend: 'none',
    domains: ['contracts', 'hygiene'],
    timeoutMs: 30_000,
    prerequisites: ['scripts/check-repo-contracts.mjs'],
    commands: [
      { cwd: '.', cmd: process.execPath, args: ['scripts/check-repo-contracts.mjs'] },
      {
        cwd: '.',
        cmd: process.execPath,
        args: [
          '--test',
          'scripts/repo-contracts.test.mjs',
          'scripts/test-entrypoints.test.mjs',
          'scripts/run-regression-suite.test.mjs',
          'scripts/run-desktop-review.test.mjs',
          'scripts/run-acceptance-matrix.test.mjs',
        ],
      },
    ],
  },
  {
    id: 'common-render-policy-contracts',
    scope: 'common',
    platforms: ['win32', 'darwin', 'linux'],
    backend: 'all',
    domains: ['render-policy', 'webgpu', 'cpu', 'native'],
    timeoutMs: 30_000,
    prerequisites: ['frontend/design-client/src/kernel/render-flag-policy.test.mjs'],
    commands: [
      {
        cwd: 'frontend/design-client',
        cmd: process.execPath,
        args: [
          '--import',
          './scripts/node-ts-local-resolver.mjs',
          '--test',
          'src/kernel/render-flag-policy.test.mjs',
          'src/kernel/render-diagnostics.test.mjs',
          'src/kernel/render-policy.test.ts',
          'scripts/node-ts-local-resolver.test.mjs',
        ],
      },
    ],
  },
  {
    id: 'common-mcp-adapter',
    scope: 'common',
    platforms: ['win32', 'darwin', 'linux'],
    backend: 'none',
    domains: ['mcp', 'automation'],
    timeoutMs: 45_000,
    prerequisites: ['frontend/design-mcp/package.json'],
    commands: [
      { cwd: 'frontend/design-mcp', cmd: process.execPath, args: ['--test', 'test/server.test.mjs', 'test/figma-http.test.mjs'] },
    ],
  },
  {
    id: 'common-formats-and-hierarchy-cpu',
    scope: 'common',
    platforms: ['win32', 'darwin', 'linux'],
    backend: 'cpu',
    domains: ['formats:fd', 'formats:fig', 'formats:sketch', 'formats:svg', 'formats:raster', 'hierarchy'],
    timeoutMs: 120_000,
    prerequisites: [
      'frontend/design-client/public/kernel/design_kernel_bg.wasm',
      'frontend/design-client/src/generated/design-kernel/design_kernel.js',
      'frontend/design-client/node_modules/vitest/vitest.mjs',
    ],
    commands: [
      {
        cwd: 'frontend/design-client',
        cmd: bunCmd,
        args: [
          'run',
          'test',
          '--maxWorkers=2',
          'src/import-fig-layout.test.ts',
          'src/sketch-container-layout-conversion.test.ts',
          'src/sketch-container-clipping.test.ts',
          'src/sketch-hierarchy-menu.test.ts',
          'src/import-svg.test.ts',
        ],
      },
    ],
  },
  {
    id: 'common-webgpu-contracts',
    scope: 'common',
    platforms: ['win32', 'darwin', 'linux'],
    backend: 'webgpu',
    domains: ['webgpu', 'gpu-budget', 'resilience'],
    timeoutMs: 90_000,
    prerequisites: ['frontend/design-client/node_modules/vitest/vitest.mjs'],
    commands: [
      {
        cwd: 'frontend/design-client',
        cmd: bunCmd,
        args: [
          'run',
          'test',
          '--maxWorkers=2',
          'src/kernel/gpu/byte-driver-lifetime.test.ts',
          'src/kernel/gpu/presenter-payload-retirement.test.ts',
          'src/kernel/tile-cache.test.ts',
        ],
      },
    ],
  },
  {
    id: 'common-native-gpu-contracts',
    scope: 'common',
    platforms: ['win32', 'darwin', 'linux'],
    backend: 'native',
    domains: ['native-gpu', 'rust-kernel'],
    timeoutMs: 180_000,
    prerequisites: ['design-studio/Cargo.toml'],
    commands: [
      {
        cwd: '.',
        cmd: 'cargo',
        args: [
          'test',
          '--locked',
          '--profile',
          'desktop-dev',
          '--manifest-path',
          'design-studio/Cargo.toml',
          '-p',
          'futureox-design-gpu',
          '--lib',
          'issue_2028',
        ],
      },
    ],
  },
  {
    id: 'platform-windows-host-and-packaging',
    scope: 'platform',
    platforms: ['win32'],
    backend: 'native',
    domains: ['win32', 'desktop-host', 'packaging', 'sqlite-paths'],
    timeoutMs: 180_000,
    prerequisites: ['frontend/design-desktop/package.json'],
    commands: [
      { cwd: 'frontend/design-desktop', cmd: process.execPath, args: ['scripts/windows-ci-test.mjs'] },
      {
        cwd: 'frontend/design-desktop',
        cmd: process.execPath,
        args: [
          '--test',
          'test/release-windows-zip.test.mjs',
          'test/ffmpeg-bundle.test.mjs',
          'test/windows-sign.test.mjs',
          'test/windows-installer.test.mjs',
          'test/windows-update-feed.test.mjs',
          'test/release-windows-current.test.mjs',
        ],
      },
    ],
  },
  {
    id: 'platform-macos-host-and-metal',
    scope: 'platform',
    platforms: ['darwin'],
    backend: 'native',
    domains: ['darwin', 'desktop-host', 'metal', 'sketch-native'],
    timeoutMs: 180_000,
    prerequisites: ['frontend/design-desktop/package.json'],
    commands: [
      {
        cwd: 'frontend/design-desktop',
        cmd: process.execPath,
        args: [
          '--test',
          'test/gpu-working-budget.test.mjs',
          'test/preload.test.mjs',
          'test/workspace-sqlite-worker.test.mjs',
          'test/automation-bridge.test.mjs',
          'test/resilience-and-cleanup-2320-2321.test.mjs',
          'test/windows-gpu-process-shell-2023-2037.test.mjs',
        ],
      },
    ],
  },
  {
    id: 'platform-linux-host-and-mime',
    scope: 'platform',
    platforms: ['linux'],
    backend: 'native',
    domains: ['linux', 'desktop-host', 'mime'],
    timeoutMs: 180_000,
    prerequisites: ['frontend/design-desktop/package.json'],
    commands: [
      {
        cwd: 'frontend/design-desktop',
        cmd: process.execPath,
        args: [
          '--test',
          'test/gpu-working-budget.test.mjs',
          'test/preload.test.mjs',
          'test/workspace-sqlite-worker.test.mjs',
          'test/automation-bridge.test.mjs',
          'test/resilience-and-cleanup-2320-2321.test.mjs',
          'test/linux-mime-and-pending-menu.test.mjs',
        ],
      },
    ],
  },
])

export function parseMatrixArgs(argv = process.argv.slice(2), hostPlatform = process.platform) {
  const options = {
    platform: hostPlatform,
    backend: 'all',
    scope: 'all',
    planOnly: false,
    json: false,
    output: null,
    help: false,
  }
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--plan' || arg === '--dry-run') options.planOnly = true
    else if (arg === '--json') options.json = true
    else if (arg.startsWith('--platform=')) {
      const value = arg.slice('--platform='.length)
      options.platform = value === 'auto' ? hostPlatform : value
    } else if (arg.startsWith('--backend=')) {
      options.backend = arg.slice('--backend='.length)
    } else if (arg.startsWith('--scope=')) {
      options.scope = arg.slice('--scope='.length)
    } else if (arg.startsWith('--output=')) {
      options.output = arg.slice('--output='.length)
    } else {
      throw new Error(`Unknown acceptance matrix argument: ${arg}`)
    }
  }
  if (!SUPPORTED_PLATFORMS.includes(options.platform)) {
    throw new Error(`Unsupported platform "${options.platform}"; expected one of ${SUPPORTED_PLATFORMS.join(', ')}`)
  }
  if (options.backend !== 'all' && !SUPPORTED_BACKENDS.includes(options.backend)) {
    throw new Error(`Unsupported backend "${options.backend}"; expected all or one of ${SUPPORTED_BACKENDS.join(', ')}`)
  }
  if (!['all', 'common', 'platform'].includes(options.scope)) {
    throw new Error(`Unsupported scope "${options.scope}"; expected all, common, or platform`)
  }
  return options
}

export function selectAcceptancePlan(options, { hostPlatform = process.platform, root = repoRoot } = {}) {
  const targetPlatform = options.platform
  const selected = []
  const skipped = []

  for (const lane of ACCEPTANCE_LANES) {
    if (!lane.platforms.includes(targetPlatform)) {
      skipped.push({
        id: lane.id,
        status: 'not_run',
        reason: `platform_isolated:${lane.platforms.join(',')}_not_${targetPlatform}`,
      })
      continue
    }
    if (options.scope !== 'all' && lane.scope !== options.scope) {
      skipped.push({
        id: lane.id,
        status: 'not_run',
        reason: `scope_filtered:${lane.scope}_not_${options.scope}`,
      })
      continue
    }
    if (
      options.backend !== 'all' &&
      lane.backend !== 'none' &&
      lane.backend !== 'all' &&
      lane.backend !== options.backend
    ) {
      skipped.push({
        id: lane.id,
        status: 'not_run',
        reason: `backend_filtered:${lane.backend}_not_${options.backend}`,
      })
      continue
    }
    const missing = lane.prerequisites.filter(rel => !existsSync(path.join(root, rel)))
    selected.push({
      id: lane.id,
      scope: lane.scope,
      platforms: lane.platforms,
      backend: lane.backend,
      domains: lane.domains,
      timeoutMs: lane.timeoutMs,
      missingPrerequisites: missing,
      commands: lane.commands,
    })
  }

  return {
    schemaVersion: 1,
    hostPlatform,
    targetPlatform,
    backend: options.backend,
    scope: options.scope,
    foreignPlatformRequested: targetPlatform !== hostPlatform,
    selected,
    skipped,
  }
}

export async function runAcceptanceMatrix(options, { root = repoRoot, hostPlatform = process.platform } = {}) {
  const plan = selectAcceptancePlan(options, { hostPlatform, root })
  if (options.planOnly) {
    return { ...plan, executed: false, ok: true, results: [] }
  }
  if (plan.foreignPlatformRequested) {
    throw new Error(
      `Refusing to execute "${plan.targetPlatform}" acceptance lanes on host "${hostPlatform}" (use --plan to inspect cross-platform plans)`,
    )
  }

  const scratch = await createTestScratch('futureox-matrix-')
  const results = []
  let ok = true
  try {
    const env = scratch.environment(process.env)
    for (const lane of plan.selected) {
      if (lane.missingPrerequisites.length > 0) {
        results.push({
          id: lane.id,
          status: 'not_run',
          reason: 'missing_prerequisites',
          missingPrerequisites: lane.missingPrerequisites,
        })
        continue
      }
      const started = performance.now()
      let laneFailed = false
      const steps = []
      for (const step of lane.commands) {
        const res = await runBoundedCommand(step.cmd, step.args, {
          cwd: path.resolve(root, step.cwd),
          env,
          timeoutMs: lane.timeoutMs,
        })
        steps.push({
          cwd: step.cwd,
          cmd: path.basename(step.cmd),
          args: step.args,
          exitCode: res.exitCode,
          timedOut: res.timedOut,
          durationMs: res.durationMs,
        })
        if (!res.ok) {
          laneFailed = true
          ok = false
          break
        }
      }
      results.push({
        id: lane.id,
        status: laneFailed ? 'failed' : 'passed',
        backend: lane.backend,
        scope: lane.scope,
        durationMs: Math.round(performance.now() - started),
        steps,
      })
    }
  } finally {
    await scratch.remove()
  }

  return {
    ...plan,
    executed: true,
    ok,
    results,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseMatrixArgs(process.argv.slice(2))
    if (options.help) {
      console.log(
        'Usage: node scripts/run-acceptance-matrix.mjs [--platform=auto|win32|darwin|linux] [--backend=all|cpu|webgpu|native] [--scope=all|common|platform] [--plan|--dry-run] [--json] [--output=FILE]',
      )
      process.exit(0)
    }
    const report = await runAcceptanceMatrix(options)
    const serialized = `${JSON.stringify(report, null, 2)}\n`
    if (options.output) {
      await writeFile(path.resolve(options.output), serialized, 'utf8')
    }
    if (options.json || options.planOnly) {
      process.stdout.write(serialized)
    } else {
      for (const row of report.results) {
        console.log(`[${row.status.toUpperCase()}] ${row.id} (${row.durationMs ?? 0}ms)`)
      }
      for (const skip of report.skipped) {
        console.log(`[NOT_RUN] ${skip.id} (${skip.reason})`)
      }
    }
    process.exitCode = report.ok ? 0 : 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  }
}
