import { createHash } from 'node:crypto'
import { zlibSync } from 'fflate'
import { describe, expect, test, vi } from 'vitest'
import {
  decodePngRgba,
  encodeAnimatedGif,
  encodeAnimatedPng,
  encodePngFromRgba,
} from './animation-export'
import { saveMotionExportBlob } from './motion-export-delivery'
import { importMotionAudio } from './motion-audio'
import { crc32 } from './shared/checksums'
import { bytesToBase64 } from './shared/encoding'

const PNG_GOLDEN_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAANklEQVR4nGMAgv8aQBwAxBVAzMBuxPBf30jxf7iR0/96o+T/DHwpDP/NUpz+x6W0/G9LOeYHAKB/ExKdNKFkAAAAAElFTkSuQmCC'
const APNG_GOLDEN_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAACGFjVEwAAAACAAAAA2qEwsoAAAAaZmNUTAAAAAAAAAAEAAAAAwAAAAAAAAAAAFAD6AEAaMhw4QAAADZJREFUeJxjAIL/GkAcAMQVQMzAbsTwX99I8X+4kdP/eqPk/wx8KQz/zVKc/seltPxvSznmBwCgfxMSnTShZAAAABpmY1RMAAAAAQAAAAQAAAADAAAAAAAAAAAAZAPoAQCnGoRzAAAAM2ZkQVQAAAACeJxjELmzpUHuzpb/GkBsBMQMIpe2/JcDYg0gNgJiBpETQAEg1gBiIyAGAAoTH2Kt8EuVAAAAAElFTkSuQmCC'
const APNG_SINGLE_GOLDEN_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAACGFjVEwAAAABAAAAALQt6aAAAAAaZmNUTAAAAAAAAAAEAAAAAwAAAAAAAAAAAFAD6AEAaMhw4QAAADZJREFUeJxjAIL/GkAcAMQVQMzAbsTwX99I8X+4kdP/eqPk/wx8KQz/zVKc/seltPxvSznmBwCgfxMSnTShZAAAAABJRU5ErkJggg=='
const GIF_GOLDEN_BASE64 = 'R0lGODlhBAAEAPf/AKq0/3i0/0a0/xS0/7R4ZLS0ZAB4ZAC0ZDx4ZHh4ZDy0ZHi0ZAAAZDwAZAA8ZDw8ZHgAZLQAZHg8ZLQ8ZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQJCgD/ACwAAAAABAAEAAAIFQAZNIAQwcEDCRMMIEhA4ICCBQUCAgAh+QQJDAD/ACwAAAAABAAEAAAIDgD/CQgAYMDAggcNEgwIADs='

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function pixels(
  width: number,
  height: number,
  color: (x: number, y: number) => [number, number, number, number],
): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = color(x, y)
      const i = (y * width + x) * 4
      out[i] = r
      out[i + 1] = g
      out[i + 2] = b
      out[i + 3] = a
    }
  }
  return out
}

function pngFrameA(): Uint8Array {
  return pixels(4, 3, (x, y) => [x * 40 + y * 7, y * 50, (x * y * 33) % 256, x === 3 && y === 2 ? 78 : 255])
}

function pngFrameB(): Uint8Array {
  return pixels(4, 3, (x, y) => [20 + x * 10, 220 - y * 10, 180, x === 0 && y === 0 ? 128 : 255])
}

function gifFrameA(): Uint8Array {
  return pixels(4, 4, (x, y) => [x * 60, y * 60, 100, 255])
}

function gifFrameB(): Uint8Array {
  return pixels(4, 4, (x, y) => (x === 0 && y === 0 ? [0, 0, 0, 0] : [20 + x * 50, 180, 255, 255]))
}

function paletteLutFrame(special: number): Uint8Array {
  const out = new Uint8Array(256 * 256 * 4)
  for (let i = 0; i < 256 * 256; i++) {
    const v = ((i >> 1) & 1) === 0 ? 100 : 150
    out[i * 4] = v
    out[i * 4 + 1] = v
    out[i * 4 + 2] = v
    out[i * 4 + 3] = 255
  }
  // Histogram stride is 2 for two 256x256 frames, so pixel 1 is skipped and
  // the 5-bit bucket key is absent from the palette histogram.
  out[4] = special
  out[5] = special
  out[6] = special
  out[7] = 255
  return out
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function testPngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.byteLength, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  const dataEnd = 8 + data.byteLength
  view.setUint32(dataEnd, crc32(out.subarray(4, dataEnd)), false)
  return out
}

function parsePngChunks(png: Uint8Array): Array<{ type: string; data: Uint8Array }> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const chunks: Array<{ type: string; data: Uint8Array }> = []
  let offset = 8
  while (offset + 12 <= png.byteLength) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7])
    const dataStart = offset + 8
    chunks.push({ type, data: png.subarray(dataStart, dataStart + length) })
    offset = dataStart + length + 4
    if (type === 'IEND') break
  }
  return chunks
}

function testPngFromRgbaScanlines(raw: Uint8Array, width: number, height: number): Uint8Array {
  const ihdr = new Uint8Array(13)
  const header = new DataView(ihdr.buffer)
  header.setUint32(0, width, false)
  header.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = 6
  return concatBytes([
    PNG_SIGNATURE,
    testPngChunk('IHDR', ihdr),
    testPngChunk('IDAT', zlibSync(raw, { level: 6 })),
    testPngChunk('IEND', new Uint8Array(0)),
  ])
}

type WindowGlobal = { window?: unknown }

function setWindowForTest(value: unknown): () => void {
  const target = globalThis as unknown as WindowGlobal
  const previous = target.window
  target.window = value
  return () => {
    if (previous === undefined) delete target.window
    else target.window = previous
  }
}

type OfflineGlobal = { OfflineAudioContext?: unknown }

function setOfflineAudioContextForTest(ctor: unknown): () => void {
  const target = globalThis as unknown as OfflineGlobal
  const previous = target.OfflineAudioContext
  target.OfflineAudioContext = ctor
  return () => {
    if (previous === undefined) delete target.OfflineAudioContext
    else target.OfflineAudioContext = previous
  }
}

type DecodedAudioStub = { duration: number; length: number; numberOfChannels: number }

let decodeAudioShouldFailFirst = false
let decodeAudioShouldDetach = true

class DecodeAudioContextStub {
  static instances: DecodeAudioContextStub[] = []
  readonly calls: ArrayBuffer[] = []
  readonly sizes: number[] = []
  readonly snapshots: number[][] = []

  constructor(..._args: unknown[]) {
    DecodeAudioContextStub.instances.push(this)
  }

  async decodeAudioData(buffer: ArrayBuffer): Promise<DecodedAudioStub> {
    this.calls.push(buffer)
    this.sizes.push(buffer.byteLength)
    this.snapshots.push(Array.from(new Uint8Array(buffer)))
    const shouldFail = decodeAudioShouldFailFirst && this.calls.length === 1
    if (decodeAudioShouldDetach) structuredClone(buffer, { transfer: [buffer] })
    if (shouldFail) throw new Error('native decode failed')
    return { duration: 1, length: 1, numberOfChannels: 2 }
  }
}

function resetDecodeAudioStub(options: { failFirst?: boolean; detach?: boolean } = {}): void {
  DecodeAudioContextStub.instances.length = 0
  decodeAudioShouldFailFirst = options.failFirst ?? false
  decodeAudioShouldDetach = options.detach ?? true
}

function riffWaveHeader(): Uint8Array {
  return new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])
}

function exactBacking(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

function fakeAudioFile(name: string, size: number, arrayBuffer: () => Promise<ArrayBuffer>): File {
  return { name, size, arrayBuffer } as unknown as File
}

describe('motion export memory optimizations preserve exact bytes', () => {
  test('PNG encoder matches golden bytes and decoder handles single and split IDAT identically', () => {
    const rgba = pngFrameA()
    const png = encodePngFromRgba(rgba, 4, 3)
    expect(png).toHaveLength(111)
    expect(sha256(png)).toBe('e7718bc67bb4ddcfa3c7170c7b1d6dea15a88eed8c3920c5cc6af2d32501aec3')
    expect(Buffer.from(png).toString('base64')).toBe(PNG_GOLDEN_BASE64)

    const decoded = decodePngRgba(png)
    expect(decoded.width).toBe(4)
    expect(decoded.height).toBe(3)
    expect(Buffer.from(decoded.rgba).equals(Buffer.from(rgba))).toBe(true)

    const chunks = parsePngChunks(png)
    const ihdr = chunks.find((chunk) => chunk.type === 'IHDR')?.data ?? new Uint8Array(0)
    const idat = chunks.find((chunk) => chunk.type === 'IDAT')?.data ?? new Uint8Array(0)
    const partLength = Math.ceil(idat.byteLength / 3)
    const parts = [
      idat.subarray(0, partLength),
      idat.subarray(partLength, partLength * 2),
      idat.subarray(partLength * 2),
    ]
    const splitPng = concatBytes([
      PNG_SIGNATURE,
      testPngChunk('IHDR', ihdr),
      ...parts.map((part) => testPngChunk('IDAT', part)),
      testPngChunk('IEND', new Uint8Array(0)),
    ])
    const splitDecoded = decodePngRgba(splitPng)
    expect(splitDecoded.width).toBe(4)
    expect(splitDecoded.height).toBe(3)
    expect(Buffer.from(splitDecoded.rgba).equals(Buffer.from(rgba))).toBe(true)

    expect(() => encodePngFromRgba(rgba, 0, 3)).toThrow('Invalid PNG dimensions')
    expect(() => encodePngFromRgba(new Uint8Array(4), 4, 3)).toThrow('RGBA buffer length does not match PNG dimensions')
    expect(() => decodePngRgba(new Uint8Array(33))).toThrow('Invalid PNG signature')
    expect(() => decodePngRgba(png.slice(0, 8 + 25 + 12 + 2))).toThrow('Truncated PNG chunk')
    expect(() => decodePngRgba(testPngFromRgbaScanlines(new Uint8Array([9, 0, 0, 0, 255]), 1, 1))).toThrow('Unsupported PNG filter 9')
    const missingIdat = concatBytes([
      PNG_SIGNATURE,
      testPngChunk('IHDR', (chunks.find((chunk) => chunk.type === 'IHDR')?.data ?? new Uint8Array(0))),
      testPngChunk('IEND', new Uint8Array(0)),
    ])
    expect(() => decodePngRgba(missingIdat)).toThrow('Missing PNG image data')
  })

  test('APNG encoder matches golden bytes and preserves validation errors', () => {
    const f1 = pngFrameA()
    const f2 = pngFrameB()
    const apng = encodeAnimatedPng({
      width: 4,
      height: 3,
      frames: [
        { rgba: f1, delayMs: 80 },
        { rgba: f2, delayMs: 100 },
      ],
      plays: 3,
    })
    expect(apng).toHaveLength(270)
    expect(sha256(apng)).toBe('04ac78af2b52c7d9a27b433db4ee274ced488240e5fe52b6f5528b130549ab7c')
    expect(Buffer.from(apng).toString('base64')).toBe(APNG_GOLDEN_BASE64)

    const single = encodeAnimatedPng({
      width: 4,
      height: 3,
      frames: [{ rgba: f1, delayMs: 80 }],
    })
    expect(single).toHaveLength(169)
    expect(sha256(single)).toBe('c4479d6612caee33d01ff2db9769f7be33ccdc9dd3e6f56e20e942cdb50241cf')
    expect(Buffer.from(single).toString('base64')).toBe(APNG_SINGLE_GOLDEN_BASE64)

    expect(() => encodeAnimatedPng({ width: 0, height: 3, frames: [{ rgba: f1, delayMs: 80 }] })).toThrow('Invalid APNG dimensions')
    expect(() => encodeAnimatedPng({ width: 4, height: 3, frames: [] })).toThrow('APNG frame count must be between 1 and 1800')
    expect(() => encodeAnimatedPng({
      width: 4,
      height: 3,
      frames: [
        { rgba: f1, delayMs: 80 },
        { rgba: new Uint8Array(4), delayMs: 80 },
      ],
    })).toThrow('APNG frame 2 byte length mismatch')
  })

  test('GIF encoder matches golden bytes across loops, sub-block splits, LUT reset, and nearest-color ties', () => {
    const f1 = gifFrameA()
    const f2 = gifFrameB()
    const frames = [
      { rgba: f1, delayMs: 100 },
      { rgba: f2, delayMs: 120 },
    ]
    const gif = encodeAnimatedGif({ width: 4, height: 4, frames })
    expect(gif).toHaveLength(878)
    expect(sha256(gif)).toBe('f36a03a1e69662bb69dadccee5477a9f9a8c154fa4d4ea7ed5557aad347055af')
    expect(Buffer.from(gif).toString('base64')).toBe(GIF_GOLDEN_BASE64)

    const gifOnce = encodeAnimatedGif({ width: 4, height: 4, frames, repeat: 1 })
    expect(gifOnce).toHaveLength(859)
    expect(sha256(gifOnce)).toBe('5f2c4a34a2eb4f517097be87b7a622c5af9224122e51d7ceca1b6585c4e6addd')

    // 32x32 noisy frames compress past the 255-byte GIF sub-block boundary.
    const big1 = pixels(32, 32, (x, y) => [(x * 37 + y * 11) & 255, (y * 29 + x * 13) & 255, (x * x + y * y * 3) & 255, 255])
    const big2 = pixels(32, 32, (x, y) => [(x * 7 + y * 53) & 255, (y * 17 + x * 23) & 255, (x * 3 + y * 5) & 255, (x + y) % 5 === 0 ? 0 : 255])
    const bigGif = encodeAnimatedGif({
      width: 32,
      height: 32,
      frames: [
        { rgba: big1, delayMs: 50 },
        { rgba: big2, delayMs: 70 },
      ],
      repeat: 0,
    })
    expect(bigGif).toHaveLength(2925)
    expect(sha256(bigGif)).toBe('952390f9d6f7a252f0d570c8724443b70a9eb75ed650cd9eb0edb0a01e0b68a2')

    // Same 5-bit bucket across frames with different low bits must not reuse
    // the previous frame's nearest-color answer.
    const lutGif = encodeAnimatedGif({
      width: 256,
      height: 256,
      frames: [
        { rgba: paletteLutFrame(120), delayMs: 100 },
        { rgba: paletteLutFrame(127), delayMs: 100 },
      ],
      repeat: 1,
    })
    expect(lutGif).toHaveLength(2580)
    expect(sha256(lutGif)).toBe('296abe8fc4c9b27a362d421c586b3c9661bd86183687df8da497c742bd2dbfd2')

    // Equidistant colors keep the first palette entry (strict d < bestDist).
    const tieGif = encodeAnimatedGif({
      width: 256,
      height: 256,
      frames: [
        { rgba: paletteLutFrame(125), delayMs: 100 },
        { rgba: paletteLutFrame(125), delayMs: 100 },
      ],
      repeat: 1,
    })
    expect(tieGif).toHaveLength(2580)
    expect(sha256(tieGif)).toBe('45aacb4f1d8a6a9df1102fd794a84b8ef4417b97bd57b556bc4fa85eba21be2f')

    expect(() => encodeAnimatedGif({ width: 0, height: 4, frames: [{ rgba: f1, delayMs: 100 }] })).toThrow('Invalid GIF dimensions')
    expect(() => encodeAnimatedGif({ width: 4, height: 4, frames: [] })).toThrow('GIF frame count must be between 1 and 1800')
    expect(() => encodeAnimatedGif({ width: 4, height: 4, frames: [{ rgba: new Uint8Array(10), delayMs: 100 }] })).toThrow('GIF frame 1 byte length mismatch')
  })

  test('saveMotionExportBlob forwards exact views without copying and copies only inexact or shared views', async () => {
    const exportProductFile = vi.fn(async (_request: { kind: string; filename: string; bytes: Uint8Array }) => ({
      status: 'ok' as const,
      displayName: 'motion',
    }))
    const restoreWindow = setWindowForTest({ coreDesktop: { version: 1, exportProductFile } })
    try {
      const exact = new Uint8Array([1, 2, 3, 4])
      expect(await saveMotionExportBlob(new Blob([exact]), 'a.gif', 'image/gif', '.gif', exact)).toBe('saved')
      const first = exportProductFile.mock.calls[0]?.[0]
      expect(first?.kind).toBe('motion-gif')
      expect(first?.filename).toBe('a.gif')
      expect(first?.bytes).toBe(exact)

      exportProductFile.mockClear()
      expect(await saveMotionExportBlob(new Blob([new Uint8Array([9, 8, 7])]), 'b.png', 'image/apng', '.png')).toBe('saved')
      const blobRequest = exportProductFile.mock.calls[0]?.[0]
      expect(blobRequest?.kind).toBe('motion-apng')
      expect(blobRequest?.filename).toBe('b.png')
      expect(Array.from(blobRequest?.bytes ?? [])).toEqual([9, 8, 7])
      expect(blobRequest?.bytes.byteOffset).toBe(0)
      expect(blobRequest?.bytes.byteLength).toBe(3)

      exportProductFile.mockClear()
      const backing = new Uint8Array([9, 1, 2, 3, 9])
      const view = backing.subarray(1, 4)
      expect(await saveMotionExportBlob(new Blob([view]), 'c.zip', 'application/zip', '.zip', view)).toBe('saved')
      const viewRequest = exportProductFile.mock.calls[0]?.[0]
      expect(viewRequest?.bytes).not.toBe(view)
      expect(viewRequest?.bytes.buffer).not.toBe(backing.buffer)
      expect(viewRequest?.bytes.byteOffset).toBe(0)
      expect(viewRequest?.bytes.byteLength).toBe(3)
      expect(viewRequest?.bytes.buffer.byteLength).toBe(3)
      expect(Array.from(viewRequest?.bytes ?? [])).toEqual([1, 2, 3])

      if (typeof SharedArrayBuffer !== 'undefined') {
        exportProductFile.mockClear()
        const shared = new SharedArrayBuffer(3)
        const sharedBytes = new Uint8Array(shared)
        sharedBytes.set([4, 5, 6])
        expect(await saveMotionExportBlob(new Blob([new Uint8Array([4, 5, 6])]), 'd.gif', 'image/gif', '.gif', sharedBytes)).toBe('saved')
        const sharedRequest = exportProductFile.mock.calls[0]?.[0]
        expect(sharedRequest?.bytes).not.toBe(sharedBytes)
        expect(sharedRequest?.bytes.buffer instanceof ArrayBuffer).toBe(true)
        expect(Array.from(sharedRequest?.bytes ?? [])).toEqual([4, 5, 6])
      }
    } finally {
      restoreWindow()
    }
  })

  test('importMotionAudio passes an exact backing ArrayBuffer without copying before detaching', async () => {
    resetDecodeAudioStub()
    const header = riffWaveHeader()
    const backing = exactBacking(header)
    const expectedData = bytesToBase64(header)
    const restoreContext = setOfflineAudioContextForTest(DecodeAudioContextStub)
    try {
      const asset = await importMotionAudio(fakeAudioFile('tone.wav', header.byteLength, async () => backing))
      expect(asset).toEqual({ format: 'wav', data: expectedData, durationMs: 1000 })
      const context = DecodeAudioContextStub.instances[0]
      expect(context?.calls).toHaveLength(1)
      expect(context?.calls[0]).toBe(backing)
      expect(context?.sizes[0]).toBe(header.byteLength)
      expect(context?.snapshots[0]).toEqual(Array.from(header))
    } finally {
      restoreContext()
    }
  })

  test('decodeAudioData fallback survives exact-buffer detachment and copies inexact host views', async () => {
    resetDecodeAudioStub({ failFirst: true })
    const header = riffWaveHeader()
    const backing = exactBacking(header)
    const hostBytes = new Uint8Array(header.byteLength + 2)
    hostBytes.set(header, 1)
    const hostView = hostBytes.subarray(1, 1 + header.byteLength)
    const decodeAudio = vi.fn(async (_request: { format: string; bytes: Uint8Array }) => ({
      status: 'ok' as const,
      bytes: hostView,
    }))
    const restoreWindow = setWindowForTest({ coreDesktop: { version: 1, videoEncode: { decodeAudio } } })
    const restoreContext = setOfflineAudioContextForTest(DecodeAudioContextStub)
    try {
      const asset = await importMotionAudio(fakeAudioFile('tone.wav', header.byteLength, async () => backing))
      expect(asset).toEqual({ format: 'wav', data: bytesToBase64(header), durationMs: 1000 })
      expect(decodeAudio).toHaveBeenCalledTimes(1)
      const hostRequest = decodeAudio.mock.calls[0]?.[0]
      expect(hostRequest?.format).toBe('wav')
      expect(Array.from(hostRequest?.bytes ?? [])).toEqual(Array.from(header))
      const context = DecodeAudioContextStub.instances[0]
      expect(context?.calls).toHaveLength(2)
      expect(context?.calls[0]).toBe(backing)
      expect(context?.calls[1]).not.toBe(hostView.buffer)
      expect(context?.calls[1]).not.toBe(hostBytes.buffer)
      expect(context?.sizes[1]).toBe(header.byteLength)
      expect(context?.snapshots[1]).toEqual(Array.from(header))
    } finally {
      restoreContext()
      restoreWindow()
    }
  })

  test('decodeAudioData fallback copies SharedArrayBuffer-backed host bytes into an ArrayBuffer', async () => {
    if (typeof SharedArrayBuffer === 'undefined') return
    resetDecodeAudioStub({ failFirst: true })
    const header = riffWaveHeader()
    const backing = exactBacking(header)
    const shared = new SharedArrayBuffer(header.byteLength)
    const sharedView = new Uint8Array(shared)
    sharedView.set(header)
    const decodeAudio = vi.fn(async () => ({ status: 'ok' as const, bytes: sharedView }))
    const restoreWindow = setWindowForTest({ coreDesktop: { version: 1, videoEncode: { decodeAudio } } })
    const restoreContext = setOfflineAudioContextForTest(DecodeAudioContextStub)
    try {
      const asset = await importMotionAudio(fakeAudioFile('tone.wav', header.byteLength, async () => backing))
      expect(asset.data).toBe(bytesToBase64(header))
      const context = DecodeAudioContextStub.instances[0]
      expect(context?.calls).toHaveLength(2)
      expect(context?.calls[1]).not.toBe(shared)
      expect(context?.calls[1] instanceof ArrayBuffer).toBe(true)
      expect(context?.sizes[1]).toBe(header.byteLength)
      expect(context?.snapshots[1]).toEqual(Array.from(header))
    } finally {
      restoreContext()
      restoreWindow()
    }
  })
})
