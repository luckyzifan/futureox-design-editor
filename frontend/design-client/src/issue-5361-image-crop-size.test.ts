import { expect, test } from 'vitest'
import { dataUrlImageSize } from './image-crop'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const dataUrl = (mime: string, bytes: Uint8Array) => `data:image/${mime};base64,${b64(bytes)}`

test('#5361 dataUrlImageSize scans JPEG headers beyond 2048 base64 characters', () => {
  const app = new Uint8Array(4096)
  app[0] = 0xff
  app[1] = 0xe1
  app[2] = ((app.length - 2) >> 8) & 0xff
  app[3] = (app.length - 2) & 0xff
  const sof = new Uint8Array([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x78, 0x00, 0xa0, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
  const bytes = new Uint8Array(2 + app.length + sof.length)
  bytes.set([0xff, 0xd8], 0)
  bytes.set(app, 2)
  bytes.set(sof, 2 + app.length)
  expect(dataUrlImageSize(dataUrl('jpeg', bytes))).toEqual({ width: 160, height: 120 })
})

test('#5361 dataUrlImageSize reads WebP, TIFF and HEIC dimensions', () => {
  const webp = new Uint8Array(30)
  webp.set(Buffer.from('RIFF'), 0)
  webp.set(Buffer.from('WEBP'), 8)
  webp.set(Buffer.from('VP8L'), 12)
  webp[20] = 0x2f
  webp[21] = 0x3f
  webp[22] = 0x00
  webp[23] = 0x10
  webp[24] = 0x00
  expect(dataUrlImageSize(dataUrl('webp', webp))).toEqual({ width: 64, height: 65 })

  const tiff = new Uint8Array(8 + 2 + 24 + 4)
  tiff.set([0x49, 0x49, 0x2a, 0x00], 0)
  tiff.set([0x08, 0x00, 0x00, 0x00], 4)
  tiff.set([0x02, 0x00], 8)
  tiff.set([0x00, 0x01, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0xa0, 0x00, 0x00, 0x00], 10)
  tiff.set([0x01, 0x01, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x78, 0x00, 0x00, 0x00], 22)
  expect(dataUrlImageSize(dataUrl('tiff', tiff))).toEqual({ width: 160, height: 120 })

  const heic = new Uint8Array(32)
  heic.set([0x00, 0x00, 0x00, 0x0c], 0)
  heic.set(Buffer.from('ftypheic'), 4)
  heic.set([0x00, 0x00, 0x00, 0x14], 12)
  heic.set(Buffer.from('ispe'), 16)
  heic.set([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xa0, 0x00, 0x00, 0x00, 0x78], 20)
  expect(dataUrlImageSize(dataUrl('heic', heic))).toEqual({ width: 160, height: 120 })
})
