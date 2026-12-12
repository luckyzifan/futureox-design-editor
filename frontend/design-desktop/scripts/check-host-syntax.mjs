// Single-process host syntax gate. Under Bun, Bun.Transpiler validates every
// host module in one process (no 22 serial cold Node starts). Under Node, fall
// back to a bounded parallel `node --check` pool with identical ESM semantics.
// A syntax error in any module fails closed with a non-zero exit.
import { readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function* modules(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* modules(full)
    else if (/\.(?:mjs|cjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) yield full
  }
}

const files = []
for (const sub of ['src', 'scripts']) {
  for await (const file of modules(path.join(desktop, sub))) files.push(file)
}
files.sort()

if (typeof Bun !== 'undefined') {
  // One in-memory Bun.build bundles every host module (write:false), validating
  // syntax AND local import resolution in a single process instead of 22 serial
  // cold `node --check` starts. Bare packages (electron, etc.) stay external.
  const result = await Bun.build({
    entrypoints: files,
    target: 'node',
    write: false,
    splitting: false,
    packages: 'external',
  })
  if (!result.success) {
    for (const log of result.logs) console.error(String(log))
    console.error('FAILED: host bundle validation reported errors')
    process.exit(1)
  }
  console.log(`PASSED: ${files.length} host modules validated via Bun.build (syntax + local resolution)`)
} else {
  const CONCURRENCY = 8
  let next = 0
  let failed = 0
  async function worker() {
    while (next < files.length) {
      const file = files[next++]
      const result = await new Promise(resolve => {
        const child = spawn(process.execPath, ['--check', file], { stdio: ['ignore', 'ignore', 'pipe'] })
        let stderr = ''
        child.stderr.on('data', chunk => { stderr += chunk })
        child.on('error', error => resolve({ code: 1, stderr: String(error) }))
        child.on('close', code => resolve({ code, stderr }))
      })
      if (result.code !== 0) {
        failed += 1
        console.error(`[syntax] ${path.relative(desktop, file)}: ${result.stderr.trim()}`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker))
  if (failed) {
    console.error(`FAILED: ${failed} host module(s) with syntax errors`)
    process.exit(1)
  }
  console.log(`PASSED: ${files.length} host modules syntax-checked via node --check (parallel)`)
}
