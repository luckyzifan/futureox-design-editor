// Cross-dimensional, machine-readable performance capture entrypoint.
//
// Collects bounded, content-free performance and footprint metrics into JSON:
//   - host hardware summary & host-owned GPU working budget policy
//   - WASM binary size (raw & gzip) and built renderer bundle footprint
//   - cold script/contract startup timing
//   - optional high-zoom / edit / zoom Vitest benchmark timings
//   - current process RSS / V8 heap snapshot
//
// Always runs inside an isolated temp scratch directory and removes it in
// `finally`, leaving zero artifacts inside the repository tree.
import { existsSync } from 'node:fs'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { runBoundedCommand } from './lib/bounded-command.mjs'
import { resolveCommand } from './lib/resolve-tool.mjs'
import { createTestScratch } from './lib/test-scratch.mjs'
import { selectGpuWorkingBudgetMiB } from '../frontend/design-desktop/src/gpu-working-budget.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bunCmd = resolveCommand(process.env.BUN_EXECUTABLE || 'bun')

async function measureFileBytes(filePath) {
  if (!existsSync(filePath)) return { present: false, bytes: null, gzipBytes: null }
  const data = await readFile(filePath)
  return {
    present: true,
    bytes: data.byteLength,
    gzipBytes: gzipSync(data, { level: 6 }).byteLength,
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
        fileCount++
        if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) jsBytes += info.size
        else if (entry.name.endsWith('.css')) cssBytes += info.size
      }
    }
  }
  return { present: true, totalBytes, jsBytes, cssBytes, fileCount }
}

export async function capturePerformanceMetrics({
  root = repoRoot,
  runZoomAndEditBench = false,
  runContractStartup = true,
} = {}) {
  const scratch = await createTestScratch('futureox-perf-')
  try {
    const env = scratch.environment(process.env)
    const totalMem = os.totalmem()
    const freeMem = os.freemem()
    const autoGpuBudgetMiB = selectGpuWorkingBudgetMiB('auto', {
      platform: process.platform,
      arch: process.arch,
      total: totalMem,
      available: freeMem,
    })

    const wasmPath = path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')
    const fontPath = path.join(root, 'frontend/design-client/public/fonts/NotoSansSC.ttf')
    const rendererDist = path.join(root, 'frontend/design-desktop/dist/renderer')

    const [wasm, font, rendererBundle] = await Promise.all([
      measureFileBytes(wasmPath),
      measureFileBytes(fontPath),
      measureBundleDirectory(rendererDist),
    ])

    let startup = { status: 'not_run', durationMs: null }
    if (runContractStartup) {
      const res = await runBoundedCommand(
        process.execPath,
        ['scripts/check-repo-contracts.mjs'],
        { cwd: root, env, timeoutMs: 30_000 },
      )
      startup = {
        status: res.ok ? 'passed' : 'failed',
        durationMs: res.durationMs,
        exitCode: res.exitCode,
      }
    }

    const benchmarks = {}
    if (runZoomAndEditBench) {
      const vitestBin = path.join(root, 'frontend/design-client/node_modules/vitest/vitest.mjs')
      if (existsSync(vitestBin) && wasm.present) {
        const zoomRes = await runBoundedCommand(
          bunCmd,
          ['run', 'test', '--maxWorkers=2', 'src/kernel/tile-cache.test.ts', 'src/kernel/canvas-raster-plan.test.ts'],
          { cwd: path.join(root, 'frontend/design-client'), env, timeoutMs: 90_000 },
        )
        benchmarks.zoomAndTilePlanning = {
          status: zoomRes.ok ? 'passed' : 'failed',
          durationMs: zoomRes.durationMs,
          exitCode: zoomRes.exitCode,
        }
      } else {
        benchmarks.zoomAndTilePlanning = { status: 'not_run', reason: 'missing_vitest_or_wasm' }
      }
    }

    const mem = process.memoryUsage()
    return {
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      honestScope:
        'Host static artifacts, startup harness, optional Vitest micro-benchmarks, and Node process RSS. Does not claim packaged Electron real-GPU scanout latency.',
      host: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        cpuCount: os.cpus().length,
        totalMemoryBytes: totalMem,
        freeMemoryBytes: freeMem,
      },
      gpuPolicy: {
        autoWorkingBudgetMiB: autoGpuBudgetMiB ?? null,
        configuredEnvMiB: process.env.CORE_GPU_WORKING_BUDGET_MIB ?? 'auto',
      },
      artifacts: {
        wasmKernel: wasm,
        bundledFont: font,
        desktopRendererBundle: rendererBundle,
      },
      startup,
      benchmarks,
      processMemory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
      },
    }
  } finally {
    await scratch.remove()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node scripts/capture-perf-metrics.mjs [--run-benchmarks] [--skip-startup] [--output=FILE]')
    process.exit(0)
  }
  const runZoomAndEditBench = argv.includes('--run-benchmarks')
  const runContractStartup = !argv.includes('--skip-startup')
  const outputArg = argv.find(a => a.startsWith('--output='))
  const outputPath = outputArg ? path.resolve(outputArg.slice('--output='.length)) : null
  const metrics = await capturePerformanceMetrics({ runZoomAndEditBench, runContractStartup })
  const payload = `${JSON.stringify(metrics, null, 2)}\n`
  if (outputPath) await writeFile(outputPath, payload, 'utf8')
  process.stdout.write(payload)
}
