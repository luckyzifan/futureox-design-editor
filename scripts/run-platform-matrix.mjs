#!/usr/bin/env node
// Platform-partitioned test & verification matrix runner (#2323).
// Enforces strict OS isolation (Windows runs only Windows + shared suites;
// macOS runs only macOS + shared suites; Linux runs only Linux + shared suites),
// tracks explicit backend scope (cpu / webgpu / native), captures structured
// timings, and guarantees post-test scratch & process-tree auto-cleanup.

import { spawn } from 'node:child_process'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestScratch, detachedTestProcess, stopTestTree } from './lib/test-scratch.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const SUPPORTED_PLATFORMS = Object.freeze(['darwin', 'win32', 'linux'])
export const SUPPORTED_BACKENDS = Object.freeze(['cpu', 'webgpu', 'native'])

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

  /** @type {Array<{ id: string, scope: 'shared' | 'darwin' | 'win32' | 'linux', backend: 'shared' | 'cpu' | 'webgpu' | 'native', command: string, args: string[], cwd: string, timeoutMs: number }>} */
  const suites = [
    // Shared cross-platform contracts & verification
    {
      id: 'repo-contracts',
      scope: 'shared',
      backend: 'shared',
      command: nodeCmd,
      args: ['scripts/check-repo-contracts.mjs'],
      cwd: REPO_ROOT,
      timeoutMs: 60_000,
    },
    {
      id: 'repo-contract-tests',
      scope: 'shared',
      backend: 'shared',
      command: nodeCmd,
      args: ['--test', 'scripts/repo-contracts.test.mjs', 'scripts/test-entrypoints.test.mjs', 'scripts/run-platform-matrix.test.mjs'],
      cwd: REPO_ROOT,
      timeoutMs: 90_000,
    },
    {
      id: 'render-contracts',
      scope: 'shared',
      backend: 'shared',
      command: bunCmd,
      args: ['run', '--cwd', 'frontend/design-client', 'test:render-contracts'],
      cwd: REPO_ROOT,
      timeoutMs: 120_000,
    },
    {
      id: 'design-mcp-tests',
      scope: 'shared',
      backend: 'shared',
      command: bunCmd,
      args: ['run', '--cwd', 'frontend/design-mcp', 'test'],
      cwd: REPO_ROOT,
      timeoutMs: 120_000,
    },
    {
      id: 'desktop-shared-host-tests',
      scope: 'shared',
      backend: 'shared',
      command: nodeCmd,
      args: [
        '--test',
        'test/gpu-working-budget.test.mjs',
        'test/memory-cleanup.test.mjs',
        'test/async-error-hardening.test.mjs',
        'test/preload.test.mjs',
        'test/visual-omission.test.mjs',
      ],
      cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
      timeoutMs: 120_000,
    },
    {
      id: 'client-hierarchy-formats-and-errors',
      scope: 'shared',
      backend: 'cpu',
      command: bunCmd,
      args: [
        'run', '--cwd', 'frontend/design-client', 'vitest', 'run',
        'src/hierarchy-conversions-comprehensive.test.ts',
        'src/file-formats-comprehensive.test.ts',
        'src/error-boundary-and-cross-page-paste.test.tsx',
      ],
      cwd: REPO_ROOT,
      timeoutMs: 180_000,
    },
  ]

  // Backend-partitioned suites
  if (backendSet.has('webgpu')) {
    suites.push({
      id: 'backend-webgpu-overlay-and-budgets',
      scope: 'shared',
      backend: 'webgpu',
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
      command: nodeCmd,
      args: ['--test', 'test/release-deb-install.test.mjs'],
      cwd: path.join(REPO_ROOT, 'frontend/design-desktop'),
      timeoutMs: 120_000,
    })
    suites.push({
      id: 'platform-linux-client-tests',
      scope: 'linux',
      backend: 'cpu',
      command: bunCmd,
      args: ['run', '--cwd', 'frontend/design-client', 'vitest', 'run', 'src/linux-cpu-issues-1952-1955.test.ts'],
      cwd: REPO_ROOT,
      timeoutMs: 120_000,
    })
  }

  return {
    platform,
    backends: [...backendSet],
    verificationScope: 'unit-and-contract-matrix (not real-GPU Electron visual acceptance)',
    suites,
  }
}

async function runSuite(suite, scratch) {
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
    }
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      await stopTestTree(child).catch(() => {})
    }
  }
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
  const reportPath = flag('report')

  if (!dryRun && targetPlatform !== process.platform) {
    throw new Error(`Refusing to execute ${targetPlatform} suites on ${process.platform} host (use --dry-run to inspect plan)`)
  }

  const plan = buildPlatformMatrix({ platform: targetPlatform, backends, includeCargo })
  if (dryRun) {
    console.log(JSON.stringify(plan, null, 2))
    return
  }

  const scratch = await createTestScratch('futureox-matrix-')
  let activeChild = null
  const onSignal = async () => {
    if (activeChild) await stopTestTree(activeChild).catch(() => {})
    await scratch.remove().catch(() => {})
    process.exit(130)
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  const results = []
  const startedAt = performance.now()
  try {
    for (const suite of plan.suites) {
      console.log(`\n[matrix:${plan.platform}/${suite.backend}] Running ${suite.id}...`)
      const res = await runSuite(suite, scratch)
      results.push(res)
      if (!res.ok) {
        console.error(`[matrix:${plan.platform}] FAILED ${suite.id} (exit=${res.exitCode}, timedOut=${res.timedOut})`)
      }
    }
  } finally {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    await scratch.remove()
  }

  const scratchStillExists = await lstat(scratch.root).then(() => true, () => false)
  const report = {
    platform: plan.platform,
    arch: process.arch,
    backends: plan.backends,
    verificationScope: plan.verificationScope,
    totalDurationMs: Math.round(performance.now() - startedAt),
    passed: results.every(r => r.ok) && !scratchStillExists,
    cleanupVerified: !scratchStillExists,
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

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntry) {
  await main()
}
