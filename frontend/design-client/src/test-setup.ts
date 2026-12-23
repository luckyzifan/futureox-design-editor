import { URL as FileURL } from 'node:url'
import { beforeAll } from 'vitest'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { initializePicking } from './kernel/picking'
import { initializeKernelModule } from './kernel/module'
import { VectorEngine } from './generated/design-kernel/design_kernel'

// cssstyle defines an own `constructor` with no value, which shadows the class.
// Chai's inspectClass then reads `undefined.name` and hides the assertion that
// was comparing a jsdom SVG node. Keep the class as the constructor value.
const defineProperties = Object.defineProperties
Object.defineProperties = function <T>(target: T, properties: PropertyDescriptorMap & ThisType<unknown>): T {
  const constructor = Object.getOwnPropertyDescriptor(properties, 'constructor')?.value as PropertyDescriptor | undefined
  if (properties && properties._values && constructor && !('value' in constructor) && !constructor.get && !constructor.set)
    properties = { ...properties, constructor: { ...constructor, value: (target as { constructor?: unknown }).constructor } }
  return defineProperties(target, properties)
}
type CachedTestKernel = Readonly<{
  module: WebAssembly.Module
  wasmSha256?: string
  font: Uint8Array
}>

const KERNEL_CACHE_SYMBOL = Symbol.for('futureox.vitest.kernelFixtureCache')

function loadCachedTestKernel(): Promise<CachedTestKernel> {
  const store = process as unknown as Record<symbol, Promise<CachedTestKernel> | undefined>
  let pending = store[KERNEL_CACHE_SYMBOL]
  if (!pending) {
    pending = (async () => {
      const [wasmBuf, fontBuf, warmFontBuf] = await Promise.all([
        readFile(new FileURL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
        readFile(new FileURL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
        readFile(new FileURL('../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url)),
      ])
      const wasm = new Uint8Array(wasmBuf)
      const wasmSha256 = process.env.FUTUREOX_EXPECT_KERNEL_SHA256
        ? createHash('sha256').update(wasm).digest('hex')
        : undefined
      const module = await WebAssembly.compile(wasm)
      // Warm V8's lazy WASM compilation of the font-loading path with the tiny
      // bundled face before the test suite loads the 17.7 MB CJK face. The
      // temporary engine owns no shared state and is freed immediately.
      await initializeKernelModule(module)
      const warmEngine = new VectorEngine()
      try {
        warmEngine.load_font(new Uint8Array(warmFontBuf))
      } finally {
        warmEngine.free()
      }
      return Object.freeze({ module, wasmSha256, font: new Uint8Array(fontBuf) })
    })().catch((error) => {
      delete store[KERNEL_CACHE_SYMBOL]
      throw error
    })
    store[KERNEL_CACHE_SYMBOL] = pending
  }
  return pending
}

beforeAll(async () => {
  const cached = await loadCachedTestKernel()
  const expected = process.env.FUTUREOX_EXPECT_KERNEL_SHA256
  if (expected && cached.wasmSha256 !== expected)
    throw new Error('Test kernel bytes do not match FUTUREOX_EXPECT_KERNEL_SHA256')
  await initializePicking({
    wasm: cached.module as unknown as Uint8Array,
    font: cached.font,
  })
})
