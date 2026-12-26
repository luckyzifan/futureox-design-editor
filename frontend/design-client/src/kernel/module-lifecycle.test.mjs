import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { stripTypeScriptTypes } from 'node:module'
import { InitializationGate, compileKernelAssetStreaming, readKernelAsset } from './initialization.ts'
import { loadKernelResourcePair } from './kernel-resources.ts'

function deferred() {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
function fakeClock() {
  let now = 0, serial = 0
  const timers = new Map()
  return {
    now: () => now,
    schedule(fn, milliseconds) { const id = ++serial; timers.set(id, { fn, at: now + milliseconds }); return id },
    cancel(id) { timers.delete(id) },
    advance(milliseconds) { now += milliseconds; for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn() } },
  }
}
function replaceExactly(source, from, to) {
  assert.equal(source.split(from).length, 2, `Source shape changed: ${from}`)
  return source.replace(from, to)
}
function moduleBoundary(compile, read = async () => { throw new Error('unexpected resource download') }, hash = async () => new Uint8Array(32).buffer, install = async module => module, certifyOrStream = 'a'.repeat(64), maybeStream = async () => undefined) {
  const certify = typeof certifyOrStream === 'function' ? 'a'.repeat(64) : certifyOrStream
  const stream = typeof certifyOrStream === 'function' ? certifyOrStream : maybeStream
  // Strip the actual typed module rather than matching obsolete pre-capacity
  // import/signature text. The previous harness already drifted in the baseline.
  const source = stripTypeScriptTypes(readFileSync(new URL('./module.ts', import.meta.url), 'utf8'))
    .replace(/^import .*$/gm, '').replace(/^export /gm, '')
  assert.doesNotMatch(source, /new VectorEngine|load_font|render_|compile_gpu|initializePicking/)
  const clock = fakeClock(), admitted = [], installed = [], compiles = [], reads = []
  // Mirrors the real verifier's contract: only a module object whose digest is
  // the build-certified one is admissible.
  const admissibleSharedKernelModule = value => {
    if (!certify || !value || typeof value !== 'object') return undefined
    const { module, wasmSha256, bundled } = value
    if (!module || typeof module !== 'object' || wasmSha256 !== certify) return undefined
    return Object.freeze({ module, wasmSha256, bundled: bundled === true })
  }
  const api = vm.runInNewContext(`${source}\n({ initializeKernelModule, validateKernelDocument, kernelModuleResourceIdentity, kernelModuleShareDescriptor, offerKernelModuleShare })`, {
    InitializationGate: class extends InitializationGate { constructor() { super(30, clock) } },
    WebAssembly: { compile: async input => { compiles.push(input); return compile(input) } },
    readKernelAsset: (...args) => { reads.push(args); return read(...args) },
    compileKernelAssetStreaming: stream,
    documentCapacity: () => ({ memoryBytes: 1024 * 1024 }), pinDocumentCapacity() {}, configure_document_capacity() {},
    crypto: hash === null ? undefined : { subtle: { digest: (_algorithm, bytes) => hash(bytes) } },
    initKernel: async ({ module_or_path }) => { installed.push(module_or_path); return install(module_or_path) },
    validate_document_json: json => admitted.push(json),
    admissibleSharedKernelModule,
  })
  return { ...api, admitted, installed, compiles, reads, clock }
}

test('sync admission fails before readiness; concurrent initialization shares one CPU compilation', async () => {
  const loading = deferred(), entered = deferred(), inputs = []
  const api = moduleBoundary(bytes => { inputs.push(bytes); entered.resolve(); return loading.promise })
  assert.throws(() => api.validateKernelDocument('{}'), /文档校验内核尚未就绪/)
  const wasm = new Uint8Array([0]), first = api.initializeKernelModule(wasm)
  assert.equal(api.initializeKernelModule(), first)
  await entered.promise
  assert.throws(() => api.validateKernelDocument('{}'), /文档校验内核尚未就绪/)
  assert.equal(inputs.length, 1)
  assert.notEqual(inputs[0], wasm)
  assert.equal(Object.prototype.toString.call(inputs[0]), '[object ArrayBuffer]')
  wasm[0] = 7
  assert.deepEqual([...new Uint8Array(inputs[0])], [0])
  loading.resolve('compiled'); await first
  api.validateKernelDocument('{"snapshot":1}')
  assert.deepEqual(api.installed, ['compiled'])
  assert.deepEqual(api.admitted, ['{"snapshot":1}'])
})

test('failed compilation admits nothing and an explicit retry recovers', async () => {
  let attempts = 0
  const failure = new Error('invalid module')
  const api = moduleBoundary(async () => { if (++attempts === 1) throw failure; return 'valid' })
  await assert.rejects(api.initializeKernelModule(new Uint8Array([0])), error => error === failure)
  assert.throws(() => api.validateKernelDocument('{}'), /文档校验内核尚未就绪/)
  await api.initializeKernelModule(new Uint8Array([0]))
  api.validateKernelDocument('{}')
  assert.equal(attempts, 2)
  assert.deepEqual(api.installed, ['valid'])
})

for (const lateFailure of [false, true]) {
  test(`a timed-out compile cannot publish or reset a newer attempt (${lateFailure ? 'late failure' : 'late success'})`, async () => {
    const a = deferred(), b = deferred(), enteredA = deferred(), enteredB = deferred()
    let calls = 0
    const api = moduleBoundary(() => { if (++calls === 1) { enteredA.resolve(); return a.promise }; enteredB.resolve(); return b.promise })
    const first = api.initializeKernelModule(new Uint8Array([0])); await enteredA.promise
    api.clock.advance(31)
    await assert.rejects(first, /初始化超时/)
    const next = api.initializeKernelModule(new Uint8Array([1])); await enteredB.promise
    if (lateFailure) a.reject(new Error('late invalid module'))
    else a.resolve('obsolete module')
    await a.promise.catch(() => {}); await Promise.resolve()
    assert.deepEqual(api.installed, [])
    assert.equal(api.initializeKernelModule(), next)
    b.resolve('current module'); await next
    assert.deepEqual(api.installed, ['current module'])
  })
}

test('a hung module download times out and aborts its owned fetch signal', async () => {
  const entered = deferred(); let signal
  const api = moduleBoundary(async () => 'unused', (_path, _limit, value) => { signal = value; entered.resolve(); return new Promise(() => {}) })
  const loading = api.initializeKernelModule(); await entered.promise
  api.clock.advance(31)
  await assert.rejects(loading, /初始化超时/)
  assert.equal(signal.aborted, true)
  assert.deepEqual(api.installed, [])
})

test('streaming compilation publishes the streamed identity hash without a buffered download', async () => {
  const reads = []
  const api = moduleBoundary(
    async () => { throw new Error('unexpected buffered compile') },
    async (...args) => { reads.push(args); throw new Error('unexpected buffered download') },
    async () => new Uint8Array(32).buffer,
    async module => module,
    async (path, limit, signal, sha256) => {
      assert.equal(path, '/kernel/design_kernel_bg.wasm')
      assert.equal(limit, 64 * 1024 * 1024)
      assert.equal(typeof signal.aborted, 'boolean')
      assert.equal(typeof sha256, 'function')
      return { module: 'streamed-module', wasmSha256: 'ab'.repeat(32) }
    },
  )
  await api.initializeKernelModule()
  assert.deepEqual(reads, [])
  assert.deepEqual(api.installed, ['streamed-module'])
  const identity = api.kernelModuleResourceIdentity()
  assert.equal(identity.wasmSha256, 'ab'.repeat(32))
  assert.equal(identity.bundled, true)
  api.validateKernelDocument('{}')
})

test('an unavailable streaming path falls back to the buffered compile+hash download', async () => {
  const reads = []
  const api = moduleBoundary(
    async bytes => `compiled:${new Uint8Array(bytes)[0]}`,
    async (...args) => { reads.push(args); return new Uint8Array([9]) },
    async () => new Uint8Array(32).fill(9).buffer,
  )
  await api.initializeKernelModule()
  assert.equal(reads.length, 1)
  assert.deepEqual(api.installed, ['compiled:9'])
  assert.equal(api.kernelModuleResourceIdentity().wasmSha256, '09'.repeat(32))
})

test('caller-supplied bytes never take the streaming fetch path', async () => {
  const api = moduleBoundary(
    async bytes => new Uint8Array(bytes)[0],
    async () => { throw new Error('unexpected download') },
    async () => new Uint8Array(32).buffer,
    async module => module,
    async () => { throw new Error('unexpected streaming fetch') },
  )
  await api.initializeKernelModule(new Uint8Array([3]))
  assert.deepEqual(api.installed, [3])
  assert.equal(api.kernelModuleResourceIdentity().bundled, false)
})

test('streaming compile hashes the exact admitted bytes and keeps the fixed same-origin fetch contract', async () => {
  const previousFetch = globalThis.fetch
  const calls = []
  // Minimal valid WASM module (header + version), so the real compileStreaming
  // accepts the streamed response in Node as it does in Chromium.
  const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
  globalThis.fetch = async (path, options) => {
    calls.push({ path, options })
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(wasmBytes.slice(0, 4)); controller.enqueue(wasmBytes.slice(4)); controller.close()
    } }), { headers: { 'Content-Type': 'application/wasm', 'Content-Length': String(wasmBytes.byteLength) } })
  }
  try {
    const controller = new AbortController()
    const streamed = await compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', 64, controller.signal,
      async bytes => {
        assert.deepEqual([...bytes], [...wasmBytes])
        const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
        return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
      })
    assert.ok(streamed)
    assert.ok(streamed.module instanceof WebAssembly.Module)
    assert.match(streamed.wasmSha256, /^[0-9a-f]{64}$/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].options.mode, 'same-origin')
    assert.equal(calls[0].options.redirect, 'error')
    assert.equal(calls[0].options.signal, controller.signal)
  } finally { globalThis.fetch = previousFetch }
})

test('wrong MIME and failed streaming compile use the bytes from the same bounded fetch', async () => {
  const previousFetch = globalThis.fetch
  const previousCompileStreaming = WebAssembly.compileStreaming
  const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
  try {
    let calls = 0
    for (const mime of ['application/octet-stream', 'application/wasm']) {
      globalThis.fetch = async () => { calls++; return new Response(wasmBytes, { headers: { 'Content-Type': mime } }) }
      WebAssembly.compileStreaming = async () => { throw new Error('streaming unavailable') }
      const result = await compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', 64, new AbortController().signal,
        async bytes => { assert.deepEqual(bytes, wasmBytes); return 'x'.repeat(64) })
      assert.ok(result.module instanceof WebAssembly.Module)
      assert.equal(result.wasmSha256, 'x'.repeat(64))
    }
    assert.equal(calls, 2)
    WebAssembly.compileStreaming = undefined
    assert.equal(await compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', 64, new AbortController().signal, async () => 'x'.repeat(64)), undefined)
    assert.equal(calls, 2)
  } finally {
    globalThis.fetch = previousFetch
    WebAssembly.compileStreaming = previousCompileStreaming
  }
})

test('length hints cannot pad or truncate fallback compilation when streaming stops early', async () => {
  const original = globalThis.fetch
  const compileStreaming = WebAssembly.compileStreaming
  const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)
  try {
    for (const hint of ['4', '12', '8', 'unknown', undefined]) {
      let requests = 0
      globalThis.fetch = async () => {
        requests++
        const headers = { 'Content-Type': 'application/wasm' }
        if (hint) headers['Content-Length'] = hint
        return new Response(new ReadableStream({ start(controller) {
          controller.enqueue(wasm.slice(0, 4))
          controller.enqueue(new Uint8Array())
          controller.enqueue(wasm.slice(4))
          controller.close()
        } }), { headers })
      }
      let header
      WebAssembly.compileStreaming = async response => {
        const reader = response.body.getReader()
        header = (await reader.read()).value
        await reader.cancel()
        throw Error('compiler stopped after header')
      }
      const result = await compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', 64, new AbortController().signal,
        async bytes => {
          assert.deepEqual(bytes, wasm)
          assert.equal(bytes.buffer.byteLength, wasm.length)
          return 'admitted'
        })
      assert.ok(result.module instanceof WebAssembly.Module)
      assert.deepEqual(header, wasm.slice(0, 4))
      assert.equal(result.wasmSha256, 'admitted')
      assert.equal(requests, 1)
    }
  } finally {
    globalThis.fetch = original
    WebAssembly.compileStreaming = compileStreaming
  }
})

test('an aborted Wasm read cancels its source without publishing an identity', async () => {
  const original = globalThis.fetch
  const abort = new AbortController()
  let hashed = false, cancelled = false
  try {
    globalThis.fetch = async () => new Response(new ReadableStream({
      pull(controller) {
        controller.enqueue(Uint8Array.of(0, 97, 115, 109))
        abort.abort()
      },
      cancel() { cancelled = true },
    }), { headers: { 'Content-Type': 'application/wasm', 'Content-Length': '8' } })
    await assert.rejects(compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', 64, abort.signal,
      async () => { hashed = true }), /取消/)
    assert.equal(cancelled, true)
    assert.equal(hashed, false)
  } finally { globalThis.fetch = original }
})

test('streaming HTTP and byte-limit failures keep the canonical bounded errors', async () => {
  const previousFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('missing', { status: 404 })
    await assert.rejects(compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', 64, new AbortController().signal, async () => undefined), /HTTP 404/)
    globalThis.fetch = async () => new Response(new Uint8Array(8), { headers: { 'Content-Type': 'application/wasm', 'Content-Length': '65' } })
    await assert.rejects(compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', 64, new AbortController().signal, async () => undefined), /大小限制/)
    // The first request must reject an oversized actual body even when a
    // later request for the same URL could return a different asset.
    globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(40)); controller.enqueue(new Uint8Array(40)); controller.close()
    } }), { headers: { 'Content-Type': 'application/wasm', 'Content-Length': '1' } })
    await assert.rejects(compileKernelAssetStreaming('/kernel/design_kernel_bg.wasm', 64, new AbortController().signal, async () => undefined), /大小限制/)
    await assert.rejects(readKernelAsset('/kernel/design_kernel_bg.wasm', 64, new AbortController().signal), /大小限制/)
  } finally { globalThis.fetch = previousFetch }
})

test('fixed same-origin asset reading enforces actual streamed bytes, not a small Content-Length claim', async () => {
  const previous = globalThis.fetch, calls = []
  globalThis.fetch = async (path, options) => {
    calls.push({ path, options })
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3])); controller.enqueue(new Uint8Array([4, 5, 6])); controller.close()
    } }), { headers: { 'Content-Length': '1' } })
  }
  try {
    const controller = new AbortController()
    await assert.rejects(readKernelAsset('/kernel/design_kernel_bg.wasm', 4, controller.signal), /大小限制/)
    assert.equal(calls[0].path, '/kernel/design_kernel_bg.wasm')
    assert.equal(calls[0].options.mode, 'same-origin')
    assert.equal(calls[0].options.redirect, 'error')
    assert.equal(calls[0].options.signal, controller.signal)
  } finally { globalThis.fetch = previous }
})

test('font initialization timeout and late completion cannot replace a newer initialized engine', async () => {
  const source = readFileSync(new URL('./picking.ts', import.meta.url), 'utf8')
  const header = 'export function initializePicking(resources?: { wasm: Uint8Array; font: Uint8Array }) {'
  assert.equal(source.split(header).length, 2)
  const end = '\n/** All file-opening paths share'
  assert.equal(source.split(end).length, 2)
  const callback = stripTypeScriptTypes(source.slice(source.indexOf(header), source.indexOf(end))).replaceAll('export function', 'function')
  const clock = fakeClock(), a = deferred(), b = deferred(), enteredA = deferred(), enteredB = deferred(), engines = []
  let requests = 0
  const context = vm.createContext({
    InitializationGate: class extends InitializationGate { constructor() { super(30, clock) } },
    initialization: new InitializationGate(30, clock), ready: false, layoutEngine: undefined,
    initializeKernelModule: async () => {}, loadKernelResourcePair,
    kernelResourceSha256: async () => 'c'.repeat(64),
    kernelModuleResourceIdentity: () => ({ wasmSha256: 'b'.repeat(64), bundled: true }),
    preparationResources: undefined, geometryEpoch: {},
    readKernelAsset: () => { if (++requests === 1) { enteredA.resolve(); return a.promise }; enteredB.resolve(); return b.promise },
    VectorEngine: class { constructor() { engines.push(this) }; load_font(bytes) { this.bytes = bytes }; free() { this.freed = true } },
  })
  const initialize = vm.runInContext(`${callback}\nensureKernelLayoutEngine`, context)
  const first = initialize(); await Promise.race([enteredA.promise, first.then(() => { throw new Error('initialization returned before font request') })])
  clock.advance(31); await assert.rejects(first, /初始化超时/)
  const next = initialize(); await Promise.race([enteredB.promise, next.then(() => { throw new Error('retry returned before font request') })])
  a.resolve(new Uint8Array([1])); await a.promise; await Promise.resolve()
  assert.equal(engines.length, 0)
  b.resolve(new Uint8Array([2])); await next
  assert.equal(engines.length, 1)
  assert.equal(context.layoutEngine, engines[0])
  assert.equal(context.layoutEngine.bytes[0], 2)
  assert.equal(context.ready, true)
})

test('the committed publication remains successful when the clock crosses the deadline before promise propagation', async () => {
  const clock = fakeClock(), gate = new InitializationGate(30, clock)
  let ready = false
  const result = gate.run(async lease => {
    lease.commit(() => { ready = true })
    clock.advance(31)
  })
  await result
  assert.equal(ready, true)
  assert.equal(gate.run(async () => { throw new Error('must reuse committed result') }), result)
})


test('late hash after timeout cannot publish over a newer successful module identity', async () => {
  const a = deferred(), b = deferred(), enteredA = deferred(), enteredB = deferred(); let calls = 0
  const api = moduleBoundary(async bytes => new Uint8Array(bytes)[0], undefined,
    () => { if (++calls === 1) { enteredA.resolve(); return a.promise }; enteredB.resolve(); return b.promise })
  const first = api.initializeKernelModule(new Uint8Array([1])); await enteredA.promise
  api.clock.advance(31); await assert.rejects(first, /初始化超时/)
  assert.equal(api.kernelModuleResourceIdentity(), undefined); assert.deepEqual(api.installed, [])
  const second = api.initializeKernelModule(new Uint8Array([2])); await enteredB.promise
  b.resolve(new Uint8Array(32).fill(2).buffer); await second
  const current = api.kernelModuleResourceIdentity()
  assert.equal(current.wasmSha256, '02'.repeat(32)); assert.equal(current.bundled, false)
  assert.equal(Object.isFrozen(current), true)
  a.resolve(new Uint8Array(32).fill(1).buffer); await Promise.resolve(); await Promise.resolve()
  assert.equal(api.kernelModuleResourceIdentity(), current); assert.deepEqual(api.installed, [2])
})

test('generated initializer timeout and late singleton publication cannot certify retry bytes', async () => {
  const a = deferred(), enteredA = deferred(); let calls = 0, singleton
  const api = moduleBoundary(async bytes => new Uint8Array(bytes)[0], undefined,
    async bytes => new Uint8Array(32).fill(bytes[0]).buffer,
    async module => {
      if (++calls === 1) { enteredA.resolve(); await a.promise }
      if (singleton === undefined) singleton = module
      return singleton
    })
  const first = api.initializeKernelModule(new Uint8Array([1])); await enteredA.promise
  api.clock.advance(31); await assert.rejects(first, /初始化超时/)
  // The old generated initializer publishes after its caller has timed out.
  a.resolve(); await Promise.resolve(); await Promise.resolve()
  await api.initializeKernelModule(new Uint8Array([2]))
  assert.equal(singleton, 1)
  api.validateKernelDocument('{}')
  assert.equal(api.kernelModuleResourceIdentity(), undefined)
})

test('generated initializer failure conservatively disables identity after a successful retry', async () => {
  let calls = 0
  const api = moduleBoundary(async () => 'compiled', undefined, undefined,
    async module => { if (++calls === 1) throw new Error('installation failure'); return module })
  await assert.rejects(api.initializeKernelModule(new Uint8Array([1])), /installation failure/)
  await api.initializeKernelModule(new Uint8Array([2]))
  api.validateKernelDocument('{}')
  assert.equal(api.kernelModuleResourceIdentity(), undefined)
})

for (const hash of [null, async () => { throw new Error('WebCrypto unavailable') }]) {
  test(`ordinary module initialization survives ${hash === null ? 'absent' : 'failed'} WebCrypto without fabricating identity`, async () => {
    const api = moduleBoundary(async () => 'module', undefined, hash)
    await api.initializeKernelModule(new Uint8Array([1]))
    api.validateKernelDocument('{}')
    assert.equal(api.kernelModuleResourceIdentity(), undefined)
  })
}

function pickingHashBoundary(hash) {
  const source = readFileSync(new URL('./picking.ts', import.meta.url), 'utf8')
  const start = source.indexOf('export function initializePicking(')
  const end = source.indexOf('\n/** All file-opening paths share', start)
  const callback = stripTypeScriptTypes(source.slice(start, end)).replaceAll('export function', 'function')
  const clock = fakeClock(), engines = []
  const context = vm.createContext({
    InitializationGate: class extends InitializationGate { constructor() { super(30, clock) } },
    initialization: new InitializationGate(30, clock), ready: false, layoutEngine: undefined,
    preparationResources: undefined, geometryEpoch: {},
    initializeKernelModule: async () => {}, loadKernelResourcePair,
    rememberInjectedKernelFont: () => {},
    kernelResourceSha256: hash, kernelModuleResourceIdentity: () => ({ wasmSha256: 'b'.repeat(64), bundled: true }),
    readKernelAsset: async () => new Uint8Array([1]),
    VectorEngine: class { constructor() { engines.push(this) }; load_font(bytes) { this.bytes = bytes }; free() { this.freed = true } },
  })
  const initialize = vm.runInContext(`${callback}\nensureKernelLayoutEngine`, context)
  return { initialize, context, engines, clock }
}

test('font hash timeout creates no engine and a late old hash cannot replace new resources or epoch', async () => {
  const a = deferred(), b = deferred(), enteredA = deferred(), enteredB = deferred(); let calls = 0
  const api = pickingHashBoundary(() => { if (++calls === 1) { enteredA.resolve(); return a.promise }; enteredB.resolve(); return b.promise })
  const originalEpoch = api.context.geometryEpoch
  const first = api.initialize(); await enteredA.promise
  api.clock.advance(31); await assert.rejects(first, /初始化超时/)
  assert.equal(api.engines.length, 0); assert.equal(api.context.preparationResources, undefined)
  assert.equal(api.context.geometryEpoch, originalEpoch)
  const second = api.initialize(); await enteredB.promise
  b.resolve('d'.repeat(64)); await second
  const resources = api.context.preparationResources, epoch = api.context.geometryEpoch
  assert.equal(resources.fontSha256, 'd'.repeat(64)); assert.equal(Object.isFrozen(resources), true)
  a.resolve('c'.repeat(64)); await Promise.resolve(); await Promise.resolve()
  assert.equal(api.context.preparationResources, resources); assert.equal(api.context.geometryEpoch, epoch)
  assert.equal(api.engines.length, 1)
})

test('custom font resources never claim the bundled preparation environment', async () => {
  const api = pickingHashBoundary(async () => 'c'.repeat(64))
  await api.initialize({ wasm: new Uint8Array([2]), font: new Uint8Array([3]) })
  assert.equal(api.context.preparationResources.bundled, false)
  const resources = api.context.preparationResources
  await api.initialize({ wasm: new Uint8Array([4]), font: new Uint8Array([5]) })
  assert.equal(api.context.preparationResources, resources)
  assert.equal(api.engines.length, 1)
  assert.equal(api.context.layoutEngine.bytes[0], 3)
})

test('a certified module is adopted without fetching or compiling bytes', async () => {
  const api = moduleBoundary(
    () => { throw new Error('adoption must not compile') },
    async () => { throw new Error('adoption must not fetch') },
  )
  const module = { compiled: true }
  await api.initializeKernelModule(undefined, undefined, { module, wasmSha256: 'a'.repeat(64), bundled: true })
  api.validateKernelDocument('{}')
  assert.deepEqual(api.installed, [module])
  assert.equal(api.compiles.length, 0)
  assert.equal(api.reads.length, 0)
  const identity = api.kernelModuleResourceIdentity()
  assert.equal(identity.wasmSha256, 'a'.repeat(64))
  assert.equal(identity.bundled, true)
  const share = api.kernelModuleShareDescriptor()
  assert.equal(share.module, module)
  assert.equal(share.wasmSha256, identity.wasmSha256)
  assert.equal(Object.isFrozen(share), true)
})

for (const rejection of [
  { module: {}, wasmSha256: 'b'.repeat(64), bundled: true },
  { module: {}, wasmSha256: 'a'.repeat(64), bundled: true, note: 'provider still decides' },
]) {
  test(`unproven adoption payloads take the ordinary byte path (${rejection.wasmSha256 === 'a'.repeat(64) ? 'stale build anchor' : 'identity mismatch'})`, async () => {
    // A verifier that certifies nothing models a dev/unpackaged realm; a
    // mismatched digest models a module from another build.
    const api = moduleBoundary(async bytes => `compiled:${new Uint8Array(bytes)[0]}`, async () => new Uint8Array([7]), undefined, async module => module,
      rejection.wasmSha256 === 'a'.repeat(64) ? null : 'a'.repeat(64))
    await api.initializeKernelModule(undefined, undefined, rejection)
    assert.equal(api.reads.length, 1)
    assert.equal(api.compiles.length, 1)
    assert.deepEqual(api.installed, ['compiled:7'])
    assert.equal(api.kernelModuleResourceIdentity().bundled, true)
  })
}

test('an offered certified module is adopted by ordinary initialization', async () => {
  const api = moduleBoundary(
    () => { throw new Error('adoption must not compile') },
    async () => { throw new Error('adoption must not fetch') },
  )
  const module = { compiled: true }
  assert.equal(api.offerKernelModuleShare({ module, wasmSha256: 'a'.repeat(64), bundled: true }), true)
  assert.equal(api.offerKernelModuleShare({ module, wasmSha256: 'b'.repeat(64), bundled: true }), false)
  await api.initializeKernelModule()
  assert.deepEqual(api.installed, [module])
  assert.equal(api.kernelModuleResourceIdentity().bundled, true)
})

test('an offer arriving after readiness is ignored, never re-published', async () => {
  const api = moduleBoundary(async () => 'compiled')
  await api.initializeKernelModule(new Uint8Array([1]))
  assert.equal(api.offerKernelModuleShare({ module: {}, wasmSha256: 'a'.repeat(64), bundled: true }), false)
  const identity = api.kernelModuleResourceIdentity()
  assert.equal(identity.bundled, false)
})

test('caller bytes outrank an offered module and adoptions preserve bundled=false', async () => {
  const api = moduleBoundary(async () => 'compiled', undefined, undefined, async module => module)
  api.offerKernelModuleShare({ module: { compiled: true }, wasmSha256: 'a'.repeat(64), bundled: true })
  await api.initializeKernelModule(new Uint8Array([3]))
  assert.deepEqual(api.installed, ['compiled'])
  assert.equal(api.kernelModuleResourceIdentity().bundled, false)
})

test('a timed-out adoption cannot certify a retry and drops the pending module', async () => {
  const a = deferred(), entered = deferred(); let installs = 0
  const api = moduleBoundary(async () => 'compiled', undefined, undefined, async module => {
    if (++installs === 1) { entered.resolve(); await a.promise }
    return module
  })
  const adopted = { module: { compiled: true }, wasmSha256: 'a'.repeat(64), bundled: true }
  const first = api.initializeKernelModule(undefined, undefined, adopted); await entered.promise
  api.clock.advance(31)
  await assert.rejects(first, /初始化超时/)
  // The generated initializer may still publish the timed-out module later.
  a.resolve(); await Promise.resolve(); await Promise.resolve()
  await api.initializeKernelModule(new Uint8Array([2]))
  api.validateKernelDocument('{}')
  assert.equal(api.kernelModuleResourceIdentity(), undefined)
})

test('a failed adoption install drops the offer so the retry uses bytes', async () => {
  let installs = 0
  const api = moduleBoundary(async () => 'compiled', async () => new Uint8Array([5]), undefined, async () => {
    if (++installs === 1) throw new Error('install failed')
    return 'installed'
  })
  const module = { compiled: true }
  api.offerKernelModuleShare({ module, wasmSha256: 'a'.repeat(64), bundled: true })
  await assert.rejects(api.initializeKernelModule(), /install failed/)
  await api.initializeKernelModule()
  // The failed adoption reached the initializer once; the retry used bytes.
  assert.deepEqual(api.installed, [module, 'compiled'])
  assert.equal(api.compiles.length, 1)
  assert.equal(api.kernelModuleResourceIdentity(), undefined)
})

test('default readiness commits on the module alone; the font and engine arrive on first ensure', async () => {
  let fontRequests = 0
  const source = readFileSync(new URL('./picking.ts', import.meta.url), 'utf8')
  const start = source.indexOf('export function initializePicking(')
  const end = source.indexOf('\n/** All file-opening paths share', start)
  const callback = stripTypeScriptTypes(source.slice(start, end)).replaceAll('export function', 'function')
  const clock = fakeClock(), engines = []
  const context = vm.createContext({
    InitializationGate: class extends InitializationGate { constructor() { super(30, clock) } },
    initialization: new InitializationGate(30, clock), ready: false, layoutEngine: undefined,
    initializeKernelModule: async () => {}, loadKernelResourcePair,
    kernelResourceSha256: async () => 'c'.repeat(64),
    kernelModuleResourceIdentity: () => ({ wasmSha256: 'b'.repeat(64), bundled: true }),
    preparationResources: undefined, geometryEpoch: {},
    readKernelAsset: () => { fontRequests++; return Promise.resolve(new Uint8Array([1])) },
    VectorEngine: class { constructor() { engines.push(this) }; load_font(bytes) { this.bytes = bytes }; free() { this.freed = true } },
  })
  const api = vm.runInContext(`${callback}\n({ initializePicking, ensureKernelLayoutEngine })`, context)
  // Startup readiness no longer downloads the 17.7MB font nor builds an engine.
  await api.initializePicking()
  assert.equal(context.ready, true)
  assert.equal(fontRequests, 0)
  assert.equal(context.layoutEngine, undefined)
  assert.equal(context.preparationResources, undefined)
  // First engine need fetches the font once and publishes the proven resources.
  await api.ensureKernelLayoutEngine()
  assert.equal(fontRequests, 1)
  assert.equal(engines.length, 1)
  assert.equal(context.layoutEngine, engines[0])
  assert.equal(context.layoutEngine.bytes[0], 1)
  assert.equal(context.preparationResources.fontSha256, 'c'.repeat(64))
  // Repeated ensure reuses the committed gate without a second font read.
  await api.ensureKernelLayoutEngine()
  assert.equal(fontRequests, 1)
  assert.equal(engines.length, 1)
})
