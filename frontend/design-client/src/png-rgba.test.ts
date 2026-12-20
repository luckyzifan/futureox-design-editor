import { describe, expect, test } from 'vitest'
import { unzlibSync, zlibSync } from 'fflate'
import { crc32 } from './shared/checksums'
import { decodePngBytes } from './png-rgba'

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

function makePng(options: {
  width: number
  height: number
  colorType: number
  filter: number | ((row: number) => number)
  samples: Uint8Array
  palette?: Uint8Array
  trns?: Uint8Array
  interlace?: number
}) {
  const { width, height, colorType, filter, samples, palette, trns, interlace = 0 } = options
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1
  const stride = width * bpp
  const raw = new Uint8Array(height * (stride + 1))
  const prev = new Uint8Array(stride)
  const curr = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    curr.set(samples.subarray(y * stride, (y + 1) * stride))
    const f = typeof filter === 'function' ? filter(y) : filter
    const row = y * (stride + 1)
    raw[row] = f
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? curr[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      let predicted = 0
      if (f === 1) predicted = a
      else if (f === 2) predicted = b
      else if (f === 3) predicted = (a + b) >>> 1
      else if (f === 4) predicted = paeth(a, b, c)
      raw[row + 1 + x] = (curr[x] - predicted) & 0xff
    }
    prev.set(curr)
  }
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  ihdr[8] = 8
  ihdr[9] = colorType
  ihdr[12] = interlace
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
  ]
  if (palette) parts.push(chunk('PLTE', palette))
  if (trns) parts.push(chunk('tRNS', trns))
  parts.push(chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array(0)))
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    png.set(part, at)
    at += part.length
  }
  return png
}

describe('decodePngBytes exact filter reconstruction', () => {
  test('all filters and 8-bit color types match the scalar reference', () => {
    const width = 11, height = 7
    for (const colorType of [0, 2, 3, 4, 6]) {
      const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1
      const stride = width * bpp
      const samples = new Uint8Array(stride * height)
      let seed = 0x12345678 ^ colorType
      for (let i = 0; i < samples.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0
        samples[i] = seed >>> 24
      }
      const palette = colorType === 3 ? Uint8Array.from({ length: 256 * 3 }, (_, i) => (i * 37 + 11) & 0xff) : undefined
      const trns = colorType === 3 ? Uint8Array.from({ length: 200 }, (_, i) => (i * 13 + 7) & 0xff) : undefined
      for (const filter of [0, 1, 2, 3, 4, (row: number) => row % 5] as const) {
        const png = makePng({ width, height, colorType, filter, samples, palette, trns })
        const actual = decodePngBytes(png)
        expect(actual).not.toBeNull()
        // Independent scalar reference for every byte of the reconstructed surface.
        const raw = unzlibSync((() => {
          const idat: Uint8Array[] = []
          let p = 8
          const view = new DataView(png.buffer)
          while (p + 12 <= png.length) {
            const len = view.getUint32(p)
            if (String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]) === 'IDAT') idat.push(png.subarray(p + 8, p + 8 + len))
            p += 12 + len
          }
          const joined = new Uint8Array(idat.reduce((s, a) => s + a.length, 0))
          let o = 0
          for (const a of idat) { joined.set(a, o); o += a.length }
          return joined
        })())
        const expected = new Uint8Array(width * height * 4)
        const prev = new Uint8Array(stride), curr = new Uint8Array(stride)
        for (let y = 0; y < height; y++) {
          const f = raw[y * (stride + 1)]
          const row = y * (stride + 1)
          for (let x = 0; x < stride; x++) {
            const v = raw[row + 1 + x]
            const a = x >= bpp ? curr[x - bpp] : 0
            const b = prev[x]
            const c = x >= bpp ? prev[x - bpp] : 0
            curr[x] = f === 0 ? v : f === 1 ? (v + a) & 0xff : f === 2 ? (v + b) & 0xff
              : f === 3 ? (v + ((a + b) >>> 1)) & 0xff : (v + paeth(a, b, c)) & 0xff
          }
          const out = y * width * 4
          for (let x = 0; x < width; x++) {
            if (colorType === 6) {
              expected.set(curr.subarray(x * 4, x * 4 + 4), out + x * 4)
            } else if (colorType === 2) {
              expected.set([curr[x * 3], curr[x * 3 + 1], curr[x * 3 + 2], 255], out + x * 4)
            } else if (colorType === 4) {
              expected.set([curr[x * 2], curr[x * 2], curr[x * 2], curr[x * 2 + 1]], out + x * 4)
            } else if (colorType === 0) {
              expected.set([curr[x], curr[x], curr[x], 255], out + x * 4)
            } else {
              const idx = curr[x]
              expected.set([
                palette![idx * 3] ?? 0,
                palette![idx * 3 + 1] ?? 0,
                palette![idx * 3 + 2] ?? 0,
                trns && idx < trns.length ? trns[idx] : 255,
              ], out + x * 4)
            }
          }
          prev.set(curr)
        }
        expect(actual).toEqual({ width, height, rgba: expected })
      }
    }
  })

  test('invalid filter, truncated IDAT and missing palette fail closed', () => {
    const width = 3, height = 2
    const samples = new Uint8Array(width * height * 4)
    const badFilter = makePng({ width, height, colorType: 6, filter: 0, samples })
    // Corrupt the first filter byte by inflating, mutating, and recompressing.
    const raw = new Uint8Array(height * (width * 4 + 1))
    raw[0] = 9
    const ihdr = new Uint8Array(13)
    const view = new DataView(ihdr.buffer)
    view.setUint32(0, width); view.setUint32(4, height); ihdr[8] = 8; ihdr[9] = 6
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array(0))]
    const invalid = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
    let at = 0
    for (const part of parts) { invalid.set(part, at); at += part.length }
    expect(decodePngBytes(invalid)).toBeNull()
    expect(decodePngBytes(badFilter.subarray(0, 40))).toBeNull()
    const missingPalette = makePng({ width, height, colorType: 3, filter: 0, samples: new Uint8Array(width * height) })
    expect(decodePngBytes(missingPalette)).toBeNull()
  })
})
