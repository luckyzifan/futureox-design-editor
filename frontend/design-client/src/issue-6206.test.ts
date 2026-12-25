import { expect, test } from 'vitest'
import { validColor } from './color'
import { parseCssColorEntry } from './color-field'
import { dataUrlImageSize } from './image-crop'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const dataUrl = (mime: string, bytes: Uint8Array) => `data:image/${mime};base64,${b64(bytes)}`

function tiffWithOrientation(width: number, height: number, orientation: number, bigEndian = false): Uint8Array {
  const tiff = new Uint8Array(8 + 2 + 36 + 4)
  tiff.set(bigEndian ? [0x4d, 0x4d, 0x00, 0x2a] : [0x49, 0x49, 0x2a, 0x00], 0)
  const put16 = (at: number, value: number) => {
    if (bigEndian) {
      tiff[at] = (value >> 8) & 0xff
      tiff[at + 1] = value & 0xff
    } else {
      tiff[at] = value & 0xff
      tiff[at + 1] = (value >> 8) & 0xff
    }
  }
  const put32 = (at: number, value: number) => {
    if (bigEndian) {
      tiff[at] = (value >>> 24) & 0xff
      tiff[at + 1] = (value >>> 16) & 0xff
      tiff[at + 2] = (value >>> 8) & 0xff
      tiff[at + 3] = value & 0xff
    } else {
      tiff[at] = value & 0xff
      tiff[at + 1] = (value >>> 8) & 0xff
      tiff[at + 2] = (value >>> 16) & 0xff
      tiff[at + 3] = (value >>> 24) & 0xff
    }
  }
  put32(4, 8)
  put16(8, 3)
  const entry = (index: number, tag: number, type: number, value: number) => {
    const at = 10 + index * 12
    put16(at, tag)
    put16(at + 2, type)
    put32(at + 4, 1)
    if (type === 3) put16(at + 8, value)
    else put32(at + 8, value)
  }
  entry(0, 256, 4, width)
  entry(1, 257, 4, height)
  entry(2, 274, 3, orientation)
  return tiff
}

function jpegWithExifOrientation(width: number, height: number, orientation: number): Uint8Array {
  const tiff = tiffWithOrientation(1, 1, orientation)
  const payload = new Uint8Array(6 + tiff.length)
  payload.set(Buffer.from('Exif\0\0', 'binary'), 0)
  payload.set(tiff, 6)
  const appLength = payload.length + 2
  const app = new Uint8Array(2 + appLength)
  app[0] = 0xff
  app[1] = 0xe1
  app[2] = (appLength >> 8) & 0xff
  app[3] = appLength & 0xff
  app.set(payload, 4)
  const sof = new Uint8Array([0xff, 0xc0, 0x00, 0x11, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
  const bytes = new Uint8Array(2 + app.length + sof.length)
  bytes.set([0xff, 0xd8], 0)
  bytes.set(app, 2)
  bytes.set(sof, 2 + app.length)
  return bytes
}

test('#6206 dataUrlImageSize swaps width and height for EXIF orientations 5-8', () => {
  for (const orientation of [1, 2, 3, 4]) {
    expect(dataUrlImageSize(dataUrl('tiff', tiffWithOrientation(100, 50, orientation)))).toEqual({ width: 100, height: 50 })
  }
  for (const orientation of [5, 6, 7, 8]) {
    expect(dataUrlImageSize(dataUrl('tiff', tiffWithOrientation(100, 50, orientation)))).toEqual({ width: 50, height: 100 })
    expect(dataUrlImageSize(dataUrl('tiff', tiffWithOrientation(100, 50, orientation, true)))).toEqual({ width: 50, height: 100 })
  }
  for (const orientation of [1, 4]) {
    expect(dataUrlImageSize(dataUrl('jpeg', jpegWithExifOrientation(100, 50, orientation)))).toEqual({ width: 100, height: 50 })
  }
  for (const orientation of [5, 6, 7, 8]) {
    expect(dataUrlImageSize(dataUrl('jpeg', jpegWithExifOrientation(100, 50, orientation)))).toEqual({ width: 50, height: 100 })
  }
})

test('#6206 dataUrlImageSize honors HEIC irot quarter turns', () => {
  const heic = new Uint8Array(41)
  heic.set([0x00, 0x00, 0x00, 0x0c], 0)
  heic.set(Buffer.from('ftypheic'), 4)
  heic.set([0x00, 0x00, 0x00, 0x14], 12)
  heic.set(Buffer.from('ispe'), 16)
  heic.set([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xa0, 0x00, 0x00, 0x00, 0x78], 20)
  heic.set([0x00, 0x00, 0x00, 0x09], 32)
  heic.set(Buffer.from('irot'), 36)
  heic[40] = 1
  expect(dataUrlImageSize(dataUrl('heic', heic))).toEqual({ width: 120, height: 160 })
  heic[40] = 2
  expect(dataUrlImageSize(dataUrl('heic', heic))).toEqual({ width: 160, height: 120 })
})

test('#6206 parseCssColorEntry enforces f16 channel bounds and rejects bare percent tokens', () => {
  expect(parseCssColorEntry('color(srgb 100000 0 0)', '#000000', 8, 'srgb')).toBeNull()
  expect(parseCssColorEntry('color(srgb 65505 0 0)', '#000000', 8, 'srgb')).toBeNull()
  expect(parseCssColorEntry('color(srgb 0x10 0 0)', '#000000', 8, 'srgb')).toBeNull()
  const boundary = parseCssColorEntry('color(srgb 65504 0 0)', '#000000', 8, 'srgb')
  expect(boundary).toEqual({ color: 'color(srgb 65504 0 0)' })
  expect(validColor(boundary!.color, true)).toBe(true)
  expect(parseCssColorEntry('oklch(50% 100000 0)', '#000000', 8, 'srgb')).toBeNull()
  expect(parseCssColorEntry('oklch(50% 1e300 0)', '#000000', 8, 'srgb')).toBeNull()
  expect(parseCssColorEntry('rgb(% % %)', '#000000', 8)).toBeNull()
  expect(parseCssColorEntry('hsl(0deg % %)', '#000000', 8)).toBeNull()
  expect(parseCssColorEntry('rgb(255 0 0 / %)', '#000000', 8)).toBeNull()
  expect(parseCssColorEntry('rgba(255, 0, 0, %)', '#000000', 8)).toBeNull()
  expect(parseCssColorEntry('oklch(% % 0)', '#000000', 8)).toBeNull()
  expect(parseCssColorEntry('rgb(100% 0% 0%)', '#000000', 8)).toEqual({ color: '#ff0000' })
  expect(parseCssColorEntry('rgb(255 0 0 / 50%)', '#000000', 8)).toEqual({ color: '#ff0000', opacity: '50' })
})
