import { Worker as NodeWorker } from 'node:worker_threads'
import { expect, test } from 'vitest'
import { minifiedPreviewRgba8 } from './rgba8'
import { q12ModuleBytes } from './preview-q12-module'
import { resolvePreviewBytes } from './preview-q12'

test('shared WASM block cursor preserves all channel/alpha pairs including the final short block', async () => {
  const original = new Uint8Array(1048588)
  for (let i = 0; i < original.length; i += 4) {
    const v = (i >>> 2) & 255
    original.set([v, 255 - v, v ^ 85, i >>> 10], i)
  }
  const expected = minifiedPreviewRgba8(original.slice())
  const memory = new WebAssembly.Memory({ initial: 17, maximum: 257, shared: true })
  const module = new WebAssembly.Module(q12ModuleBytes)
  const pixels = new Uint8Array(memory.buffer, 64, original.length)
  pixels.set(original)
  Atomics.store(new Int32Array(memory.buffer), 0, 64)
  const run = () => new Promise<number>((resolve, reject) => {
    const worker = new NodeWorker(`
      const { parentPort, workerData: { module: program, memory, end } } = require('node:worker_threads')
      const wasm = new WebAssembly.Instance(program, { env: { memory } })
      parentPort.postMessage(wasm.exports.resolve(end))
    `, { eval: true, workerData: { module, memory, end: 64 + original.length } })
    worker.once('message', resolve)
    worker.once('error', reject)
  })
  const counts = await Promise.all([run(), run()])
  expect(counts[0] + counts[1]).toBe(original.length)
  expect(pixels.every((v, i) => v === expected[i])).toBe(true)
  const defaultBytes = await resolvePreviewBytes(original)
  expect(defaultBytes.every((v, i) => v === expected[i])).toBe(true)
})
