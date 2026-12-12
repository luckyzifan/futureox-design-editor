// Cross-dimensional, machine-readable performance capture (#2323).
//
// This is the single JSON entry point for the dimensions that do not need a
// packaged Electron window: WASM/font/bundle footprint, contract startup, the
// host-owned GPU admission policy, optional high-zoom/edit Vitest probes, and
// the current process RSS/heap. Real GPU presentation, frame pacing, and
// packaged Electron startup stay in run-desktop-review.mjs / profile-canvas.mjs.
//
// Every measurement runs with an isolated TMPDIR and removes it in `finally`;
// the report is content-free (sizes, durations, statuses, versions only).
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { runBoundedCommand } from './lib/bounded-command.mjs'
import { createTestScratch } from './lib/test-scratch.mjs'
import { parseGpuWorkingBudgetMiB, selectGpuWorkingBudgetMiB } from '../frontend/design-desktop/src/gpu-working-budget.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const PERF_BENCHMARK_SUITES = Object.freeze([
  'src/kernel/gpu/high-zoom-selection-overlay.test.ts',
  'src/kernel/tile-cache.test.ts',
  'src/canvas-human-operations.test.tsx',
])

async function measureFileBytes(filePath) {
  if (!existsSync(filePath)) return { present: false, bytes: null, gzipBytes: null, sha256: null }
  const data = await readFile(filePath)
  return {
    present: true,
    bytes: data.byteLength,
    gzipBytes: gzipSync(data, { level: 6 }).byteLength,
    sha256: createHash('sha256').update(data).digest('hex'),
  }
}

async function measureBundleDirectory(dirPath) {
  if (!existsSync(dirPath)) return { present: false, totalBytes: null, jsBytes: null, cssBytes: null, fileCount: 0 }
  let totalBytes = 0
  let jsBytes = 0
  let cssBytes = 0
  let fileCount = 0
  const stack = [dirPath]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        const info = await stat(full)
        totalBytes += info.size
        fileCount += 1
        if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) jsBytes += info.size
        else if (entry.name.endsWith('.css')) cssBytes += info.size
      }
    }
  }
  return { present: true, totalBytes, jsBytes, cssBytes, fileCount }
}

async function runMeasured(command, args, { cwd, env, timeoutMs }) {
  const started = performance.now()
  const result = await runBoundedCommand(command, args, { cwd, env, timeoutMs, stdio: 'ignore' })
  return {
    status: result.status === 0 ? 'passed' : result.timedOut ? 'timed_out' : 'failed',
    durationMs: Math.round(performance.now() - started),
    exitCode: result.status,
    ...(result.timedOut ? { timedOut: true } : {}),
  }
}

export async function capturePerformanceMetrics({
  root = repoRoot,
  runBenchmarks = false,
  runStartup = true,
} = {}) {
  const scratch = await createTestScratch('futureox-perf-metrics-')
  let report
  try {
    const env = scratch.environment(process.env)
    const total = os.totalmem()
    const available = os.freemem()
    const wasmPath = path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')
    const rendererDist = path.join(root, 'frontend/design-desktop/dist/renderer')
    const [wasm, rendererBundle] = await Promise.all([
      measureFileBytes(wasmPath),
      measureBundleDirectory(rendererDist),
    ])

    let startup = { status: 'not_run', durationMs: null }
    if (runStartup) {
      startup = await runMeasured(process.execPath, ['scripts/check-repo-contracts.mjs'], {
        cwd: root,
        env,
        timeoutMs: 30_000,
      })
    }

    const benchmarks = {}
    if (runBenchmarks) {
      const vitest = path.join(root, 'frontend/design-client/node_modules/vitest/vitest.mjs')
      if (!existsSync(vitest) || !wasm.present) {
        benchmarks.zoomEditAndSelection = {
          status: 'not_run',
          reason: !wasm.present ? 'missing_wasm_build' : 'missing_vitest',
        }
      } else {
        benchmarks.zoomEditAndSelection = await runMeasured(
          process.platform === 'win32' ? 'bun.exe' : 'bun',
          ['run', '--cwd', 'frontend/design-client', 'vitest', 'run', ...PERF_BENCHMARK_SUITES],
          { cwd: root, env, timeoutMs: 180_000 },
        )
      }
    }

    const memory = process.memoryUsage()
    const autoWorkingBudgetMiB = selectGpuWorkingBudgetMiB('auto', {
      platform: process.platform,
      arch: process.arch,
      total,
      available,
    })
    let configuredEnvMiB = 'invalid'
    try {
      const configured = parseGpuWorkingBudgetMiB(process.env.CORE_GPU_WORKING_BUDGET_MIB)
      configuredEnvMiB = configured === undefined ? 'auto' : String(configured)
    } catch {
      // Report only the status for malformed input, which may contain local data.
    }

    report = {
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      honestScope:
        'Build artifacts, contract startup, optional Vitest probes, host GPU admission policy, and the capture process RSS/heap. Does not claim packaged Electron GPU presentation, frame pacing, or startup.',
      host: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        cpuCount: os.cpus().length,
        totalMemoryBytes: total,
        availableMemoryBytes: available,
      },
      gpuPolicy: {
        autoWorkingBudgetMiB: autoWorkingBudgetMiB ?? null,
        configuredEnvMiB,
      },
      artifacts: {
        wasmKernel: wasm,
        rendererBundle,
      },
      startup,
      benchmarks,
      processMemory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
        externalBytes: memory.external,
      },
    }
  } finally {
    await scratch.remove()
  }
  report.cleanupVerified = !(await lstat(scratch.root).then(() => true, () => false))
  return report
}

function requestedFailure(report) {
  return report.startup?.status === 'failed' || report.startup?.status === 'timed_out' ||
    Object.values(report.benchmarks ?? {}).some(item => item.status !== 'passed')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/capture-perf-metrics.mjs [--run-benchmarks] [--skip-startup] [--output=FILE]')
    process.exit(0)
  }
  const outputArg = args.find(arg => arg.startsWith('--output='))
  const outputPath = outputArg ? path.resolve(outputArg.slice('--output='.length)) : null
  const report = await capturePerformanceMetrics({
    runBenchmarks: args.includes('--run-benchmarks'),
    runStartup: !args.includes('--skip-startup'),
  })
  const payload = `${JSON.stringify(report, null, 2)}\n`
  if (outputPath) await writeFile(outputPath, payload, 'utf8')
  process.stdout.write(payload)
  if (!report.cleanupVerified || requestedFailure(report)) process.exitCode = 1
}
