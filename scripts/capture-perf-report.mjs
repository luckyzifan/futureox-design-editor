#!/usr/bin/env node
// Unified, content-free performance capture script (#2323).
// Measures incremental build/typecheck latency, Electron host memory cleanup,
// SQLite codec round-trip latency, and process memory RSS before/after cleanup,
// then removes all temporary scratch directories automatically.

import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createTestScratch } from './lib/test-scratch.mjs'
import { createWorkspaceSqliteCodec } from '../frontend/design-desktop/src/workspace-sqlite-worker-host.mjs'
import { createElectronMemoryCleaner } from '../frontend/design-desktop/src/memory-cleanup.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
    const timings = []
    for (let i = 0; i < 5; i++) {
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
      medianMs: Number(timings[Math.floor(timings.length / 2)].toFixed(2)),
      maxMs: Number(timings[timings.length - 1].toFixed(2)),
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
  const t0 = performance.now()
  const result = await cleaner.reclaim('manual')
  const durationMs = Number((performance.now() - t0).toFixed(2))
  await cleaner.dispose()
  const after = process.memoryUsage()
  return {
    ok: result.status === 'ok',
    durationMs,
    rssBeforeBytes: before.rss,
    rssAfterBytes: after.rss,
    heapUsedBeforeBytes: before.heapUsed,
    heapUsedAfterBytes: after.heapUsed,
  }
}

async function main() {
  const args = process.argv.slice(2)
  const outIdx = args.indexOf('--out')
  const outPath = outIdx >= 0 ? args[outIdx + 1] : undefined
  const skipBuild = args.includes('--skip-build')
  const bunCmd = process.platform === 'win32' ? 'bun.exe' : 'bun'

  const scratch = await createTestScratch('futureox-perf-')
  try {
    const env = scratch.environment(process.env)
    const report = {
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

    const json = JSON.stringify(report, null, 2) + '\n'
    if (outPath) {
      const resolved = path.resolve(outPath)
      await mkdir(path.dirname(resolved), { recursive: true })
      await writeFile(resolved, json, 'utf8')
    }
    console.log(json)
  } finally {
    await scratch.remove()
  }
}

await main()
