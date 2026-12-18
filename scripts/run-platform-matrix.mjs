#!/usr/bin/env node
// Platform-partitioned test & verification matrix runner (#2323).
// Enforces strict OS isolation (Windows runs only Windows + shared suites;
// macOS runs only macOS + shared suites; Linux runs only Linux + shared suites),
// tracks explicit backend scope (cpu / webgpu / native), supports bounded
// concurrent execution (`--concurrency=N`) with per-suite isolated scratch dirs,
// tracks every active child for signal teardown, and verifies zero leaked scratch dirs.

import { isMainScript } from './lib/invoked.mjs'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestScratch, detachedTestProcess, stopTestTree } from './lib/test-scratch.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const SUPPORTED_PLATFORMS = Object.freeze(['darwin', 'win32', 'linux'])
export const SUPPORTED_BACKENDS = Object.freeze(['cpu', 'webgpu', 'native'])
export const MAX_MATRIX_CONCURRENCY = 8
// Every platform plan must carry these shared coverage tags. Backend tags are
// validated separately from the requested `--backends` list.
export const REQUIRED_SHARED_COVERAGE = Object.freeze(['layer-conversion', 'full-format'])
const REQUIRED_COVERAGE_SUITES = Object.freeze({
  'full-format': 'src/file-formats-comprehensive.test.ts',
  'layer-conversion': 'src/hierarchy-conversions-comprehensive.test.ts',
})

const KERNEL_BINDING_FILES = Object.freeze([
  'frontend/design-client/src/generated/design-kernel/design_kernel.js',
  'frontend/design-client/public/kernel/design_kernel_bg.wasm',
])

/** Vitest suites import the generated kernel bindings. Fail before launching a
 * suite with an actionable message instead of an ERR_MODULE_NOT_FOUND stack. */
export function kernelBindingProblems(root = REPO_ROOT) {
  return KERNEL_BINDING_FILES.filter(relative => !existsSync(path.join(root, relative)))
}

export function parseConcurrency(raw, defaultValue = 1) {
  if (raw === undefined) return defaultValue
  if (raw === 'auto') return Math.max(1, Math.min(4, Math.floor((os.cpus().length || 2) / 2)))
  if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw)) {
    throw new TypeError(`Invalid --concurrency value: ${raw}. Expected auto or integer 1..${MAX_MATRIX_CONCURRENCY}`)
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_MATRIX_CONCURRENCY) {
    throw new TypeError(`Invalid --concurrency value: ${raw}. Expected auto or integer 1..${MAX_MATRIX_CONCURRENCY}`)
  }
  return value
}

/** Build the platform- and backend-partitioned suite list.
 * Platform-exclusive suites NEVER enter another platform's plan. */
export function buildPlatformMatrix({
  platform = process.platform,
  backends = ['cpu', 'webgpu', 'native'],
  includeCargo = false,
} = {}) {
  if (!SUPPORTED_PLATFORMS.includes(platform)) {
    throw new Error(`Unsupported target platform: ${platform}. Expected one of ${SUPPORTED_PLATFORMS.join(', ')}`)
  }
  const backendSet = new Set(backends)
  for (const backend of backendSet) {
    if (!SUPPORTED_BACKENDS.includes(backend)) {
      throw new Error(`Unsupported backend: ${backend}. Expected subset of ${SUPPORTED_BACKENDS.join(', ')}`)
    }
  }

  const bunCmd = process.platform === 'win32' ? 'bun.exe' : 'bun'
  const nodeCmd = process.execPath

  /** @type {Array<{ id: string, scope: 'shared' | 'darwin' | 'win32' | 'linux', backend: 'shared' | 'cpu' | 'webgpu' | 'native', coverage: string[], command: string, args: string[], cwd: string, timeoutMs: number }>} */
  const suites = [
    {
      id: 'repo-contracts',
      scope: 'shared',
      backend: 'shared',
      coverage: ['contracts'],
      command: nodeCmd,
      args: ['scripts/check-repo-contracts.mjs'],
      cwd: REPO_ROOT,
      timeoutMs: 60_000,
    },
    {
      id: 'ratchets',
      scope: 'shared',
      backend: 'shared',
      coverage: ['contracts'],
      command: nodeCmd,
      args: ['scripts/check-ratchets.mjs'],
      cwd: REPO_ROOT,
      timeoutMs: 60_000,
    },
    {
      id: 'repo-contract-tests',
      scope: 'shared',
      backend: 'shared',
      coverage: ['contract-tests'],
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
    {
      id: 'render-contracts',
      scope: 'shared',
      backend: 'shared',
      coverage: ['render-contracts'],
      command: bunCmd,
      args: ['run', '--cwd', 'frontend/design-client', 'test:render-contracts'],
      cwd: REPO_ROOT,
      timeoutMs: 120_000,
    },
    {
      id: 'design-mcp-tests',
      scope: 'shared',
      backend: 'shared',
      coverage: ['mcp'],
      command: bunCmd,
      args: ['run', '--cwd', 'frontend/design-mcp', 'test'],
      cwd: REPO_ROOT,
      timeoutMs: 120_000,
    },
    {
      id: 'desktop-shared-host-tests',
      scope: 'shared',
      backend: 'shared',
      coverage: ['desktop-host'],
      command: nodeCmd,
      args: [
        '--test',
        'test/gpu-working-budget.test.mjs',
        'test/memory-policy.test.mjs',
        'test/renderer-memory-policy.test.mjs',
        'test/memory-cleanup.test.mjs',
        'test/async-error-hardening.test.mjs',
        'test/concurrency-races.test.mjs',
        'test/boundary-security-hosts.test.mjs',
        'test/preload.test.mjs',
        'test/visual-omission.test.mjs',
        'test/release-acceptance-harness.test.mjs',
        'test/external-mcp-clients.test.mjs',
        'test/journey-scratch.test.mjs',
      ],
      cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
      timeoutMs: 120_000,
    },
    {
      id: 'client-hierarchy-formats-concurrency-and-boundaries',
      scope: 'shared',
      backend: 'cpu',
      coverage: ['full-format', 'layer-conversion', 'concurrency', 'boundaries'],
      command: bunCmd,
      args: [
        'run', '--cwd', 'frontend/design-client', 'vitest', 'run',
        'src/hierarchy-conversions-comprehensive.test.ts',
        'src/file-formats-comprehensive.test.ts',
        'src/error-boundary-and-cross-page-paste.test.tsx',
        'src/concurrency-editor-and-save.test.ts',
        'src/boundary-guards-comprehensive.test.ts',
        'src/canvas-human-operations.test.tsx',
        'src/spatial-index-perf.test.ts',
      ],
      cwd: REPO_ROOT,
      timeoutMs: 180_000,
    },
  ]

  if (backendSet.has('webgpu')) {
    suites.push({
      id: 'backend-webgpu-overlay-and-budgets',
      scope: 'shared',
      backend: 'webgpu',
      coverage: ['webgpu', 'high-zoom-selection', 'gpu-budgets'],
      command: bunCmd,
      args: [
        'run', '--cwd', 'frontend/design-client', 'vitest', 'run',
        'src/kernel/gpu/canvas-overlay.test.ts',
        'src/kernel/gpu/high-zoom-selection-overlay.test.ts',
        'src/kernel/gpu/working-set-budget.test.ts',
        'src/kernel/gpu/resident-frame.test.ts',
        'src/kernel/gpu/presentation-transfer.test.ts',
      ],
      cwd: REPO_ROOT,
      timeoutMs: 180_000,
    })
  }

  if (backendSet.has('cpu')) {
    suites.push({
      id: 'backend-cpu-policy-and-tiles',
      scope: 'shared',
      backend: 'cpu',
      coverage: ['cpu', 'tiles', 'memory-policy'],
      command: bunCmd,
      args: [
        'run', '--cwd', 'frontend/design-client', 'vitest', 'run',
        'src/kernel/tile-cache.test.ts',
        'src/kernel/page-memory-policy.test.ts',
        'src/kernel/preparation-worker.test.ts',
        'src/kernel/canvas-sync-admission.test.ts',
      ],
      cwd: REPO_ROOT,
      timeoutMs: 180_000,
    })
  }

  if (backendSet.has('native')) {
    suites.push({
      id: 'backend-native-bridge-tests',
      scope: 'shared',
      backend: 'native',
      coverage: ['native', 'bridge'],
      command: nodeCmd,
      args: ['--test', 'test/native-render-frame.test.mjs', 'test/source-bitmap.test.mjs'],
      cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
      timeoutMs: 120_000,
    })
    if (includeCargo) {
      suites.push({
        id: 'backend-native-rust-gpu-tests',
        scope: 'shared',
        backend: 'native',
        coverage: ['native', 'rust-gpu'],
        command: 'cargo',
        args: ['test', '--manifest-path', 'design-studio/Cargo.toml', '-p', 'futureox-design-gpu', '--lib', 'issue_2028'],
        cwd: REPO_ROOT,
        timeoutMs: 300_000,
      })
    }
  }

  // Strictly platform-isolated host suites:
  // macOS runs ONLY macOS suites, Windows runs ONLY Windows suites, Linux runs ONLY Linux suites.
  if (platform === 'darwin') {
    suites.push({
      id: 'platform-darwin-host-tests',
      scope: 'darwin',
      backend: 'shared',
      coverage: ['platform:darwin', 'menu-bar'],
      command: nodeCmd,
      args: [
        '--test',
        'test/build-inputs.test.mjs',
        'test/build-runner.test.mjs',
        'test/window-state.test.mjs',
        'test/settings-entry.test.mjs',
        'test/sketch-menubar-1264.test.mjs',
        'test/figma-menubar-1527.test.mjs',
        'test/app-identity.test.mjs',
      ],
      cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
      timeoutMs: 120_000,
    })
  } else if (platform === 'win32') {
    suites.push({
      id: 'platform-win32-host-tests',
      scope: 'win32',
      backend: 'shared',
      coverage: ['platform:win32', 'installer', 'process-tree'],
      command: nodeCmd,
      args: [
        '--test',
        'test/windows-gpu-process-shell-2023-2037.test.mjs',
        'test/windows-installer.test.mjs',
        'test/windows-sign.test.mjs',
        'test/windows-update-feed.test.mjs',
        'test/release-windows-zip.test.mjs',
        'test/release-windows-current.test.mjs',
        'test/process-tree.test.mjs',
      ],
      cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
      timeoutMs: 120_000,
    })
  } else if (platform === 'linux') {
    suites.push({
      id: 'platform-linux-host-tests',
      scope: 'linux',
      backend: 'shared',
      coverage: ['platform:linux', 'installer'],
      command: nodeCmd,
      args: ['--test', 'test/release-deb-install.test.mjs'],
      cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
      timeoutMs: 120_000,
    })
    suites.push({
      id: 'platform-linux-client-tests',
      scope: 'linux',
      backend: 'cpu',
      coverage: ['platform:linux', 'cpu'],
      command: bunCmd,
      args: ['run', '--cwd', 'frontend/design-client', 'vitest', 'run', 'src/linux-cpu-issues-1952-1955.test.ts'],
      cwd: REPO_ROOT,
      timeoutMs: 120_000,
    })
  }

  const coverage = [...new Set(suites.flatMap(suite => suite.coverage))].sort()
  for (const tag of REQUIRED_SHARED_COVERAGE) {
    if (!coverage.includes(tag)) throw new Error(`Platform matrix is missing required shared coverage: ${tag}`)
    const source = REQUIRED_COVERAGE_SUITES[tag]
    const owners = suites.filter(suite => suite.coverage.includes(tag))
    if (!owners.some(suite => suite.args.some(arg => arg.endsWith(source)))) {
      throw new Error(`Platform matrix coverage ${tag} does not name its executable suite ${source}`)
    }
  }
  for (const backend of backendSet) {
    if (!suites.some(suite => suite.backend === backend)) {
      throw new Error(`Platform matrix requested backend ${backend} without a matching suite`)
    }
  }

  return {
    platform,
    backends: [...backendSet],
    requiredCoverage: [...REQUIRED_SHARED_COVERAGE],
    coverage,
    verificationScope: 'unit-and-contract-matrix (not real-GPU Electron visual acceptance)',
    suites,
  }
}

async function runSuiteIsolated(suite, activeChildren, activeScratches) {
  const scratch = await createTestScratch('futureox-suite-')
  activeScratches.add(scratch)
  const startedAt = performance.now()
  let child
  let timedOut = false
  try {
    const env = scratch.environment({
      ...process.env,
      CI: process.env.CI || '1',
    })
    child = spawn(suite.command, suite.args, {
      cwd: suite.cwd,
      env,
      stdio: 'inherit',
      detached: detachedTestProcess,
      windowsHide: true,
    })
    activeChildren.add(child)
    const exitCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        timedOut = true
        void stopTestTree(child).catch(() => {})
      }, suite.timeoutMs)
      child.on('error', err => { clearTimeout(timer); reject(err) })
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        resolve(code ?? (signal ? 1 : 0))
      })
    })
    return {
      id: suite.id,
      scope: suite.scope,
      backend: suite.backend,
      ok: exitCode === 0 && !timedOut,
      exitCode,
      timedOut,
      durationMs: Math.round(performance.now() - startedAt),
      scratchRoot: scratch.root,
    }
  } finally {
    if (child) {
      if (child.exitCode === null && child.signalCode === null) {
        await stopTestTree(child).catch(() => {})
      }
      activeChildren.delete(child)
    }
    await scratch.remove().catch(() => {})
    activeScratches.delete(scratch)
  }
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length)
  let nextIndex = 0
  const lanes = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIndex++
      if (idx >= items.length) return
      results[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(lanes)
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
  const targetPlatform = flag('platform') || process.platform
  const backendsRaw = flag('backends')
  const backends = backendsRaw ? backendsRaw.split(',').filter(Boolean) : [...SUPPORTED_BACKENDS]
  const concurrency = parseConcurrency(flag('concurrency'), 1)
  const reportPath = flag('report')

  if (!dryRun && targetPlatform !== process.platform) {
    throw new Error(`Refusing to execute ${targetPlatform} suites on ${process.platform} host (use --dry-run to inspect plan)`)
  }

  const plan = buildPlatformMatrix({ platform: targetPlatform, backends, includeCargo })
  if (dryRun) {
    console.log(JSON.stringify({ ...plan, concurrency }, null, 2))
    return
  }
  if (plan.suites.some(suite => suite.args.includes('vitest'))) {
    const missing = kernelBindingProblems()
    if (missing.length) {
      throw new Error(`Missing kernel bindings: ${missing.join(', ')}. Run: bun run --cwd frontend/design-client build:kernel`)
    }
  }

  const activeChildren = new Set()
  const activeScratches = new Set()
  const onSignal = async () => {
    await Promise.allSettled([...activeChildren].map(child => stopTestTree(child)))
    await Promise.allSettled([...activeScratches].map(scratch => scratch.remove()))
    process.exit(130)
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  let vitestTail = Promise.resolve()
  const runSerializedVitest = (fn) => {
    const next = vitestTail.then(fn, fn)
    vitestTail = next.then(() => undefined, () => undefined)
    return next
  }

  const startedAt = performance.now()
  let rawResults
  try {
    rawResults = await runWithConcurrency(plan.suites, concurrency, async (suite) => {
      const exec = async () => {
        console.log(`\n[matrix:${plan.platform}/${suite.backend}] Running ${suite.id}...`)
        const res = await runSuiteIsolated(suite, activeChildren, activeScratches)
        if (!res.ok) {
          console.error(`[matrix:${plan.platform}] FAILED ${suite.id} (exit=${res.exitCode}, timedOut=${res.timedOut})`)
        }
        return res
      }
      // Vitest processes in the same package share node_modules/.vite/vitest (fsModuleCache)
      // and already parallelize files internally; serialize sibling Vitest launches while keeping
      // Node/MCP/Desktop/Cargo suites fully concurrent.
      return suite.args.includes('vitest') ? runSerializedVitest(exec) : exec()
    })
  } finally {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    await Promise.allSettled([...activeChildren].map(child => stopTestTree(child)))
    await Promise.allSettled([...activeScratches].map(scratch => scratch.remove()))
  }

  let leakedScratches = 0
  const results = []
  for (const row of rawResults) {
    const exists = await lstat(row.scratchRoot).then(() => true, () => false)
    if (exists) leakedScratches++
    const { scratchRoot: _omitted, ...publicRow } = row
    results.push({ ...publicRow, cleanupVerified: !exists })
  }

  const report = {
    platform: plan.platform,
    arch: process.arch,
    backends: plan.backends,
    requiredCoverage: plan.requiredCoverage,
    coverage: plan.coverage,
    concurrency,
    verificationScope: plan.verificationScope,
    totalDurationMs: Math.round(performance.now() - startedAt),
    passed: results.every(r => r.ok) && leakedScratches === 0,
    cleanupVerified: leakedScratches === 0,
    results,
  }
  if (reportPath) {
    const resolved = path.resolve(reportPath)
    await mkdir(path.dirname(resolved), { recursive: true })
    await writeFile(resolved, JSON.stringify(report, null, 2) + '\n')
  }
  console.log('\n=== Platform Matrix Summary ===')
  console.log(JSON.stringify(report, null, 2))
  if (!report.passed) process.exitCode = 1
}

const isEntry = isMainScript(import.meta.url)
if (isEntry) {
  await main()
}
