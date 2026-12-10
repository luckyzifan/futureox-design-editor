#!/usr/bin/env node
// Unified, content-free performance capture & regression gate (#2323).
// Measures incremental typecheck, repo contracts, SQLite worker codec round-trip,
// Electron memory cleaner latency, and high-zoom 25600% overlay clipping/vertex bounds.
// Supports `--check` (absolute ceilings + algorithmic bounds) and `--baseline=<path>`
// (relative regression detection failing closed with PERFORMANCE_REGRESSION).

import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createTestScratch } from './lib/test-scratch.mjs'
import { createWorkspaceSqliteCodec } from '../frontend/design-desktop/src/workspace-sqlite-worker-host.mjs'
import { createElectronMemoryCleaner } from '../frontend/design-desktop/src/memory-cleanup.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const DEFAULT_PERF_CEILINGS = Object.freeze({
  typecheckIncrementalMs: 15_000,
  repoContractsMs: 5_000,
  sqliteWorkerCodecMedianMs: 40,
  electronMemoryCleanupMs: 50,
  highZoomClipPer1000Ms: 50,
  highZoomClipMaxVisibleDashes: 256,
})

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))
  return Number(sorted[idx].toFixed(2))
}

async function measureCommand(cmd, args, cwd, env) {
  const started = performance.now()
  try {
    await execFileAsync(cmd, args, { cwd, env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })
    return { ok: true, durationMs: Math.round(performance.now() - started) }
  } catch (error) {
    return { ok: false, durationMs: Math.round(performance.now() - started), code: error?.code ?? 1 }
  }
}

async function measureSqliteCodecRoundTrip() {
  const codec = createWorkspaceSqliteCodec()
  try {
    const sampleDoc = JSON.stringify({
      schemaVersion: 2,
      id: 'perf-probe',
      name: 'Perf Probe',
      pages: [{ id: 'p1', name: 'P1', children: [], background: '#ffffff' }],
      nodes: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [
        `n${i}`,
        { id: `n${i}`, kind: 'rectangle', width: 100, height: 60, transform: [1, 0, 0, 1, i * 10, i * 5] },
      ])),
    })
    // Warm up worker thread before collecting steady-state timings
    for (let w = 0; w < 2; w++) {
      await codec.encodeRequest(`warmup-${w}`, 'workspace.commit', { documentJson: sampleDoc })
    }
    const timings = []
    for (let i = 0; i < 9; i++) {
      const t0 = performance.now()
      const encoded = await codec.encodeRequest(`req-${i}`, 'workspace.commit', { documentJson: sampleDoc })
      if (!Buffer.isBuffer(encoded.frame) || encoded.frame.byteLength === 0) throw new Error('Invalid frame')
      timings.push(performance.now() - t0)
    }
    timings.sort((a, b) => a - b)
    return {
      ok: true,
      iterations: timings.length,
      payloadBytes: Buffer.byteLength(sampleDoc),
      medianMs: percentile(timings, 0.5),
      p95Ms: percentile(timings, 0.95),
      maxMs: percentile(timings, 1),
    }
  } finally {
    await codec.close()
  }
}

async function measureMemoryCleanup() {
  const before = process.memoryUsage()
  const cleaner = createElectronMemoryCleaner({
    getWindow: () => ({ isDestroyed: () => false }),
    getSession: () => ({ clearCache: async () => {}, clearCodeCaches: async () => {} }),
  })
  const timings = []
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now()
    const result = await cleaner.reclaim('manual')
    if (result.status !== 'ok') throw new Error('Memory cleanup did not succeed')
    timings.push(performance.now() - t0)
  }
  await cleaner.dispose()
  const after = process.memoryUsage()
  timings.sort((a, b) => a - b)
  return {
    ok: true,
    iterations: timings.length,
    medianMs: percentile(timings, 0.5),
    maxMs: percentile(timings, 1),
    rssBeforeBytes: before.rss,
    rssAfterBytes: after.rss,
    heapUsedBeforeBytes: before.heapUsed,
    heapUsedAfterBytes: after.heapUsed,
  }
}

/** Pure float64 Liang–Barsky high-zoom (25600%) clipping microbenchmark.
 * Verifies O(viewport) bounded dash count and sub-millisecond hot-path math. */
function measureHighZoomClipping() {
  const clip = (ax, ay, bx, by, w, h, pad) => {
    const minX = -pad, maxX = w + pad, minY = -pad, maxY = h + pad
    const dx = bx - ax, dy = by - ay
    let t0 = 0, t1 = 1
    const edge = (p, q) => {
      if (p === 0) return q >= 0
      const r = q / p
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r }
      else { if (r < t0) return false; if (r < t1) t1 = r }
      return true
    }
    if (!edge(-dx, ax - minX) || !edge(dx, maxX - ax) || !edge(-dy, ay - minY) || !edge(dy, maxY - ay)) return null
    return { t0, t1 }
  }
  const t0 = performance.now()
  let lastDashes = 0
  for (let i = 0; i < 1000; i++) {
    // 2000px world edge @ 256x zoom = 512,000 CSS px
    const clipped = clip(-200_000 + (i % 17), 120.25, 312_000 + (i % 17), 120.25, 1280, 720, 20)
    if (!clipped) throw new Error('Expected visible edge')
    const len = 512_000
    const minT = clipped.t0 * len
    const maxT = clipped.t1 * len
    lastDashes = Math.ceil((maxT - minT) / 10)
  }
  const durationMs = Number((performance.now() - t0).toFixed(2))
  return {
    ok: true,
    iterations: 1000,
    durationMs,
    visibleDashesPerEdge: lastDashes,
  }
}

/** Pure, deterministic regression & ceiling evaluator. */
export function evaluatePerfGate(report, {
  baseline = null,
  maxRatio = 1.6,
  slackMs = 25,
  ceilings = DEFAULT_PERF_CEILINGS,
} = {}) {
  const failures = []
  const m = report?.metrics || {}

  const checkCeiling = (name, actual, limit) => {
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      failures.push({ code: 'PERF_METRIC_MISSING', metric: name, actual, limit })
      return
    }
    if (actual > limit) {
      failures.push({ code: 'PERF_CEILING_EXCEEDED', metric: name, actual, limit })
    }
  }

  if (m.typecheckIncremental) {
    if (!m.typecheckIncremental.ok) failures.push({ code: 'PERF_COMMAND_FAILED', metric: 'typecheckIncremental' })
    else checkCeiling('typecheckIncremental.durationMs', m.typecheckIncremental.durationMs, ceilings.typecheckIncrementalMs)
  }
  if (m.repoContracts) {
    if (!m.repoContracts.ok) failures.push({ code: 'PERF_COMMAND_FAILED', metric: 'repoContracts' })
    else checkCeiling('repoContracts.durationMs', m.repoContracts.durationMs, ceilings.repoContractsMs)
  }
  if (m.sqliteWorkerCodec) {
    checkCeiling('sqliteWorkerCodec.medianMs', m.sqliteWorkerCodec.medianMs, ceilings.sqliteWorkerCodecMedianMs)
  }
  if (m.electronMemoryCleanup) {
    checkCeiling('electronMemoryCleanup.medianMs', m.electronMemoryCleanup.medianMs, ceilings.electronMemoryCleanupMs)
  }
  if (m.highZoomClipping) {
    checkCeiling('highZoomClipping.durationMs', m.highZoomClipping.durationMs, ceilings.highZoomClipPer1000Ms)
    checkCeiling('highZoomClipping.visibleDashesPerEdge', m.highZoomClipping.visibleDashesPerEdge, ceilings.highZoomClipMaxVisibleDashes)
  }

  if (baseline?.metrics) {
    const pairs = [
      ['typecheckIncremental.durationMs', m.typecheckIncremental?.durationMs, baseline.metrics.typecheckIncremental?.durationMs],
      ['repoContracts.durationMs', m.repoContracts?.durationMs, baseline.metrics.repoContracts?.durationMs],
      ['sqliteWorkerCodec.medianMs', m.sqliteWorkerCodec?.medianMs, baseline.metrics.sqliteWorkerCodec?.medianMs],
      ['electronMemoryCleanup.medianMs', m.electronMemoryCleanup?.medianMs, baseline.metrics.electronMemoryCleanup?.medianMs],
      ['highZoomClipping.durationMs', m.highZoomClipping?.durationMs, baseline.metrics.highZoomClipping?.durationMs],
    ]
    for (const [metric, actual, base] of pairs) {
      if (typeof actual !== 'number' || typeof base !== 'number') continue
      const allowed = base * maxRatio + slackMs
      if (actual > allowed) {
        failures.push({
          code: 'PERFORMANCE_REGRESSION',
          metric,
          actual,
          baseline: base,
          allowed: Number(allowed.toFixed(2)),
        })
      }
    }
  }

  return {
    passed: failures.length === 0,
    failures,
  }
}

async function main() {
  const args = process.argv.slice(2)
  const flagValue = (name) => {
    const prefix = `--${name}=`
    const inline = args.find(a => a.startsWith(prefix))
    if (inline) return inline.slice(prefix.length)
    const idx = args.indexOf(`--${name}`)
    return idx >= 0 ? args[idx + 1] : undefined
  }
  const outPath = flagValue('out')
  const baselinePath = flagValue('baseline')
  const skipBuild = args.includes('--skip-build')
  const check = args.includes('--check') || Boolean(baselinePath)
  const maxRatio = Number(flagValue('max-ratio') || 1.6)
  const slackMs = Number(flagValue('slack-ms') || 25)
  const bunCmd = process.platform === 'win32' ? 'bun.exe' : 'bun'

  const scratch = await createTestScratch('futureox-perf-')
  let report
  try {
    const env = scratch.environment(process.env)
    report = {
      capturedAt: new Date().toISOString(),
      verificationScope: 'host-and-build-microbenchmarks (content-free; not real-GPU Electron frame pacing)',
      host: {
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        totalMemMiB: Math.round(os.totalmem() / (1024 * 1024)),
        nodeVersion: process.version,
      },
      metrics: {},
    }

    if (!skipBuild) {
      report.metrics.typecheckIncremental = await measureCommand(
        bunCmd,
        ['run', '--cwd', 'frontend/design-client', 'typecheck'],
        REPO_ROOT,
        env,
      )
      report.metrics.repoContracts = await measureCommand(
        process.execPath,
        ['scripts/check-repo-contracts.mjs'],
        REPO_ROOT,
        env,
      )
    }

    report.metrics.sqliteWorkerCodec = await measureSqliteCodecRoundTrip()
    report.metrics.electronMemoryCleanup = await measureMemoryCleanup()
    report.metrics.highZoomClipping = measureHighZoomClipping()
  } finally {
    await scratch.remove()
  }

  const scratchLeft = await lstat(scratch.root).then(() => true, () => false)
  report.cleanupVerified = !scratchLeft

  if (check) {
    const baseline = baselinePath ? JSON.parse(await readFile(path.resolve(baselinePath), 'utf8')) : null
    report.gate = evaluatePerfGate(report, { baseline, maxRatio, slackMs })
    if (scratchLeft) {
      report.gate.passed = false
      report.gate.failures.push({ code: 'SCRATCH_LEAKED', metric: 'cleanupVerified' })
    }
  }

  const json = JSON.stringify(report, null, 2) + '\n'
  if (outPath) {
    const resolved = path.resolve(outPath)
    await mkdir(path.dirname(resolved), { recursive: true })
    await writeFile(resolved, json, 'utf8')
  }
  console.log(json)
  if (report.gate && !report.gate.passed) {
    process.exitCode = 1
  }
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntry) {
  await main()
}
