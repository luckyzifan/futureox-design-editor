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
const SCRIPT_PURPOSE = 'futureox-plugin-script'
const compiledSources = new Map()
let compiledSourceBytes = 0

function cacheKey(purpose, source) {
  return `${purpose}\0${source}`
}

function cachedScript(purpose, source) {
  const key = cacheKey(purpose, source)
  const entry = compiledSources.get(key)
  if (entry === undefined) return undefined
  compiledSources.delete(key)
  compiledSources.set(key, entry)
  return entry.script
}

function cacheScript(purpose, source, script) {
  const key = cacheKey(purpose, source)
  const bytes = Buffer.byteLength(source, 'utf8') + Buffer.byteLength(script, 'utf8')
  if (bytes > PLUGIN_SOURCE_CACHE_BYTES) return
  const previous = compiledSources.get(key)
  if (previous !== undefined) {
    compiledSources.delete(key)
    compiledSourceBytes -= previous.bytes
  }
  compiledSources.set(key, { script, bytes })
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

if (!isMainThread && (workerData?.purpose === PURPOSE || workerData?.purpose === SCRIPT_PURPOSE)) {
  try {
    // Both APIs only parse source. The compiled program is executed by QuickJS
    // after the normal plugin launch, never by the worker or the Node VM.
    // Transform mode also lowers enums and namespaces. The result is syntax
    // checked as a classic script; imports, decorators, and JSX still fail here,
    // which keeps this a type stripper rather than a module bundler.
    const script = workerData.purpose === SCRIPT_PURPOSE
      ? workerData.source
      : transformPluginSource(workerData.source)
    new Script(script, { filename: 'plugin-entry.js' })
    parentPort.postMessage({ script })
  } catch {
    parentPort.postMessage({ error: true })
  }
}

let compiling = false
async function compilePluginSource(source, purpose, { limitMessage, unsupportedMessage }) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > PLUGIN_SOURCE_BYTES)
    throw Object.assign(new Error(limitMessage), { code: 'PLUGIN_SOURCE_LIMIT' })
  const cached = cachedScript(purpose, source)
  if (cached !== undefined) return cached
  if (compiling) throw Object.assign(new Error('Another plugin source is being compiled'), { code: 'BUSY' })
  compiling = true
  let worker
  let timer
  let compiled
  const unsupported = () => Object.assign(new Error(unsupportedMessage), { code: 'PLUGIN_SOURCE_UNSUPPORTED' })
  try {
    worker = new Worker(new URL(import.meta.url), {
      workerData: { purpose, source },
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
  cacheScript(purpose, source, compiled)
  return compiled
}

export function compilePluginTypeScript(source) {
  return compilePluginSource(source, PURPOSE, {
    limitMessage: 'Plugin TypeScript entry exceeds the source limit',
    unsupportedMessage: 'TypeScript entry needs a built JavaScript bundle; JSX, runtime imports, decorators, and invalid syntax cannot be type-stripped',
  })
}

/** Syntax-check a plain JavaScript fallback source as a classic script without rewriting it. */
export function validatePluginJavaScript(source) {
  return compilePluginSource(source, SCRIPT_PURPOSE, {
    limitMessage: 'Plugin source entry exceeds the source limit',
    unsupportedMessage: 'Plugin source entry needs a built JavaScript bundle; JSX, runtime imports, decorators, and invalid syntax cannot be executed directly',
  })
}
