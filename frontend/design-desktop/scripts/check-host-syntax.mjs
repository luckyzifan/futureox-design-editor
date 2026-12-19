// Single-process host syntax gate. Under Bun, Bun.Transpiler validates every
// host module in one process (no 22 serial cold Node starts). Under Node, one
// V8 parser helper validates every module in one process, falling back to a
// bounded parallel `node --check` pool when VM modules are unavailable.
// A syntax error in any module fails closed with a non-zero exit.
import { readdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import vm from 'node:vm'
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

async function hostFiles() {
  const files = []
  for (const sub of ['src', 'scripts']) {
    for await (const file of modules(path.join(desktop, sub))) files.push(file)
  }
  files.sort()
  return files
}

// Child process helper. V8's module parser matches `node --check` semantics,
// including top-level await and import/export grammar; .cjs files are wrapped
// like Node's CommonJS loader (BOM and hashbang stripped before wrapping).
function checkWorker() {
  let failed = 0
  try {
    const files = JSON.parse(readFileSync(0, 'utf8'))
    if (!Array.isArray(files)) throw new TypeError('Expected a module file list')
    for (const file of files) {
      if (typeof file !== 'string') throw new TypeError('Expected module file paths')
      try {
        const source = readFileSync(file, 'utf8')
        if (file.endsWith('.cjs')) {
          let code = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
          if (code.startsWith('#!')) code = code.replace(/^#![^\r\n]*/, '')
          new vm.Script(`(function (exports, require, module, __filename, __dirname) {${code}\n})`, { filename: file })
        } else {
          new vm.SourceTextModule(source, { identifier: file })
        }
      } catch (error) {
        failed += 1
        console.error(`[syntax] ${path.relative(desktop, file).split(path.sep).join('/')}: ${error?.message ?? error}`)
      }
    }
  } catch (error) {
    console.error(`[host-check-worker] ${error?.stack ?? error}`)
    process.exitCode = 2
    return
  }
  if (failed) process.exitCode = 1
}

async function checkWithNodePool(files) {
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
        console.error(`[syntax] ${path.relative(desktop, file).split(path.sep).join('/')}: ${result.stderr.trim()}`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker))
  if (failed) {
    console.error(`FAILED: ${failed} host module(s) with syntax errors`)
    process.exitCode = 1
    return
  }
  console.log(`PASSED: ${files.length} host modules syntax-checked via node --check (parallel)`)
}

async function checkWithNodeWorker(files) {
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      '--no-warnings',
      '--experimental-vm-modules',
      fileURLToPath(import.meta.url),
      '--worker',
    ], { stdio: ['pipe', 'ignore', 'pipe'] })
    const chunks = []
    child.stderr.on('data', chunk => chunks.push(chunk))
    child.on('error', reject)
    child.on('close', code => resolve({ code, stderr: Buffer.concat(chunks).toString('utf8') }))
    child.stdin.end(JSON.stringify(files))
  }).catch(() => null)
  if (!result || result.code === 2 || (result.code !== 0 && !result.stderr.includes('[syntax] '))) {
    await checkWithNodePool(files)
    return
  }
  if (result.code !== 0) {
    const failed = result.stderr.match(/^\[syntax\] /gm)?.length ?? 1
    process.stderr.write(result.stderr)
    console.error(`FAILED: ${failed} host module(s) with syntax errors`)
    process.exitCode = 1
    return
  }
  console.log(`PASSED: ${files.length} host modules syntax-checked via Node VM (single process)`)
}

async function main() {
  if (process.argv[2] === '--worker') {
    checkWorker()
    return
  }
  const files = await hostFiles()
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
      process.exitCode = 1
      return
    }
    console.log(`PASSED: ${files.length} host modules validated via Bun.build (syntax + local resolution)`)
    return
  }
  if (process.allowedNodeEnvironmentFlags?.has('--experimental-vm-modules')) {
    await checkWithNodeWorker(files)
    return
  }
  await checkWithNodePool(files)
}

await main()
