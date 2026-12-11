// Single-process MCP adapter syntax + local-resolution gate. Under Bun, one
// `Bun.build` bundles every src module in memory (write:false), so a syntax
// error or a broken relative import in any module fails closed in one process
// instead of 21 serial cold `node --check` starts. Bare package imports stay
// external (packages:'external'); the adapter has no runtime dependencies, so
// this validates exactly the shipped source graph. Under Node, fall back to a
// bounded parallel `node --check` pool with identical ESM semantics.
import { readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const mcp = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function* modules(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* modules(full)
    else if (/\.(?:mjs|cjs|js)$/.test(entry.name) && !/\.test\./.test(entry.name)) yield full
  }
}

const files = []
for await (const file of modules(path.join(mcp, 'src'))) files.push(file)
files.sort()

if (typeof Bun !== 'undefined') {
  const result = await Bun.build({
    entrypoints: files,
    target: 'node',
    write: false,
    splitting: false,
    packages: 'external',
  })
  if (!result.success) {
    for (const log of result.logs) console.error(String(log))
    console.error('FAILED: MCP adapter bundle validation reported errors')
    process.exit(1)
  }
  console.log(`PASSED: ${files.length} MCP modules validated via Bun.build (syntax + local resolution)`)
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
        console.error(`[syntax] ${path.relative(mcp, file)}: ${result.stderr.trim()}`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker))
  if (failed) {
    console.error(`FAILED: ${failed} MCP module(s) with syntax errors`)
    process.exit(1)
  }
  console.log(`PASSED: ${files.length} MCP modules syntax-checked via node --check (parallel)`)
}
