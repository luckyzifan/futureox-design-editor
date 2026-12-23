import { expect, test, vi } from 'vitest'
import { loadKernelResourcePair, loadKernelResources } from './kernel-resources'
import { InitializationGate, readKernelAsset, type InitializationLease } from './initialization'

test('font download starts while WASM is unresolved, and boot waits for both', async () => {
  let complete!: () => void
  const wasm = new Promise<void>(resolve => complete = resolve)
  const fetchFont = vi.fn(async () => new Response(new Uint8Array([7, 9, 11])))
  let ready = false
  const boot = loadKernelResources(() => wasm, fetchFont).then(font => { ready = true; return font })
  expect(fetchFont).toHaveBeenCalledWith('/fonts/NotoSansSC.ttf')
  await Promise.resolve(); expect(ready).toBe(false)
  complete(); expect(await boot).toEqual(new Uint8Array([7, 9, 11]))
})

test('missing font or failed WASM remains a visible initialization failure', async () => {
  await expect(loadKernelResources(async () => {}, async () => new Response('', { status: 404 })))
    .rejects.toThrow('无法载入矢量字形字体')
  await expect(loadKernelResources(async () => { throw Error('bad wasm') }, async () => new Response('font')))
    .rejects.toThrow('bad wasm')
})

test('the desktop build loads public resources at the protocol root from worker chunks', async () => {
  const workerLocation = 'design-app://app/assets/render-worker.js'
  const fetchAsset = vi.fn(async (path: string) => {
    const url = new URL(path, workerLocation)
    return new Response(new Uint8Array([1]), {
      status: url.pathname.startsWith('/assets/') ? 404 : 200,
    })
  })
  vi.stubEnv('BASE_URL', './')
  vi.stubGlobal('fetch', fetchAsset)
  try {
    await readKernelAsset('/kernel/design_kernel_bg.wasm', 4, new AbortController().signal)
    await loadKernelResources(async () => {})
    expect(fetchAsset.mock.calls.map(([path]) => new URL(path, workerLocation).pathname)).toEqual([
      '/kernel/design_kernel_bg.wasm', '/fonts/NotoSansSC.ttf',
    ])
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

test('bounded picking-font reader overlaps WASM but publication waits for both', async () => {
  let completeWasm!: () => void, completeFont!: (font: Uint8Array) => void
  const wasm = new Promise<void>(resolve => completeWasm = resolve)
  const font = new Promise<Uint8Array>(resolve => completeFont = resolve)
  const loadFont = vi.fn(() => font), publish = vi.fn()
  const gate = new InitializationGate()
  const work = vi.fn(async (lease: InitializationLease) => {
    const bytes = await loadKernelResourcePair(() => wasm, loadFont)
    lease.assertCurrent()
    lease.commit(() => publish(bytes))
  })
  const first = gate.run(work), second = gate.run(work)
  await Promise.resolve()
  expect(loadFont).toHaveBeenCalledOnce()
  completeWasm()
  await Promise.resolve()
  expect(publish).not.toHaveBeenCalled()
  const bytes = new Uint8Array([3, 7, 11])
  completeFont(bytes)
  await Promise.all([first, second])
  expect(work).toHaveBeenCalledOnce()
  expect(publish).toHaveBeenCalledExactlyOnceWith(bytes)
})

test('failed bounded font read aborts its lease and cannot publish after WASM completes', async () => {
  let completeWasm!: () => void
  const wasm = new Promise<void>(resolve => completeWasm = resolve)
  const publish = vi.fn(), failure = Error('font byte limit exceeded')
  let signal: AbortSignal | undefined
  const gate = new InitializationGate()
  await expect(gate.run(async lease => {
    signal = lease.signal
    await loadKernelResourcePair(() => wasm, async () => { throw failure })
    lease.assertCurrent()
    lease.commit(publish)
  })).rejects.toBe(failure)
  expect(signal?.aborted).toBe(true)
  completeWasm()
  await Promise.resolve()
  expect(publish).not.toHaveBeenCalled()
})

test('preview pixel renders share one bundled default-font download and retry after failure', async () => {
  vi.resetModules()
  const { clearBundledKernelFontCache, loadBundledKernelFont, rememberInjectedKernelFont } =
    await import('./kernel-resources')
  let finish!: (response: Response) => void
  const fetchFont = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
  const first = loadBundledKernelFont(fetchFont)
  const second = loadBundledKernelFont(fetchFont)
  expect(first).toBe(second)
  expect(fetchFont).toHaveBeenCalledExactlyOnceWith('/fonts/NotoSansSC.ttf')
  finish(new Response(new Uint8Array([1, 2, 3])))
  expect(await first).toEqual(new Uint8Array([1, 2, 3]))

  clearBundledKernelFontCache()
  await expect(loadBundledKernelFont(async () => new Response('', { status: 404 })))
    .rejects.toThrow('无法载入矢量字形字体')
  const retry = vi.fn(async () => new Response(new Uint8Array([4, 5])))
  expect(await loadBundledKernelFont(retry)).toEqual(new Uint8Array([4, 5]))
  expect(retry).toHaveBeenCalledOnce()

  clearBundledKernelFontCache()
  const injected = new Uint8Array([9, 8])
  rememberInjectedKernelFont(injected)
  const unused = vi.fn(async () => new Response(new Uint8Array([7])))
  expect(await loadBundledKernelFont(unused)).toBe(injected)
  expect(unused).not.toHaveBeenCalled()
  rememberInjectedKernelFont(undefined)
})
