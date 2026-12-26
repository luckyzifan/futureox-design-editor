import { crc32 } from './shared/checksums'

export const PNG_SIG = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])

/** Validate the framing once. ZIP preserves the encoded bytes without decoding the pixels. */
export function readAnimationPng(png: Uint8Array, decode = true) {
  if (png.byteLength < 33 || PNG_SIG.some((b, i) => png[i] !== b)) {
    throw new Error('Invalid PNG signature')
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let offset = 8, ended = false, idatEnded = false
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idatChunks: Uint8Array[] = []

  while (offset + 12 <= png.byteLength) {
    const len = view.getUint32(offset, false)
    const type = String.fromCharCode(png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7])
    const dataStart = offset + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > png.byteLength) throw new Error('Truncated PNG chunk')
    if (crc32(png.subarray(offset+4,dataEnd)) !== view.getUint32(dataEnd,false)) throw new Error('Invalid PNG checksum')
    if (offset === 8 && type !== 'IHDR') throw new Error('Missing PNG header')
    if (idatChunks.length && type !== 'IDAT') idatEnded = true
    if (type === 'IHDR') {
      if (offset !== 8 || len !== 13 || png[dataStart+10] !== 0 || png[dataStart+11] !== 0)
        throw new Error('Invalid PNG header')
      width = view.getUint32(dataStart, false)
      height = view.getUint32(dataStart + 4, false)
      bitDepth = png[dataStart + 8]
      colorType = png[dataStart + 9]
      const interlace = png[dataStart + 12]
      if (decode && (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0)) {
        throw new Error('Only 8-bit non-interlaced RGB/RGBA PNG frames are supported')
      }
    } else if (type === 'IDAT') {
      if (idatEnded) throw new Error('Non-contiguous PNG image data')
      idatChunks.push(png.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      if (len || dataEnd + 4 !== png.byteLength) throw new Error('Invalid PNG end')
      ended = true
      break
    }
    offset = dataEnd + 4
  }
  if (width < 1 || height < 1 || !idatChunks.some(chunk => chunk.length)) throw new Error('Missing PNG image data')
  if (!ended) throw new Error('Missing PNG end')
  return {width,height,colorType,idatChunks}
}
