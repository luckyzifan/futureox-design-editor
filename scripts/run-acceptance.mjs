#!/usr/bin/env node
// Standardized 7-stage acceptance pipeline for Futureox Design (#2323).
// Provides one repeatable, platform-aware, concurrency-capable entrypoint:
//   1. contracts       — Repo contracts, contract unit tests, render contracts, typecheck
//   2. platform-matrix — OS-partitioned & backend-partitioned test matrix (supports --concurrency=N)
//   3. concurrency     — Multi-worker / multi-client / race-condition test suites
//   4. human-ops       — Mounted <Canvas> human interaction workflows (incl. zoom > 16, multi-select, multi-page)
//   5. boundaries      — Numeric extremes, deep cycles, corrupt binaries, SSRF & IPC security guards
//   6. perf-gate       — Content-free performance ceilings, baseline diffing (--perf-baseline), & complexity gates
//   7. cleanup-audit   — Verifies zero leaked scratch directories, zero surviving child trees, & clean git worktree
//
// Honest verification scope: stages 1-7 verify contracts, unit/WASM/mounted-JSDOM
// interactions, host concurrency/security, and host microbenchmarks. Real packaged
// Electron GPU visual acceptance (Metal/DX12/Vulkan) runs separately via
// `scripts/run-desktop-review.mjs` and `frontend/design-desktop/scripts/release-desktop-session.mjs`.

import { isMainScript } from './lib/invoked.mjs'
import { execFile, spawn } from 'node:child_process'
import { lstat, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createTestScratch, detachedTestProcess, stopTestTree } from './lib/test-scratch.mjs'
import { limitTestWorkers, runSuiteLanes } from './lib/test-lanes.mjs'
import { buildPlatformMatrix, kernelBindingProblems, parseConcurrency, SUPPORTED_BACKENDS, SUPPORTED_PLATFORMS } from './run-platform-matrix.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const ACCEPTANCE_STAGES = Object.freeze([
  'contracts',
  'platform-matrix',
  'concurrency',
  'human-ops',
  'boundaries',
  'perf-gate',
  'cleanup-audit',
])

export function buildAcceptancePlan({
  platform = process.platform,
  stages = [...ACCEPTANCE_STAGES],
  concurrency = 2,
  backends = [...SUPPORTED_BACKENDS],
  perfBaseline = undefined,
  includeCargo = false,
} = {}) {
  if (!SUPPORTED_PLATFORMS.includes(platform)) {
    throw new Error(`Unsupported platform: ${platform}`)
  }
  if (!stages.length || !backends.length) throw new Error('Select at least one stage and backend')
  const stageList = stages
  for (const s of stageList) {
    if (!ACCEPTANCE_STAGES.includes(s)) {
      throw new Error(`Unknown acceptance stage: ${s}. Expected subset of: ${ACCEPTANCE_STAGES.join(', ')}`)
    }
  }
  for (const b of backends) {
    if (!SUPPORTED_BACKENDS.includes(b)) {
      throw new Error(`Unsupported backend: ${b}`)
    }
  }

  const bunCmd = process.platform === 'win32' ? 'bun.exe' : 'bun'
  const nodeCmd = process.execPath
  const selected = new Set(stageList)

  /** @type {Array<{ id: string, parallelizable: boolean, steps: Array<{ id: string, command: string, args: string[], cwd: string, timeoutMs: number }> }>} */
  const planStages = []

  if (selected.has('contracts')) {
    planStages.push({
      id: 'contracts',
      parallelizable: true,
      steps: [
        { id: 'repo-contracts', command: nodeCmd, args: ['scripts/check-repo-contracts.mjs'], cwd: REPO_ROOT, timeoutMs: 60_000 },
        { id: 'ratchets', command: nodeCmd, args: ['scripts/check-ratchets.mjs'], cwd: REPO_ROOT, timeoutMs: 60_000 },
        {
          id: 'repo-and-runner-tests',
          command: nodeCmd,
          args: [
            '--test',
            'scripts/repo-contracts.test.mjs',
            'scripts/check-ratchets.test.mjs',
            'scripts/invoked.test.mjs',
            'scripts/test-entrypoints.test.mjs',
            'scripts/run-platform-matrix.test.mjs',
            'scripts/capture-perf-report.test.mjs',
            'scripts/capture-perf-metrics.test.mjs',
            'scripts/run-acceptance.test.mjs',
          ],
          cwd: REPO_ROOT,
          timeoutMs: 90_000,
        },
        { id: 'render-contracts', command: bunCmd, args: ['run', '--cwd', 'frontend/design-client', 'test:render-contracts'], cwd: REPO_ROOT, timeoutMs: 120_000 },
        { id: 'client-typecheck', command: bunCmd, args: ['run', '--cwd', 'frontend/design-client', 'typecheck'], cwd: REPO_ROOT, timeoutMs: 120_000 },
      ],
    })
  }

  if (selected.has('platform-matrix')) {
    const { suites, coverage, requiredCoverage } = buildPlatformMatrix({ platform, backends, includeCargo })
    const contracts = planStages.find(stage => stage.id === 'contracts')?.steps ?? []
    planStages.push({
      id: 'platform-matrix',
      parallelizable: true,
      timeoutMs: 600_000,
      coverage,
      requiredCoverage,
      steps: suites.map(suite => {
        const contract = contracts.find(step => sameCommand(step, suite))
        return contract ? { ...suite, reuseFrom: contract.id } : suite
      }),
    })
  }

  if (selected.has('concurrency')) {
    planStages.push({
      id: 'concurrency',
      parallelizable: true,
      steps: [
        {
          id: 'desktop-concurrency-races',
          command: nodeCmd,
          args: ['--test', 'test/concurrency-races.test.mjs'],
          cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
          timeoutMs: 120_000,
        },
        {
          id: 'mcp-http-concurrency',
          command: nodeCmd,
          args: ['--test', 'test/figma-http-concurrency.test.mjs'],
          cwd: path.join(REPO_ROOT, 'frontend/design-mcp'),
          timeoutMs: 120_000,
        },
        {
          id: 'client-concurrency-editor-save',
          command: bunCmd,
          args: ['run', '--cwd', 'frontend/design-client', 'vitest', 'run', 'src/concurrency-editor-and-save.test.ts'],
          cwd: REPO_ROOT,
          timeoutMs: 120_000,
        },
      ],
    })
  }

  if (selected.has('human-ops')) {
    planStages.push({
      id: 'human-ops',
      parallelizable: false,
      steps: [
        {
          id: 'canvas-human-operations',
          command: bunCmd,
          args: [
            'run', '--cwd', 'frontend/design-client', 'vitest', 'run',
            'src/canvas-human-operations.test.tsx',
            'src/canvas-selection-workflows.test.tsx',
          ],
          cwd: REPO_ROOT,
          timeoutMs: 180_000,
        },
      ],
    })
  }

  if (selected.has('boundaries')) {
    planStages.push({
      id: 'boundaries',
      parallelizable: true,
      steps: [
        {
          id: 'client-boundary-guards',
          command: bunCmd,
          args: ['run', '--cwd', 'frontend/design-client', 'vitest', 'run', 'src/boundary-guards-comprehensive.test.ts'],
          cwd: REPO_ROOT,
          timeoutMs: 120_000,
        },
        {
          id: 'desktop-security-boundaries',
          command: nodeCmd,
          args: ['--test', 'test/boundary-security-hosts.test.mjs', 'test/async-error-hardening.test.mjs'],
          cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
          timeoutMs: 120_000,
        },
      ],
    })
  }

  if (selected.has('perf-gate')) {
    planStages.push({
      id: 'perf-gate',
      parallelizable: false,
      steps: [
        {
          id: 'host-and-build-perf-gate',
          command: nodeCmd,
          args: [
            'scripts/capture-perf-report.mjs',
            '--check',
            // The contracts stage already ran typecheck and repo contracts.
            // Re-running them here made the gate fail on unrelated concurrent
            // build load; keep the stable microbenchmarks in this stage.
            '--skip-build',
            ...(perfBaseline ? [`--baseline=${perfBaseline}`] : []),
          ],
          cwd: REPO_ROOT,
          timeoutMs: 180_000,
        },
        {
          id: 'cross-dimensional-perf-metrics',
          command: nodeCmd,
          args: ['scripts/capture-perf-metrics.mjs', '--skip-startup'],
          cwd: REPO_ROOT,
          timeoutMs: 60_000,
        },
        {
          id: 'client-algorithmic-complexity-gate',
          command: bunCmd,
          args: ['run', '--cwd', 'frontend/design-client', 'vitest', 'run', 'src/spatial-index-perf.test.ts'],
          cwd: REPO_ROOT,
          timeoutMs: 120_000,
        },
      ],
    })
  }

  if (selected.has('cleanup-audit')) {
    planStages.push({
      id: 'cleanup-audit',
      parallelizable: false,
      steps: [],
    })
  }

  for (const stage of planStages) {
    for (const step of stage.steps) step.args = limitTestWorkers(step.command, step.args, concurrency)
  }
  return {
    platform,
    concurrency,
    backends,
    verificationScope: 'standardized-7-stage-local-and-ci-acceptance (real packaged Electron GPU visual acceptance runs separately via run-desktop-review.mjs / release-desktop-session.mjs)',
    stages: planStages,
  }
}

async function gitPorcelain() {
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, timeout: 15_000 })
    return stdout.trim()
  } catch {
    return null
  }
}

async function runStep(step, activeChildren, activeScratches) {
  const scratch = await createTestScratch('futureox-acc-')
  activeScratches.add(scratch)
  const started = performance.now()
  let child
  let timedOut = false
  try {
    child = spawn(step.command, step.args, {
      cwd: step.cwd,
      env: scratch.environment({ ...process.env, CI: process.env.CI || '1' }),
      stdio: 'inherit',
      detached: detachedTestProcess,
      windowsHide: true,
    })
    activeChildren.add(child)
    const exitCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        timedOut = true
        void stopTestTree(child).catch(() => {})
      }, step.timeoutMs)
      child.on('error', err => { clearTimeout(timer); reject(err) })
      child.on('close', code => {
        clearTimeout(timer)
        resolve(code ?? 1)
      })
    })
    return {
      id: step.id,
      ok: exitCode === 0 && !timedOut,
      exitCode,
      timedOut,
      durationMs: Math.round(performance.now() - started),
      scratchRoot: scratch.root,
    }
  } finally {
    if (child) {
      if (child.exitCode === null && child.signalCode === null) await stopTestTree(child).catch(() => {})
      activeChildren.delete(child)
    }
    await scratch.remove().catch(() => {})
    activeScratches.delete(scratch)
  }
}

function sameCommand(a, b) {
  return a.command === b.command && a.cwd === b.cwd && a.timeoutMs === b.timeoutMs &&
    a.args.length === b.args.length && a.args.every((arg, index) => arg === b.args[index])
}

// Reuse is scoped to this invocation. No CLI flag or saved result can skip a
// check, and a failed check remains runnable under --continue-on-error.
export async function runAcceptanceStages(plan, execute, {
  continueOnError = false, bindingProblems = kernelBindingProblems, log = console.log,
} = {}) {
  const stageReports = []
  const passedContracts = new Map()
  let aborted = false
  for (const stage of plan.stages) {
    if (stage.id === 'cleanup-audit') continue
    if (!stage.steps.length) throw new Error(`No steps for ${stage.id}`)
    if (aborted) {
      stageReports.push({ id: stage.id, status: 'NOT_RUN', ok: false, durationMs: 0, steps: [] })
      continue
    }
    const start = performance.now()
    const lanes = stage.parallelizable ? plan.concurrency : 1
    log(`\n========== [Acceptance Stage: ${stage.id}] (parallel=${lanes}) ==========`)
    if (stage.id === 'platform-matrix' && stage.steps.some(step => step.args.includes('vitest'))) {
      const missing = bindingProblems()
      if (missing.length) {
        log(`Missing kernel bindings: ${missing.join(', ')}. Run: bun run --cwd frontend/design-client build:kernel`)
        stageReports.push({ id: stage.id, status: 'FAILED', ok: false, durationMs: 0, steps: [], reason: 'missing_kernel_bindings' })
        aborted = !continueOnError
        continue
      }
    }
    const steps = await runSuiteLanes(stage.steps, lanes, async step => {
      const prior = stage.id === 'platform-matrix' && passedContracts.get(step.reuseFrom)
      if (prior && sameCommand(prior, step)) {
        return { id: step.id, ok: true, exitCode: 0, timedOut: false, durationMs: 0, reusedFrom: `contracts/${prior.id}` }
      }
      const remaining = stage.timeoutMs ? Math.floor(stage.timeoutMs - (performance.now() - start)) : step.timeoutMs
      if (remaining <= 0) return { id: step.id, ok: false, exitCode: 124, timedOut: true, durationMs: 0 }
      const result = await execute({ ...step, timeoutMs: Math.min(remaining, step.timeoutMs) })
      if (stage.id === 'contracts' && result.ok && result.exitCode === 0 && !result.timedOut) {
        passedContracts.set(step.id, step)
      }
      return result
    })
    const ok = steps.every(step => step.ok)
    stageReports.push({
      id: stage.id, status: ok ? 'PASSED' : 'FAILED', ok,
      durationMs: Math.round(performance.now() - start), steps,
      ...(stage.coverage ? { coverage: stage.coverage, requiredCoverage: stage.requiredCoverage } : {}),
    })
    if (!ok && !continueOnError) aborted = true
  }
  return stageReports
}

async function main() {
  const args = process.argv.slice(2)
  const flag = name => {
    const prefix = `--${name}=`
    const hit = args.find(a => a.startsWith(prefix))
    return hit ? hit.slice(prefix.length) : undefined
  }
  const dryRun = args.includes('--dry-run')
  const includeCargo = args.includes('--cargo')
  const continueOnError = args.includes('--continue-on-error')
  const platform = flag('platform') || process.platform
  const stagesRaw = flag('stages')
  const stages = stagesRaw === undefined || stagesRaw === 'all' ? [...ACCEPTANCE_STAGES] : stagesRaw.split(',')
  const backendsRaw = flag('backends')
  const backends = backendsRaw === undefined ? [...SUPPORTED_BACKENDS] : backendsRaw.split(',')
  const concurrency = parseConcurrency(flag('concurrency'), 2)
  const perfBaseline = flag('perf-baseline')
  const jsonOut = flag('json-out')

  if (!dryRun && platform !== process.platform) {
    throw new Error(`Refusing to execute ${platform} acceptance on ${process.platform} host (use --dry-run to inspect plan)`)
  }

  const plan = buildAcceptancePlan({ platform, stages, concurrency, backends, perfBaseline, includeCargo })
  if (dryRun) {
    console.log(JSON.stringify(plan, null, 2))
    return
  }

  const gitBefore = await gitPorcelain()
  const activeChildren = new Set()
  const activeScratches = new Set()
  const createdScratchRoots = []
  const onSignal = async () => {
    await Promise.allSettled([...activeChildren].map(c => stopTestTree(c)))
    await Promise.allSettled([...activeScratches].map(s => s.remove()))
    process.exit(130)
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  const startedAt = performance.now()
  let stageReports
  try {
    stageReports = await runAcceptanceStages(plan, async step => {
      const { scratchRoot, ...result } = await runStep(step, activeChildren, activeScratches)
      createdScratchRoots.push(scratchRoot)
      return result
    }, { continueOnError })
  } finally {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    await Promise.allSettled([...activeChildren].map(c => stopTestTree(c)))
    await Promise.allSettled([...activeScratches].map(s => s.remove()))
  }

  // Stage 7: Post-run cleanup & repo dirt audit
  let leakedScratches = 0
  for (const root of createdScratchRoots) {
    if (await lstat(root).then(() => true, () => false)) leakedScratches++
  }
  const gitAfter = await gitPorcelain()
  const repoDirtied = gitBefore !== null && gitAfter !== null && gitBefore !== gitAfter
  const cleanupOk = leakedScratches === 0 && activeChildren.size === 0 && !repoDirtied
  if (plan.stages.some(s => s.id === 'cleanup-audit')) {
    stageReports.push({
      id: 'cleanup-audit',
      status: cleanupOk ? 'PASSED' : 'FAILED',
      ok: cleanupOk,
      durationMs: 0,
      details: { leakedScratches, survivingChildren: activeChildren.size, repoDirtied },
    })
  }

  const report = {
    platform: plan.platform,
    arch: process.arch,
    concurrency: plan.concurrency,
    backends: plan.backends,
    verificationScope: plan.verificationScope,
    totalDurationMs: Math.round(performance.now() - startedAt),
    passed: cleanupOk && stageReports.every(s => s.ok),
    cleanupVerified: cleanupOk,
    stages: stageReports,
  }
  if (jsonOut) {
    const resolved = path.resolve(jsonOut)
    await mkdir(path.dirname(resolved), { recursive: true })
    await writeFile(resolved, JSON.stringify(report, null, 2) + '\n')
  }
  console.log('\n========== Standardized Acceptance Summary ==========')
  console.log(JSON.stringify(report, null, 2))
  if (!report.passed) process.exitCode = 1
}

const isEntry = isMainScript(import.meta.url)
if (isEntry) {
  await main()
}
