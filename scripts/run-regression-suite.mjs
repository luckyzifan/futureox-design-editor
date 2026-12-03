// Unified repository regression pipeline orchestrating static contracts, Rust kernel/backend
// suites, client Vitest domain suites, desktop/MCP host contracts, and real Electron BrowserWindow
// hardware WebGPU end-to-end verification with explicit PASS / FAIL / NOT_RUN boundaries.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bunCmd = process.env.BUN_EXECUTABLE || 'bun'

export const REGRESSION_STAGES = [
  {
    id: 'static-and-runner-contracts',
    boundary: 'static_typecheck_and_runner_contracts',
    tiers: ['fast', 'standard', 'full'],
    prerequisites: [
      'frontend/design-client/public/kernel/design_kernel_bg.wasm',
      'frontend/design-client/src/generated/design-kernel/design_kernel.js',
    ],
    commands: [
      { cwd: 'frontend/design-client', cmd: bunCmd, args: ['run', 'typecheck'] },
      { cwd: 'frontend/design-client', cmd: bunCmd, args: ['run', 'test:render-contracts'] },
      { cwd: 'frontend/design-client', cmd: bunCmd, args: ['run', 'test:renderer-contracts'] },
      { cwd: 'frontend/design-client', cmd: bunCmd, args: ['run', 'test:node-entries'] },
      {
        cwd: '.',
        cmd: process.execPath,
        args: [
          '--test',
          'scripts/test-entrypoints.test.mjs',
          'scripts/opensource-prep.test.mjs',
          'scripts/run-regression-suite.test.mjs',
          'testing/fixture-policy.test.mjs',
          'frontend/design-desktop/test/test-runner.test.mjs',
        ],
      },
    ],
  },
  {
    id: 'rust-kernel-and-interop',
    boundary: 'rust_kernel_agent_and_interop',
    tiers: ['fast', 'standard', 'full'],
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
          'futureox-design-agent',
        ],
      },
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
          'futureox-design-kernel',
          '--test',
          'sketch_override_admission',
          '--test',
          'fig_interop_contract',
          '--test',
          'figma_partial_gradient',
          '--test',
          'layer_blur_threshold',
        ],
      },
    ],
  },
  {
    id: 'client-domain-vitest',
    boundary: 'jsdom_and_wasm_domain_vitest',
    tiers: ['fast', 'standard', 'full'],
    prerequisites: [
      'frontend/design-client/public/kernel/design_kernel_bg.wasm',
      'frontend/design-client/src/generated/design-kernel/design_kernel.js',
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
          'src/sketch-smart-layout-pause.test.ts',
          'src/sketch-hierarchy-menu.test.ts',
          'src/ImportNotice.test.tsx',
          'src/design-ai/nomi-phase2.test.tsx',
          'src/kernel/zoom-underlay.test.ts',
          'src/kernel/navigation-backing.test.ts',
          'src/kernel/picking-root-settle.test.ts',
          'src/figma-root-references.test.ts',
        ],
      },
    ],
  },
  {
    id: 'desktop-host-and-mcp',
    boundary: 'electron_host_preload_and_mcp_protocol',
    tiers: ['fast', 'standard', 'full'],
    prerequisites: ['frontend/design-desktop/src/main.mjs', 'frontend/design-mcp/package.json'],
    commands: [
      { cwd: 'frontend/design-desktop', cmd: bunCmd, args: ['run', 'build:host'] },
      {
        cwd: '.',
        cmd: process.execPath,
        args: [
          '--test',
          'frontend/design-desktop/test/preload.test.mjs',
          'frontend/design-desktop/test/main.test.mjs',
          'frontend/design-desktop/test/sketch-menubar-1264.test.mjs',
          'frontend/design-desktop/test/high-zoom-acceptance.test.mjs',
          'frontend/design-client/scripts/sketch-native-migrate.test.mjs',
        ],
      },
      { cwd: 'frontend/design-mcp', cmd: 'npm', args: ['run', 'check'] },
      { cwd: 'frontend/design-mcp', cmd: 'npm', args: ['test'] },
      { cwd: 'frontend/design-mcp', cmd: 'npm', args: ['run', 'test:integration'] },
    ],
  },
  {
    id: 'electron-product-ui-e2e',
    boundary: 'real_electron_browserwindow_webgpu_sqlite_e2e',
    tiers: ['standard', 'full'],
    prerequisites: [
      'frontend/design-desktop/dist/build-manifest.json',
      'frontend/design-desktop/dist/renderer/kernel/design_kernel_bg.wasm',
    ],
    commands: [
      {
        cwd: '.',
        cmd: process.execPath,
        args: ['scripts/run-test.mjs', '--', process.execPath, 'frontend/design-desktop/test/check-e2e-product-regression.mjs'],
      },
    ],
  },
  {
    id: 'electron-sketch-and-figma-calibration-e2e',
    boundary: 'real_electron_sketch_interop_and_figma_calibration_e2e',
    tiers: ['full'],
    prerequisites: [
      'frontend/design-desktop/dist/build-manifest.json',
      'frontend/design-desktop/dist/renderer/kernel/design_kernel_bg.wasm',
    ],
    commands: [
      {
        cwd: '.',
        cmd: process.execPath,
        args: ['scripts/run-test.mjs', '--', process.execPath, 'frontend/design-desktop/test/sketch-issues-ui-e2e.mjs'],
      },
      {
        cwd: '.',
        cmd: process.execPath,
        args: ['scripts/run-test.mjs', '--', process.execPath, 'frontend/design-desktop/scripts/check-figma-calibration-electron.mjs'],
      },
    ],
  },
]

const GUARDED_FIXTURES = [
  'testing/fixtures/design/fig-interop-v106.fig',
  'testing/fixtures/regression/canvas-spatial-blur.sketch',
  'testing/fixtures/regression/sketch-explicit-clipped-group.sketch',
  'docs/branding/futureox-desgin.fd',
]

const usage = [
  'Usage: node scripts/run-regression-suite.mjs [--tier=fast|standard|full] [--stage=<id>]... [--json-out=/abs/path.json] [--list] [--help]',
  '',
  'Orchestrates Futureox Design layered regression stages with explicit evidence boundaries.',
  'Does not install dependencies, build missing artifacts, or mark unexecuted stages as passed.',
].join('\n')

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

export async function runRegressionSuite(rawArgs = process.argv.slice(2), options = {}) {
  const root = options.root ? path.resolve(options.root) : repoRoot
  const stages = options.stages ?? REGRESSION_STAGES
  const guardedFixtures = options.guardedFixtures ?? GUARDED_FIXTURES
  const spawnImpl = options.spawnImpl ?? spawnSync
  const stdout = options.stdout ?? process.stdout
  const stderr = options.stderr ?? process.stderr

  let tier = 'standard'
  let tierSpecified = false
  let listOnly = false
  let helpOnly = false
  let jsonOut = null
  const requestedStages = []

  for (const arg of rawArgs) {
    if (arg === '--help') {
      helpOnly = true
    } else if (arg === '--list') {
      listOnly = true
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length)
      if (!['fast', 'standard', 'full'].includes(val)) {
        stderr.write(`ERROR: invalid tier "${val}" (expected fast, standard, or full)\n`)
        return 2
      }
      tier = val
      tierSpecified = true
    } else if (arg.startsWith('--stage=')) {
      const val = arg.slice('--stage='.length)
      if (!stages.some(stage => stage.id === val)) {
        stderr.write(`ERROR: unknown stage "${val}"\n`)
        return 2
      }
      requestedStages.push(val)
    } else if (arg.startsWith('--json-out=')) {
      const val = arg.slice('--json-out='.length)
      if (!val || !path.isAbsolute(val)) {
        stderr.write('ERROR: --json-out requires an absolute file path\n')
        return 2
      }
      jsonOut = val
    } else {
      stderr.write(`ERROR: unknown argument: ${arg}\n${usage}\n`)
      return 2
    }
  }

  if (tierSpecified && requestedStages.length > 0) {
    stderr.write('ERROR: --tier and --stage are mutually exclusive\n')
    return 2
  }

  if (helpOnly) {
    stdout.write(`${usage}\n`)
    return 0
  }

  if (listOnly) {
    for (const stage of stages) {
      stdout.write(`${stage.id}\t${stage.boundary}\ttiers=${stage.tiers.join(',')}\n`)
    }
    return 0
  }

  const selectedIds = new Set(
    requestedStages.length > 0
      ? requestedStages
      : stages.filter(stage => stage.tiers.includes(tier)).map(stage => stage.id),
  )

  for (const stage of stages) {
    if (!selectedIds.has(stage.id)) continue
    for (const relReq of stage.prerequisites ?? []) {
      const absReq = path.join(root, relReq)
      if (!existsSync(absReq)) {
        stderr.write(`ERROR: missing prerequisite: ${relReq} (required by stage "${stage.id}")\n`)
        stderr.write(`NOT RUN: ${stages.map(s => s.id).join(', ')}\n`)
        return 2
      }
    }
  }

  const fixturesBefore = {}
  for (const relFix of guardedFixtures) {
    const absFix = path.join(root, relFix)
    if (!existsSync(absFix)) {
      stderr.write(`ERROR: missing guarded fixture: ${relFix}\n`)
      return 2
    }
    fixturesBefore[relFix] = sha256File(absFix)
  }

  let gitCommit = null
  let gitDirty = null
  try {
    gitCommit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    gitDirty = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().length > 0
  } catch {
    gitCommit = null
  }

  const wasmPath = path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')
  const wasmSha256 = existsSync(wasmPath) ? sha256File(wasmPath) : null

  const stageResults = []
  let exitCode = 0
  let aborted = false

  for (const stage of stages) {
    if (!selectedIds.has(stage.id)) {
      stageResults.push({
        id: stage.id,
        boundary: stage.boundary,
        status: 'NOT_RUN',
        reason: requestedStages.length > 0 ? 'excluded_by_stage_filter' : `excluded_by_tier_${tier}`,
        durationMs: 0,
      })
      continue
    }
    if (aborted) {
      stageResults.push({
        id: stage.id,
        boundary: stage.boundary,
        status: 'NOT_RUN',
        reason: 'aborted_after_earlier_stage_failure',
        durationMs: 0,
      })
      continue
    }

    stdout.write(`\n=== [REGRESSION STAGE: ${stage.id}] (${stage.boundary}) ===\n`)
    const t0 = performance.now()
    let stageStatus = 'PASSED'
    let failedCommand = null
    let commandExit = 0

    for (const step of stage.commands) {
      const stepCwd = path.resolve(root, step.cwd)
      const res = spawnImpl(step.cmd, step.args, {
        cwd: stepCwd,
        env: process.env,
        stdio: 'inherit',
        shell: false,
      })
      if (res.error || res.status !== 0) {
        stageStatus = 'FAILED'
        commandExit = res.status || 1
        failedCommand = `${step.cmd} ${step.args.join(' ')}`
        exitCode = commandExit
        aborted = true
        break
      }
    }

    const durationMs = Number((performance.now() - t0).toFixed(1))
    stageResults.push({
      id: stage.id,
      boundary: stage.boundary,
      status: stageStatus,
      durationMs,
      ...(failedCommand ? { failedCommand, exitCode: commandExit } : {}),
    })
  }

  const driftedFixtures = []
  for (const [relFix, beforeHash] of Object.entries(fixturesBefore)) {
    const absFix = path.join(root, relFix)
    const afterHash = existsSync(absFix) ? sha256File(absFix) : 'MISSING'
    if (afterHash !== beforeHash) {
      driftedFixtures.push({ path: relFix, before: beforeHash, after: afterHash })
    }
  }
  if (driftedFixtures.length > 0) {
    stderr.write(`ERROR: guarded read-only fixture SHA-256 drifted: ${JSON.stringify(driftedFixtures)}\n`)
    if (exitCode === 0) exitCode = 1
  }

  const counts = {
    passed: stageResults.filter(s => s.status === 'PASSED').length,
    failed: stageResults.filter(s => s.status === 'FAILED').length,
    notRun: stageResults.filter(s => s.status === 'NOT_RUN').length,
  }

  const summary = {
    schema: 1,
    completedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    gitCommit,
    gitDirty,
    wasmSha256,
    tier: requestedStages.length > 0 ? 'custom' : tier,
    counts,
    fixturesUnchanged: driftedFixtures.length === 0,
    driftedFixtures,
    stages: stageResults,
    overallStatus: exitCode === 0 ? 'PASSED_SELECTED_STAGES' : 'FAILED',
  }

  if (jsonOut) {
    await mkdir(path.dirname(jsonOut), { recursive: true })
    await writeFile(jsonOut, `${JSON.stringify(summary, null, 2)}\n`)
  }

  stdout.write(
    `\nREGRESSION_SUMMARY status=${summary.overallStatus} passed=${counts.passed} failed=${counts.failed} not_run=${counts.notRun} fixtures_unchanged=${summary.fixturesUnchanged}\n`,
  )
  return exitCode
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  process.exitCode = await runRegressionSuite()
}
