import { afterEach, expect, test } from 'vitest'
import { encodeAnimatedGif, encodeAnimatedPng, encodePngFromRgba, exportPngSequenceZip } from './animation-export'
import { encodeMotionExportSync, type MotionExportRequest } from './motion-export-codec'
import { encodeMotionExport } from './motion-export-client'

const savedWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
function setTestWorker(value: unknown) {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value })
}
afterEach(() => {
  if (savedWorker) Object.defineProperty(globalThis, 'Worker', savedWorker)
  else delete (globalThis as { Worker?: unknown }).Worker
})

function frames() {
  const a = new Uint8Array(2 * 2 * 4).fill(255)
  const b = new Uint8Array(2 * 2 * 4).fill(40)
  a[3] = 255; b[3] = 255
  return [encodePngFromRgba(a, 2, 2), encodePngFromRgba(b, 2, 2)]
}
const rgba = [{ rgba: new Uint8Array(2 * 2 * 4).fill(200), delayMs: 50 }]

test('shared motion codec keeps zip/gif/apng outputs bit-identical to direct encoders', () => {
  const pngFrames = frames()
  const zip = encodeMotionExportSync({ format: 'zip', name: 'clip', fps: 12, repeatOnce: true, pngFrames })
  expect(zip.mime).toBe('application/zip')
  expect(zip.bytes).toEqual(exportPngSequenceZip({ name: 'clip', fps: 12, frames: pngFrames }))
  const gif = encodeMotionExportSync({ format: 'gif', name: 'clip', fps: 12, repeatOnce: true, pngFrames, rgbaFrames: rgba })
  expect(gif.mime).toBe('image/gif')
  expect(gif.bytes).toEqual(encodeAnimatedGif({ width: 2, height: 2, frames: rgba, repeat: 1 }))
  const apng = encodeMotionExportSync({ format: 'apng', name: 'clip', fps: 12, repeatOnce: false, pngFrames, rgbaFrames: rgba })
  expect(apng.mime).toBe('image/apng')
  expect(apng.bytes).toEqual(encodeAnimatedPng({ width: 2, height: 2, frames: rgba, plays: 0 }))
})

test('motion export falls back to the exact sync encoder without Worker', async() => {
  setTestWorker(undefined)
  const pngFrames = frames()
  const result = await encodeMotionExport({ format: 'zip', name: 'clip', fps: 12, repeatOnce: false, pngFrames })
  expect(result.bytes).toEqual(exportPngSequenceZip({ name: 'clip', fps: 12, frames: pngFrames }))
})

test('motion export transfers frames to a worker and returns its encoded result', async() => {
  const requests: MotionExportRequest[] = []
  class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null
    onerror: ((event: any) => void) | null = null
    onmessageerror: (() => void) | null = null
    terminated = false
    constructor(_url: URL, _options: WorkerOptions) {}
    postMessage(request: MotionExportRequest) {
      requests.push(request)
      const result = encodeMotionExportSync(request)
      const bytes = result.bytes.byteOffset === 0 && result.bytes.byteLength === result.bytes.buffer.byteLength
        ? result.bytes : result.bytes.slice()
      queueMicrotask(() => this.onmessage?.({
        data: { protocol: 1, id: request.id, bytes: bytes.buffer, mime: result.mime, ext: result.ext },
      } as MessageEvent))
    }
    terminate() { this.terminated = true }
  }
  setTestWorker(FakeWorker)
  const pngFrames = frames()
  const result = await encodeMotionExport({ format: 'zip', name: 'clip', fps: 12, repeatOnce: false, pngFrames, rgbaFrames: rgba })
  expect(requests).toHaveLength(1)
  expect(requests[0]!.protocol).toBe(1)
  expect(requests[0]!.format).toBe('zip')
  expect(result.mime).toBe('application/zip')
  expect(result.bytes).toEqual(exportPngSequenceZip({ name: 'clip', fps: 12, frames: pngFrames }))
})
