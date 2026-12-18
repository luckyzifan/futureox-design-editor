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
import { parseConcurrency, SUPPORTED_BACKENDS, SUPPORTED_PLATFORMS } from './run-platform-matrix.mjs'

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
  const stageList = stages.length ? stages : [...ACCEPTANCE_STAGES]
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
    planStages.push({
      id: 'platform-matrix',
      parallelizable: false,
      steps: [
        {
          id: `matrix-${platform}`,
          command: nodeCmd,
          args: [
            'scripts/run-platform-matrix.mjs',
            `--platform=${platform}`,
            `--backends=${backends.join(',')}`,
            `--concurrency=${concurrency}`,
            ...(includeCargo ? ['--cargo'] : []),
          ],
          cwd: REPO_ROOT,
          timeoutMs: 600_000,
        },
      ],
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
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        resolve(code ?? (signal ? 1 : 0))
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

async function runParallel(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = next++
      if (idx >= items.length) return
      results[idx] = await fn(items[idx])
    }
  })
  await Promise.all(workers)
  return results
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
  const stages = !stagesRaw || stagesRaw === 'all' ? [...ACCEPTANCE_STAGES] : stagesRaw.split(',').filter(Boolean)
  const backendsRaw = flag('backends')
  const backends = backendsRaw ? backendsRaw.split(',').filter(Boolean) : [...SUPPORTED_BACKENDS]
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
  const stageReports = []
  let aborted = false
  try {
    for (const stage of plan.stages) {
      if (stage.id === 'cleanup-audit') continue
      if (aborted) {
        stageReports.push({ id: stage.id, status: 'NOT_RUN', ok: false, durationMs: 0, steps: [] })
        continue
      }
      const stageStart = performance.now()
      console.log(`\n========== [Acceptance Stage: ${stage.id}] (parallel=${stage.parallelizable ? concurrency : 1}) ==========`)
      const stepResults = await runParallel(
        stage.steps,
        stage.parallelizable ? concurrency : 1,
        async (step) => {
          const res = await runStep(step, activeChildren, activeScratches)
          createdScratchRoots.push(res.scratchRoot)
          return res
        },
      )
      const ok = stepResults.every(s => s.ok)
      stageReports.push({
        id: stage.id,
        status: ok ? 'PASSED' : 'FAILED',
        ok,
        durationMs: Math.round(performance.now() - stageStart),
        steps: stepResults.map(({ scratchRoot: _s, ...rest }) => rest),
      })
      if (!ok && !continueOnError) aborted = true
    }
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
    passed: stageReports.every(s => s.ok),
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
