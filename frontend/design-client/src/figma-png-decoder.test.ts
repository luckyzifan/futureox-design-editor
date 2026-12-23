import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { expect, test } from 'vitest'
import { decodePngRgba8 } from '../scripts/lib/png-rgba'

function chunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const payload = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(payload) >>> 0)
  return Buffer.concat([length, payload, checksum])
}

function encodePng(width: number, height: number, colorType: 0 | 2 | 6, scanlines: Buffer[]) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = colorType
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(scanlines))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

test('pure-JS PNG decoding expands RGBA, RGB, and grayscale 8-bit rows', () => {
  const rgba = encodePng(2, 1, 6, [Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8])])
  expect([...decodePngRgba8(rgba, { width: 2, height: 1 })]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])

  const rgb = encodePng(2, 1, 2, [Buffer.from([0, 10, 20, 30, 40, 50, 60])])
  expect([...decodePngRgba8(rgb, { width: 2, height: 1 })]).toEqual([
    10, 20, 30, 255, 40, 50, 60, 255,
  ])

  // Grayscale rows using Sub (1) and Up (2) filters.
  const gray = encodePng(2, 2, 0, [
    Buffer.from([1, 10, 10]),
    Buffer.from([2, 20, 20]),
  ])
  expect([...decodePngRgba8(gray, { width: 2, height: 2 })]).toEqual([
    10, 10, 10, 255, 20, 20, 20, 255,
    30, 30, 30, 255, 40, 40, 40, 255,
  ])
})

test('pure-JS PNG decoding validates dimensions, CRC, and the real grayscale marker fixture', () => {
  const rgba = encodePng(1, 1, 6, [Buffer.from([0, 1, 2, 3, 4])])
  expect(() => decodePngRgba8(rgba, { width: 2, height: 1 })).toThrow(/PNG dimensions/)
  const corrupt = Buffer.from(rgba)
  corrupt[29] ^= 1
  expect(() => decodePngRgba8(corrupt, { width: 1, height: 1 })).toThrow(/CRC mismatch/)
  expect(() => decodePngRgba8(rgba.subarray(0, 40), { width: 1, height: 1 })).toThrow(/Incomplete PNG stream/)

  const marker = readFileSync(
    new URL('../public/fidelity/markers-2026-10-11/gabor-generator-sample.png', import.meta.url),
  )
  const pixels = decodePngRgba8(marker, { width: 256, height: 256 })
  expect(pixels.length).toBe(256 * 256 * 4)
  expect(pixels[3]).toBe(255)
  expect(pixels[0]).toBe(pixels[1])
  expect(pixels[1]).toBe(pixels[2])
})
