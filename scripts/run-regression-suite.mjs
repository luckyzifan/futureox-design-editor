// Unified repository regression pipeline orchestrating static contracts, Rust kernel/backend
// suites, client Vitest domain suites, desktop/MCP host contracts, and real Electron BrowserWindow
// hardware WebGPU end-to-end verification with explicit PASS / FAIL / NOT_RUN boundaries.
import { isMainScript } from './lib/invoked.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runBoundedCommand } from './lib/bounded-command.mjs'
import { limitTestWorkers, runTestLanes } from './lib/test-lanes.mjs'
import { parseConcurrency } from './run-platform-matrix.mjs'
import { resolveCommand } from './lib/resolve-tool.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// bun is a .cmd shim on some Windows installations; spawn without a shell needs
// the real executable beside it.
const bunCmd = resolveCommand(process.env.BUN_EXECUTABLE || 'bun')

export const REGRESSION_STAGES = [
  {
    id: 'static-and-runner-contracts',
    boundary: 'static_and_runner_contracts',
    tiers: ['fast', 'standard', 'full'],
    // The stage scans every source file for the debt ratchets, so it needs
    // more than a hang guard: 40 s keeps a loaded machine under the deadline.
    timeoutMs: 40_000,
    prerequisites: ['frontend/design-client/node_modules/react/package.json'],
    // Independent read-only checks run together against the single stage deadline.
    parallel: true,
    commands: [
      { cwd: '.', cmd: process.execPath, args: ['scripts/check-repo-contracts.mjs'] },
      { cwd: '.', cmd: process.execPath, args: ['scripts/check-ratchets.mjs'] },
      { cwd: 'frontend/design-client', cmd: bunCmd, args: ['run', 'test:render-contracts'] },
      {
        cwd: '.',
        cmd: process.execPath,
        args: ['--test', 'frontend/design-client/scripts/drag-benchmark-gates.test.mjs'],
      },
      {
        cwd: '.',
        cmd: process.execPath,
        args: [
          '--test',
          'scripts/repo-contracts.test.mjs',
          'tools/canvas-frame-meter/compare.test.mjs',
          'scripts/check-ratchets.test.mjs',
          'scripts/invoked.test.mjs',
          'scripts/test-entrypoints.test.mjs',
          'scripts/opensource-prep.test.mjs',
          'scripts/run-regression-suite.test.mjs',
          'scripts/run-desktop-review.test.mjs',
          'testing/fixture-policy.test.mjs',
          'frontend/design-desktop/test/test-runner.test.mjs',
        ],
      },
    ],
  },
  {
    id: 'rust-kernel-and-interop',
    boundary: 'rust_kernel_agent_and_interop',
    tiers: [],
    timeoutMs: 300_000,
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
          '--test',
          'historical_bug_properties_and_invariants',
        ],
      },
    ],
  },
  {
    id: 'client-domain-vitest',
    boundary: 'jsdom_and_wasm_domain_vitest',
    tiers: ['standard', 'full'],
    timeoutMs: 120_000,
    // Typecheck and the contract/Vitest commands are independent and only
    // write isolated temp outputs; running them concurrently bounds wall time.
    parallel: true,
    prerequisites: [
      'frontend/design-client/public/kernel/design_kernel_bg.wasm',
      'frontend/design-client/src/generated/design-kernel/design_kernel.js',
      'frontend/design-client/node_modules/vitest/vitest.mjs',
    ],
    commands: [
      { cwd: 'frontend/design-client', cmd: bunCmd, args: ['run', 'typecheck'] },
      { cwd: 'frontend/design-client', cmd: bunCmd, args: ['run', 'test:renderer-contracts'] },
      { cwd: 'frontend/design-client', cmd: bunCmd, args: ['run', 'test:node-entries'] },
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
          'src/LocalHome.test.tsx',
          'src/design-ai/nomi-phase2.test.tsx',
          'src/kernel/zoom-underlay.test.ts',
          'src/kernel/navigation-backing.test.ts',
          'src/kernel/picking-root-settle.test.ts',
          'src/kernel/tiled-frame.test.ts',
          'src/kernel/interaction-layers.test.ts',
          'src/kernel/interaction-renderer.test.ts',
          'src/kernel/release-overlay-ownership.integration.test.tsx',
          'src/shape-creation.test.ts',
          'src/document-opening.test.tsx',
          'src/workspace-tab-cache.test.ts',
          'src/fig-document.test.ts',
          'src/figma-root-references.test.ts',
          'src/historical-bug-properties.test.ts',
        ],
      },
    ],
  },
  {
    id: 'desktop-host-and-mcp',
    boundary: 'electron_host_preload_and_mcp_protocol',
    tiers: ['fast', 'standard', 'full'],
    timeoutMs: 25_000,
    prerequisites: ['frontend/design-desktop/src/main.mjs', 'frontend/design-mcp/package.json'],
    // Host and MCP suites use isolated temp state; overlap them under one deadline.
    parallel: true,
    commands: [
      {
        cwd: '.',
        cmd: process.execPath,
        args: [
          '--test',
          'frontend/design-desktop/test/preload.test.mjs',
          'frontend/design-desktop/test/home-local-assets.test.mjs',
          'frontend/design-desktop/test/gpu-preference.test.mjs',
          'frontend/design-desktop/test/native-render-queue.test.mjs',
          'frontend/design-desktop/test/sketch-menubar-1264.test.mjs',
          'frontend/design-desktop/test/high-zoom-acceptance.test.mjs',
          'frontend/design-desktop/test/security-and-diagnostics-properties.test.mjs',
          'frontend/design-client/scripts/sketch-native-migrate.test.mjs',
        ],
      },
      { cwd: 'frontend/design-mcp', cmd: bunCmd, args: ['run', 'check'] },
      { cwd: 'frontend/design-mcp', cmd: bunCmd, args: ['run', 'test'] },
      { cwd: 'frontend/design-mcp', cmd: bunCmd, args: ['run', 'test:integration'] },
    ],
  },
  {
    id: 'desktop-host-extended',
    boundary: 'electron_main_process_contracts',
    tiers: ['standard', 'full'],
    timeoutMs: 45_000,
    commands: [{ cwd: '.', cmd: process.execPath, args: ['--test', 'frontend/design-desktop/test/main.test.mjs'] }],
  },
  {
    id: 'electron-product-ui-e2e',
    boundary: 'real_electron_browserwindow_webgpu_sqlite_e2e',
    tiers: ['standard', 'full'],
    gpuExclusive: true,
    timeoutMs: 120_000,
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
    gpuExclusive: true,
    timeoutMs: 180_000,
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
  'Usage: node scripts/run-regression-suite.mjs [--tier=fast|standard|full] [--stage=<id>]... [--concurrency=1..8|auto] [--parallel-stages] [--json-out=/abs/path.json] [--list] [--help]',
  '',
  'Orchestrates Futureox Design layered regression stages with explicit evidence boundaries.',
  'Parallel stages default to two command lanes. All commands share the original stage deadline.',
  'Pass --parallel-stages to overlap independent non-GPU stages before running GPU-exclusive Electron E2E stages serially.',
  'Default: fast. All tiers reuse built artifacts. The Rust compile-and-test stage requires an explicit --stage.',
  'Does not install dependencies, build missing desktop/WASM artifacts, or mark unexecuted stages as passed.',
].join('\n')

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

export async function runRegressionSuite(rawArgs = process.argv.slice(2), options = {}) {
  const root = options.root ? path.resolve(options.root) : repoRoot
  const stages = options.stages ?? REGRESSION_STAGES
  const guardedFixtures = options.guardedFixtures ?? GUARDED_FIXTURES
  const runCommand = options.spawnImpl ?? runBoundedCommand
  const stdout = options.stdout ?? process.stdout
  const stderr = options.stderr ?? process.stderr

  let concurrency = 2
  let parallelStages = false
  let tier = 'fast'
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
    } else if (arg === '--parallel-stages') {
      parallelStages = true
    } else if (arg.startsWith('--concurrency=')) {
      try {
        concurrency = parseConcurrency(arg.slice('--concurrency='.length))
      } catch (error) {
        stderr.write(`ERROR: ${error.message}\n`)
        return 2
      }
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
      stdout.write(`${stage.id}\t${stage.boundary}\ttiers=${stage.tiers.join(',') || 'explicit-only'}\n`)
    }
    return 0
  }

  const selectedIds = new Set(
    requestedStages.length > 0
      ? requestedStages
      : stages.filter(stage => stage.tiers.includes(tier)).map(stage => stage.id),
  )

  if (!selectedIds.size) {
    stderr.write('ERROR: no regression stages selected\n')
    return 2
  }
  for (const stage of stages) {
    if (!selectedIds.has(stage.id)) continue
    if (!stage.commands?.length) {
      stderr.write(`ERROR: no commands for stage "${stage.id}"\n`)
      return 2
    }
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
    const gitOptions = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }
    gitCommit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], gitOptions).trim()
    gitDirty = execFileSync('git', ['-C', root, 'status', '--porcelain'], gitOptions).trim().length > 0
  } catch {
    gitCommit = null
  }

  const wasmPath = path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')
  const usesClientWasm = stages.some(stage => selectedIds.has(stage.id)
    && stage.prerequisites?.includes('frontend/design-client/public/kernel/design_kernel_bg.wasm'))
  const wasmSha256 = usesClientWasm ? sha256File(wasmPath) : null

  const stageResultsById = new Map()
  let exitCode = 0
  let aborted = false
  const failed = res => res.timedOut || res.error || res.status !== 0

  async function executeStage(stage, {
    captureAll = false,
    commandConcurrency = concurrency,
    maxWorkersPerLane = Math.min(concurrency, 4),
  } = {}) {
    let bufferedOut = ''
    let bufferedErr = ''
    const emitOut = text => {
      if (captureAll) bufferedOut += text
      else stdout.write(text)
    }
    const emitErr = text => {
      if (captureAll) bufferedErr += text
      else stderr.write(text)
    }
    emitOut(`\n=== [REGRESSION STAGE: ${stage.id}] (${stage.boundary}) ===\n`)
    const t0 = performance.now()
    let stageStatus = 'PASSED'
    let failedCommand = null
    let commandExit = 0
    let reason

    const runStep = async step => {
      const timeoutMs = Math.floor((stage.timeoutMs ?? 60_000) - (performance.now() - t0))
      if (timeoutMs <= 0) return { status: 124, timedOut: true }
      try {
        return await runCommand(step.cmd, limitTestWorkers(step.cmd, step.args, commandConcurrency, maxWorkersPerLane), {
          cwd: path.resolve(root, step.cwd),
          env: process.env,
          ...(stage.parallel || captureAll ? { captureOutput: true } : { stdio: 'inherit' }),
          timeoutMs,
        }) ?? { status: 1, error: true }
      } catch {
        return { status: 1, error: true }
      }
    }
    const recordFailure = (step, res) => {
      stageStatus = 'FAILED'
      commandExit = res.timedOut ? 124 : res.status || 1
      failedCommand = `${step.cmd} ${step.args.join(' ')}`
      reason = res.timedOut ? 'stage_deadline_exceeded' : res.error ? 'runner_error' : 'command_failed'
      emitErr(`FAIL ${stage.id} (${reason}, exit ${commandExit})\n`)
    }

    if (stage.parallel) {
      const results = await runTestLanes(stage.commands, commandConcurrency, runStep)
      // Keep logs and the first failure deterministic even though commands overlapped.
      for (const res of results) {
        if (res.stdout) emitOut(res.stdout)
        if (res.stderr) emitErr(res.stderr)
      }
      const index = results.findIndex(failed)
      if (index >= 0) recordFailure(stage.commands[index], results[index])
    } else {
      for (const step of stage.commands) {
        const res = await runStep(step)
        if (captureAll) {
          if (res.stdout) emitOut(res.stdout)
          if (res.stderr) emitErr(res.stderr)
        }
        if (failed(res)) {
          recordFailure(step, res)
          break
        }
      }
    }

    const durationMs = Number((performance.now() - t0).toFixed(1))
    return {
      result: {
        id: stage.id,
        boundary: stage.boundary,
        status: stageStatus,
        durationMs,
        ...(failedCommand ? { failedCommand, exitCode: commandExit, reason } : {}),
      },
      stdout: bufferedOut,
      stderr: bufferedErr,
      exitCode: commandExit,
    }
  }

  const selectedStages = stages.filter(stage => selectedIds.has(stage.id))
  const nonGpuSelected = selectedStages.filter(stage => !stage.gpuExclusive)
  const gpuSelected = selectedStages.filter(stage => stage.gpuExclusive)

  if (parallelStages && nonGpuSelected.length > 1 && concurrency > 1) {
    const stageLanes = Math.min(concurrency, nonGpuSelected.length)
    // Bound nested command/worker parallelism so overlapping stages do not oversubscribe CPU/RAM.
    const innerCommandConcurrency = Math.max(1, Math.ceil(concurrency / stageLanes))
    const outcomes = await runTestLanes(nonGpuSelected, stageLanes, stage =>
      executeStage(stage, {
        captureAll: true,
        commandConcurrency: innerCommandConcurrency,
        maxWorkersPerLane: Math.min(innerCommandConcurrency, 2),
      }),
    )
    for (const outcome of outcomes) {
      if (outcome.stdout) stdout.write(outcome.stdout)
      if (outcome.stderr) stderr.write(outcome.stderr)
      stageResultsById.set(outcome.result.id, outcome.result)
      if (outcome.result.status === 'FAILED' && !aborted) {
        exitCode = outcome.exitCode
        aborted = true
      }
    }
    for (const stage of gpuSelected) {
      if (aborted) {
        stageResultsById.set(stage.id, {
          id: stage.id,
          boundary: stage.boundary,
          status: 'NOT_RUN',
          reason: 'aborted_after_earlier_stage_failure',
          durationMs: 0,
        })
        continue
      }
      const outcome = await executeStage(stage)
      stageResultsById.set(stage.id, outcome.result)
      if (outcome.result.status === 'FAILED') {
        exitCode = outcome.exitCode
        aborted = true
      }
    }
  } else {
    for (const stage of selectedStages) {
      if (aborted) {
        stageResultsById.set(stage.id, {
          id: stage.id,
          boundary: stage.boundary,
          status: 'NOT_RUN',
          reason: 'aborted_after_earlier_stage_failure',
          durationMs: 0,
        })
        continue
      }
      const outcome = await executeStage(stage)
      stageResultsById.set(stage.id, outcome.result)
      if (outcome.result.status === 'FAILED') {
        exitCode = outcome.exitCode
        aborted = true
      }
    }
  }

  const stageResults = stages.map(stage => {
    if (!selectedIds.has(stage.id)) {
      return {
        id: stage.id,
        boundary: stage.boundary,
        status: 'NOT_RUN',
        reason: requestedStages.length > 0 ? 'excluded_by_stage_filter' : `excluded_by_tier_${tier}`,
        durationMs: 0,
      }
    }
    return stageResultsById.get(stage.id)
  })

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
    concurrency,
    parallelStages,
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

const invokedDirectly = isMainScript(import.meta.url)
if (invokedDirectly) {
  process.exitCode = await runRegressionSuite()
}
