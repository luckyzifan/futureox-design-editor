import { URL as FileURL } from 'node:url'
import { beforeAll } from 'vitest'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { initializePicking } from './kernel/picking'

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
type CachedTestKernel = {
  module: WebAssembly.Module
  wasmSha256: string
  font: Uint8Array
  fontSha256: string
}
const CACHE_KEY = Symbol.for('futureox.vitestKernelCache')

async function loadTestKernel(): Promise<CachedTestKernel> {
  const host = globalThis as Record<symbol, Promise<CachedTestKernel> | undefined>
  if (!host[CACHE_KEY]) {
    host[CACHE_KEY] = (async () => {
      const [wasmBuf, fontBuf] = await Promise.all([
        readFile(new FileURL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
        readFile(new FileURL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
      ])
      const wasm = new Uint8Array(wasmBuf)
      const font = new Uint8Array(fontBuf)
      const wasmSha256 = createHash('sha256').update(wasm).digest('hex')
      const fontSha256 = createHash('sha256').update(font).digest('hex')
      const module = await WebAssembly.compile(wasm.buffer as ArrayBuffer)
      return { module, wasmSha256, font, fontSha256 }
    })()
  }
  return host[CACHE_KEY]!
}

beforeAll(async () => {
  const cached = await loadTestKernel()
  const expected = process.env.FUTUREOX_EXPECT_KERNEL_SHA256
  if (expected && cached.wasmSha256 !== expected)
    throw new Error('Test kernel bytes do not match FUTUREOX_EXPECT_KERNEL_SHA256')
  await initializePicking({
    wasm: { module: cached.module, wasmSha256: cached.wasmSha256 },
    font: cached.font,
    fontSha256: cached.fontSha256,
  })
})
