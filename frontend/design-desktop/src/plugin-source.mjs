import * as nodeModule from 'node:module'
import { Script } from 'node:vm'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

export const PLUGIN_SOURCE_BYTES = 256 * 1024
// Successful compilations are memoized in a bounded LRU cache keyed by exact
// source text. Every entry counts both the source and compiled script as UTF-8
// bytes toward PLUGIN_SOURCE_CACHE_BYTES and the cache never exceeds
// PLUGIN_SOURCE_CACHE_ENTRIES entries. Cache hits return the immutable script
// string without spawning a worker; failures, oversized inputs, and compile
// errors are never cached, and uncached misses keep the single-worker BUSY
// rejection.
export const PLUGIN_SOURCE_CACHE_ENTRIES = 8
export const PLUGIN_SOURCE_CACHE_BYTES = 512 * 1024
const PURPOSE = 'futureox-plugin-typescript'
const compiledSources = new Map()
let compiledSourceBytes = 0

function cachedScript(source) {
  const entry = compiledSources.get(source)
  if (entry === undefined) return undefined
  compiledSources.delete(source)
  compiledSources.set(source, entry)
  return entry.script
}

function cacheScript(source, script) {
  const bytes = Buffer.byteLength(source, 'utf8') + Buffer.byteLength(script, 'utf8')
  if (bytes > PLUGIN_SOURCE_CACHE_BYTES) return
  const previous = compiledSources.get(source)
  if (previous !== undefined) {
    compiledSources.delete(source)
    compiledSourceBytes -= previous.bytes
  }
  compiledSources.set(source, { script, bytes })
  compiledSourceBytes += bytes
  while (compiledSources.size > PLUGIN_SOURCE_CACHE_ENTRIES || compiledSourceBytes > PLUGIN_SOURCE_CACHE_BYTES) {
    const oldest = compiledSources.keys().next()
    if (oldest.done) break
    const entry = compiledSources.get(oldest.value)
    compiledSources.delete(oldest.value)
    compiledSourceBytes -= entry.bytes
  }
}

function transformPluginSource(source) {
  try {
    return nodeModule.stripTypeScriptTypes(source, { mode: 'transform' })
  } catch (error) {
    // Standalone Node 26 only exposes strip mode. Use the same transformer
    // version as the pinned Electron runtime for the development host.
    if (error.code !== 'ERR_INVALID_ARG_VALUE') throw error
    const { transformSync } = nodeModule.createRequire(import.meta.url)('amaro')
    return transformSync(source, { mode: 'transform' }).code
  }
}

if (!isMainThread && workerData?.purpose === PURPOSE) {
  try {
    // Both APIs only parse source. The compiled program is executed by QuickJS
    // after the normal plugin launch, never by the worker or the Node VM.
    // Transform mode also lowers enums and namespaces. The result is syntax
    // checked as a classic script; imports, decorators, and JSX still fail here,
    // which keeps this a type stripper rather than a module bundler.
    const script = transformPluginSource(workerData.source)
    new Script(script, { filename: 'plugin-entry.js' })
    parentPort.postMessage({ script })
  } catch {
    parentPort.postMessage({ error: true })
  }
}

let compiling = false
export async function compilePluginTypeScript(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > PLUGIN_SOURCE_BYTES)
    throw Object.assign(new Error('Plugin TypeScript entry exceeds the source limit'), { code: 'PLUGIN_SOURCE_LIMIT' })
  const cached = cachedScript(source)
  if (cached !== undefined) return cached
  if (compiling) throw Object.assign(new Error('Another plugin source is being compiled'), { code: 'BUSY' })
  compiling = true
  let worker
  let timer
  let compiled
  const unsupported = () => Object.assign(new Error('TypeScript entry needs a built JavaScript bundle; JSX, runtime imports, decorators, and invalid syntax cannot be type-stripped'), { code: 'PLUGIN_SOURCE_UNSUPPORTED' })
  try {
    worker = new Worker(new URL(import.meta.url), {
      workerData: { purpose: PURPOSE, source },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
    })
    compiled = await new Promise((resolve, reject) => {
      worker.once('message', value => {
        if (typeof value?.script === 'string' && Buffer.byteLength(value.script, 'utf8') <= PLUGIN_SOURCE_BYTES) resolve(value.script)
        else reject(unsupported())
      })
      worker.once('error', () => reject(unsupported()))
      worker.once('exit', () => reject(unsupported()))
      timer = setTimeout(() => reject(unsupported()), 10_000)
    })
  } finally {
    clearTimeout(timer)
    await worker?.terminate()
    compiling = false
  }
  cacheScript(source, compiled)
  return compiled
}
