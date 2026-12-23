import { afterEach, expect, test, vi } from 'vitest'
import { encodeAnimatedGif, encodeAnimatedPng, encodePngFromRgba, exportPngSequenceZip } from './animation-export'
import { encodeMotionExportSync, type MotionExportRequest } from './motion-export-codec'
import { encodeMotionExport } from './motion-export-client'

const savedWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
const savedSelf = Object.getOwnPropertyDescriptor(globalThis, 'self')
function setTestWorker(value: unknown) {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value })
}
afterEach(() => {
  if (savedWorker) Object.defineProperty(globalThis, 'Worker', savedWorker)
  else delete (globalThis as { Worker?: unknown }).Worker
  if (savedSelf) Object.defineProperty(globalThis, 'self', savedSelf)
  else delete (globalThis as { self?: unknown }).self
  vi.useRealTimers()
})

const FPS = 12
const DELAY_MS = Math.max(10, Math.round(1000 / FPS))

function frames() {
  const a = new Uint8Array(2 * 2 * 4).fill(255)
  const b = new Uint8Array(2 * 2 * 4).fill(40)
  a[3] = 255; b[3] = 255
  return [encodePngFromRgba(a, 2, 2), encodePngFromRgba(b, 2, 2)]
}
function sampleFrames() {
  const a = new Uint8Array(2 * 2 * 4).fill(255)
  const b = new Uint8Array(2 * 2 * 4).fill(40)
  a[3] = 255; b[3] = 255
  return {
    pngs: [encodePngFromRgba(a, 2, 2), encodePngFromRgba(b, 2, 2)],
    rgba: [
      { rgba: a, delayMs: DELAY_MS },
      { rgba: b, delayMs: DELAY_MS },
    ],
  }
}
const rgba = [{ rgba: new Uint8Array(2 * 2 * 4).fill(200), delayMs: 50 }]

function installFakeWorker() {
  const requests: MotionExportRequest[] = []
  const transfers: ArrayBuffer[][] = []
  class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null
    onerror: ((event: any) => void) | null = null
    onmessageerror: (() => void) | null = null
    terminated = false
    constructor(_url: URL, _options: WorkerOptions) {}
    postMessage(request: MotionExportRequest, options?: { transfer?: ArrayBuffer[] }) {
      requests.push(request)
      transfers.push(options?.transfer ?? [])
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
  return { requests, transfers }
}

test('shared motion codec keeps zip/gif/apng outputs bit-identical to direct encoders', () => {
  const pngFrames = frames()
  const zip = encodeMotionExportSync({ format: 'zip', name: 'clip', fps: FPS, repeatOnce: true, pngFrames })
  expect(zip.mime).toBe('application/zip')
  expect(zip.bytes).toEqual(exportPngSequenceZip({ name: 'clip', fps: FPS, frames: pngFrames }))
  const gif = encodeMotionExportSync({ format: 'gif', name: 'clip', fps: FPS, repeatOnce: true, pngFrames, rgbaFrames: rgba })
  expect(gif.mime).toBe('image/gif')
  expect(gif.bytes).toEqual(encodeAnimatedGif({ width: 2, height: 2, frames: rgba, repeat: 1 }))
  const apng = encodeMotionExportSync({ format: 'apng', name: 'clip', fps: FPS, repeatOnce: false, pngFrames, rgbaFrames: rgba })
  expect(apng.mime).toBe('image/apng')
  expect(apng.bytes).toEqual(encodeAnimatedPng({ width: 2, height: 2, frames: rgba, plays: 0 }))
})

test('gif/apng bytes match with and without rgbaFrames and zip ignores rgbaFrames', () => {
  const { pngs, rgba: rgbaFrames } = sampleFrames()
  for (const format of ['gif', 'apng'] as const) {
    for (const repeatOnce of [true, false]) {
      const pngOnly = encodeMotionExportSync({ format, name: 'clip', fps: FPS, repeatOnce, pngFrames: pngs })
      const withRgba = encodeMotionExportSync({
        format, name: 'clip', fps: FPS, repeatOnce,
        pngFrames: [pngs[0] as Uint8Array], rgbaFrames,
      })
      const reference = format === 'gif'
        ? encodeAnimatedGif({ width: 2, height: 2, frames: rgbaFrames, repeat: repeatOnce ? 1 : 0 })
        : encodeAnimatedPng({ width: 2, height: 2, frames: rgbaFrames, plays: repeatOnce ? 1 : 0 })
      expect(pngOnly.bytes).toEqual(reference)
      expect(withRgba.bytes).toEqual(reference)
      expect(withRgba.bytes).toEqual(pngOnly.bytes)
    }
  }
  const zip = encodeMotionExportSync({
    format: 'zip', name: 'clip', fps: FPS, repeatOnce: false, pngFrames: pngs, rgbaFrames,
  })
  const referenceZip = exportPngSequenceZip({ name: 'clip', fps: FPS, frames: pngs })
  expect(zip.bytes).toEqual(referenceZip)
  expect(encodeMotionExportSync({ format: 'zip', name: 'clip', fps: FPS, repeatOnce: false, pngFrames: pngs }).bytes)
    .toEqual(referenceZip)
})

test('codec only reads the first PNG dimensions when rgbaFrames are provided', () => {
  const { pngs, rgba: rgbaFrames } = sampleFrames()
  const bogus = new Uint8Array([1, 2, 3])
  const valid = encodeMotionExportSync({
    format: 'apng', name: 'clip', fps: FPS, repeatOnce: true,
    pngFrames: [pngs[0] as Uint8Array], rgbaFrames,
  })
  const withLaterBogus = encodeMotionExportSync({
    format: 'apng', name: 'clip', fps: FPS, repeatOnce: true,
    pngFrames: [pngs[0] as Uint8Array, bogus], rgbaFrames,
  })
  expect(withLaterBogus.bytes).toEqual(valid.bytes)
  expect(() => encodeMotionExportSync({
    format: 'gif', name: 'clip', fps: FPS, repeatOnce: true,
    pngFrames: [bogus], rgbaFrames,
  })).toThrow('Invalid PNG signature')
  expect(() => encodeMotionExportSync({
    format: 'gif', name: 'clip', fps: FPS, repeatOnce: true,
    pngFrames: [pngs[0] as Uint8Array, bogus],
  })).toThrow('Invalid PNG signature')
})

test('owned codec requests clear consumed frame references', () => {
  const { pngs, rgba: rgbaFrames } = sampleFrames()
  const ownedPngs = [...pngs]
  const pngRequest = {
    format: 'gif' as const, name: 'clip', fps: FPS, repeatOnce: false, pngFrames: ownedPngs,
  }
  const expectedPng = encodeMotionExportSync({ ...pngRequest, pngFrames: [...pngs] })
  const pngResult = encodeMotionExportSync(pngRequest, { consume: true })
  expect(pngResult.bytes).toEqual(expectedPng.bytes)
  expect((ownedPngs as unknown[]).every(frame => frame === undefined)).toBe(true)

  const ownedRgba = rgbaFrames.map(frame => ({ ...frame }))
  const rgbaRequest = {
    format: 'apng' as const, name: 'clip', fps: FPS, repeatOnce: true,
    pngFrames: [...pngs], rgbaFrames: ownedRgba,
  }
  const expectedRgba = encodeMotionExportSync({
    format: 'apng', name: 'clip', fps: FPS, repeatOnce: true,
    pngFrames: [...pngs], rgbaFrames,
  })
  const rgbaResult = encodeMotionExportSync(rgbaRequest, { consume: true })
  expect(rgbaResult.bytes).toEqual(expectedRgba.bytes)
  expect((rgbaRequest.pngFrames as unknown[]).every(frame => frame === undefined)).toBe(true)
  expect((ownedRgba as unknown[]).every(frame => frame === undefined)).toBe(true)
})

test('motion export falls back to the exact sync encoder without Worker and keeps inputs intact', async() => {
  setTestWorker(undefined)
  const pngFrames = frames()
  const result = await encodeMotionExport({ format: 'zip', name: 'clip', fps: FPS, repeatOnce: false, pngFrames })
  expect(result.bytes).toEqual(exportPngSequenceZip({ name: 'clip', fps: FPS, frames: pngFrames }))

  const { pngs, rgba: rgbaFrames } = sampleFrames()
  const originalPngs = [...pngs]
  const originalRgba = [...rgbaFrames]
  const gif = await encodeMotionExport({
    format: 'gif', name: 'clip', fps: FPS, repeatOnce: true,
    pngFrames: pngs, rgbaFrames,
  })
  expect(gif.bytes).toEqual(encodeAnimatedGif({ width: 2, height: 2, frames: rgbaFrames, repeat: 1 }))
  expect(pngs).toEqual(originalPngs)
  expect(rgbaFrames).toEqual(originalRgba)
  expect(pngs[0]).toBe(originalPngs[0])
  expect(rgbaFrames[0]).toBe(originalRgba[0])
})

test('zip worker request excludes rgbaFrames and transfers only PNG buffers', async() => {
  const { requests, transfers } = installFakeWorker()
  const { pngs, rgba: rgbaFrames } = sampleFrames()
  const result = await encodeMotionExport({
    format: 'zip', name: 'clip', fps: FPS, repeatOnce: false, pngFrames: pngs, rgbaFrames,
  })
  expect(requests).toHaveLength(1)
  const request = requests[0] as MotionExportRequest
  expect(request.protocol).toBe(1)
  expect(request.format).toBe('zip')
  expect(request.rgbaFrames).toBeUndefined()
  expect(Object.prototype.hasOwnProperty.call(request, 'rgbaFrames')).toBe(false)
  expect(request.pngFrames).toHaveLength(pngs.length)
  const transferred = transfers[0] ?? []
  expect(transferred).toHaveLength(pngs.length)
  expect(new Set(transferred).size).toBe(transferred.length)
  for (const png of pngs) expect(transferred).toContain(png.buffer)
  for (const frame of rgbaFrames) expect(transferred).not.toContain(frame.rgba.buffer)
  expect(result.mime).toBe('application/zip')
  expect(result.bytes).toEqual(exportPngSequenceZip({ name: 'clip', fps: FPS, frames: pngs }))
})

test('gif/apng with rgbaFrames transfers only the first PNG and all RGBA frames', async() => {
  for (const format of ['gif', 'apng'] as const) {
    const { requests, transfers } = installFakeWorker()
    const { pngs, rgba: rgbaFrames } = sampleFrames()
    const result = await encodeMotionExport({
      format, name: 'clip', fps: FPS, repeatOnce: true, pngFrames: pngs, rgbaFrames,
    })
    const request = requests[0] as MotionExportRequest
    expect(request.pngFrames).toHaveLength(1)
    expect(request.pngFrames[0]).toEqual(pngs[0])
    expect(request.rgbaFrames).toHaveLength(rgbaFrames.length)
    expect(request.rgbaFrames?.[0]?.delayMs).toBe(rgbaFrames[0].delayMs)
    const transferred = transfers[0] ?? []
    expect(transferred).toHaveLength(1 + rgbaFrames.length)
    expect(new Set(transferred).size).toBe(transferred.length)
    expect(transferred).toContain((pngs[0] as Uint8Array).buffer)
    for (const frame of rgbaFrames) expect(transferred).toContain(frame.rgba.buffer)
    for (const png of pngs.slice(1)) expect(transferred).not.toContain(png.buffer)
    const reference = format === 'gif'
      ? encodeAnimatedGif({ width: 2, height: 2, frames: rgbaFrames, repeat: 1 })
      : encodeAnimatedPng({ width: 2, height: 2, frames: rgbaFrames, plays: 1 })
    expect(result.bytes).toEqual(reference)
    expect(result.mime).toBe(format === 'gif' ? 'image/gif' : 'image/apng')
    expect(result.ext).toBe(format === 'gif' ? '.gif' : '.png')
  }
})

test('gif/apng without rgbaFrames transfers all PNG frames', async() => {
  for (const format of ['gif', 'apng'] as const) {
    const { requests, transfers } = installFakeWorker()
    const { pngs, rgba: rgbaFrames } = sampleFrames()
    const result = await encodeMotionExport({
      format, name: 'clip', fps: FPS, repeatOnce: false, pngFrames: pngs,
    })
    const request = requests[0] as MotionExportRequest
    expect(request.pngFrames).toHaveLength(pngs.length)
    expect(request.rgbaFrames).toBeUndefined()
    const transferred = transfers[0] ?? []
    expect(transferred).toHaveLength(pngs.length)
    expect(new Set(transferred).size).toBe(transferred.length)
    for (const png of pngs) expect(transferred).toContain(png.buffer)
    const reference = format === 'gif'
      ? encodeAnimatedGif({ width: 2, height: 2, frames: rgbaFrames, repeat: 0 })
      : encodeAnimatedPng({ width: 2, height: 2, frames: rgbaFrames, plays: 0 })
    expect(result.bytes).toEqual(reference)
  }
})

test('motion export deduplicates shared transfer buffers', async() => {
  const { requests, transfers } = installFakeWorker()
  const { pngs } = sampleFrames()
  const shared = pngs[0] as Uint8Array
  const expected = encodeMotionExportSync({
    format: 'gif', name: 'clip', fps: FPS, repeatOnce: false, pngFrames: [shared, shared],
  })
  const result = await encodeMotionExport({
    format: 'gif', name: 'clip', fps: FPS, repeatOnce: false, pngFrames: [shared, shared],
  })
  expect(requests[0]?.pngFrames).toHaveLength(2)
  expect(transfers[0]).toEqual([shared.buffer])
  expect(result.bytes).toEqual(expected.bytes)
})

test('motion export client preserves worker error replies', async() => {
  class ErrorWorker {
    onmessage: ((event: MessageEvent) => void) | null = null
    onerror: ((event: any) => void) | null = null
    onmessageerror: (() => void) | null = null
    terminated = false
    constructor(_url: URL, _options: WorkerOptions) {}
    postMessage(request: MotionExportRequest) {
      queueMicrotask(() => this.onmessage?.({
        data: { protocol: 1, id: request.id, error: 'Invalid PNG signature' },
      } as MessageEvent))
    }
    terminate() { this.terminated = true }
  }
  setTestWorker(ErrorWorker)
  const pngFrames = frames()
  await expect(encodeMotionExport({
    format: 'gif', name: 'clip', fps: FPS, repeatOnce: false, pngFrames,
  })).rejects.toThrow('Invalid PNG signature')
})

test('motion export client preserves the worker timeout error', async() => {
  vi.useFakeTimers()
  let terminated = false
  class SilentWorker {
    onmessage: ((event: MessageEvent) => void) | null = null
    onerror: ((event: any) => void) | null = null
    onmessageerror: (() => void) | null = null
    constructor(_url: URL, _options: WorkerOptions) {}
    postMessage() {}
    terminate() { terminated = true }
  }
  setTestWorker(SilentWorker)
  const pending = encodeMotionExport({
    format: 'zip', name: 'clip', fps: FPS, repeatOnce: false, pngFrames: frames(),
  })
  const rejection = expect(pending).rejects.toThrow('Motion export worker timed out')
  await vi.advanceTimersByTimeAsync(300_000)
  await rejection
  expect(terminated).toBe(true)
})

test('motion export worker preserves replies, transfers, and clears request frames', async() => {
  const posted: Array<{ data: any; options?: { transfer?: ArrayBuffer[] } }> = []
  const scope: {
    onmessage?: (event: MessageEvent<MotionExportRequest>) => void
    postMessage: (data: unknown, options?: { transfer?: ArrayBuffer[] }) => void
  } = {
    postMessage: (data, options) => { posted.push({ data, options }) },
  }
  Object.defineProperty(globalThis, 'self', { configurable: true, writable: true, value: scope })
  await import('./motion-export-worker')
  const { pngs } = sampleFrames()
  const valid: MotionExportRequest = {
    protocol: 1, id: 'worker-ok', format: 'gif', name: 'clip', fps: FPS, repeatOnce: false,
    pngFrames: [...pngs],
  }
  const expected = encodeMotionExportSync(valid)
  expect(scope.onmessage).toBeTypeOf('function')
  scope.onmessage?.({ data: valid } as MessageEvent<MotionExportRequest>)
  expect(posted).toHaveLength(1)
  const okReply = posted[0]?.data as {
    protocol: number; id: string; bytes?: ArrayBuffer; mime?: string; ext?: string; error?: string
  }
  expect(okReply).toMatchObject({ protocol: 1, id: 'worker-ok', mime: 'image/gif', ext: '.gif' })
  expect(okReply.error).toBeUndefined()
  expect(new Uint8Array(okReply.bytes as ArrayBuffer)).toEqual(expected.bytes)
  expect(posted[0]?.options?.transfer).toHaveLength(1)
  expect(posted[0]?.options?.transfer?.[0]).toBe(okReply.bytes)
  expect((valid.pngFrames as unknown[]).every(frame => frame === undefined)).toBe(true)

  posted.length = 0
  const invalidFormat = {
    protocol: 1, id: 'worker-invalid-format', format: 'mp4', name: 'clip', fps: FPS, repeatOnce: false,
    pngFrames: [...pngs],
  } as unknown as MotionExportRequest
  scope.onmessage?.({ data: invalidFormat } as MessageEvent<MotionExportRequest>)
  expect(posted[0]?.data).toMatchObject({
    protocol: 1, id: 'worker-invalid-format', error: 'Invalid motion export request',
  })
  expect(posted[0]?.options).toBeUndefined()
  expect((invalidFormat.pngFrames as unknown[]).every(frame => frame === undefined)).toBe(true)

  posted.length = 0
  const badPng: MotionExportRequest = {
    protocol: 1, id: 'worker-bad-png', format: 'apng', name: 'clip', fps: FPS, repeatOnce: true,
    pngFrames: [new Uint8Array([1, 2, 3])],
  }
  scope.onmessage?.({ data: badPng } as MessageEvent<MotionExportRequest>)
  expect(posted[0]?.data).toMatchObject({
    protocol: 1, id: 'worker-bad-png', error: 'Invalid PNG signature',
  })
  expect((badPng.pngFrames as unknown[]).every(frame => frame === undefined)).toBe(true)
})
