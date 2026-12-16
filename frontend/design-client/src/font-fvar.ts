import { font_variation_axes_json } from './generated/design-kernel/design_kernel'

export type FontVariationAxisInfo = {
  tag: string
  name: string
  min: number
  default: number
  max: number
  hidden: boolean
}

export type FontNamedInstanceInfo = {
  name: string
  coordinates: Record<string, number>
}

export type FontVariationTable = {
  axes: FontVariationAxisInfo[]
  instances: FontNamedInstanceInfo[]
}

const EMPTY_VARIATIONS: FontVariationTable = { axes: [], instances: [] }

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  try {
    const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64
    if (typeof atob === 'function') {
      const binary = atob(clean)
      const out = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
      return out
    }
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(clean, 'base64'))
    }
    return null
  } catch {
    return null
  }
}

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )
}

function readFixed1616(view: DataView, offset: number): number {
  return view.getInt32(offset, false) / 65536
}

function readNameTable(bytes: Uint8Array, offset: number, length: number): Map<number, string> {
  const names = new Map<number, string>()
  if (offset + 6 > bytes.length || length < 6) return names
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = view.getUint16(offset + 2, false)
  const stringOffset = offset + view.getUint16(offset + 4, false)
  for (let i = 0; i < count; i++) {
    const rec = offset + 6 + i * 12
    if (rec + 12 > bytes.length) break
    const platformId = view.getUint16(rec, false)
    const nameId = view.getUint16(rec + 6, false)
    const strLen = view.getUint16(rec + 8, false)
    const strOff = stringOffset + view.getUint16(rec + 10, false)
    if (strOff + strLen > bytes.length) continue
    if (names.has(nameId) && platformId !== 3) continue
    if (platformId === 3 || platformId === 0) {
      let decoded = ''
      for (let j = 0; j + 1 < strLen; j += 2) {
        decoded += String.fromCharCode(view.getUint16(strOff + j, false))
      }
      if (decoded) names.set(nameId, decoded)
    } else if (platformId === 1) {
      let decoded = ''
      for (let j = 0; j < strLen; j++) decoded += String.fromCharCode(bytes[strOff + j])
      if (decoded && !names.has(nameId)) names.set(nameId, decoded)
    }
  }
  return names
}

/** Parse OpenType `fvar` axes and named instances directly from TTF/OTF bytes. */
export function parseFvarBytes(bytes: Uint8Array, faceIndex = 0): FontVariationTable {
  if (bytes.length < 12) return EMPTY_VARIATIONS
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let sfntOffset = 0
  if (readTag(view, 0) === 'ttcf') {
    if (bytes.length < 12) return EMPTY_VARIATIONS
    const numFonts = view.getUint32(8, false)
    if (faceIndex >= numFonts || 12 + (faceIndex + 1) * 4 > bytes.length) return EMPTY_VARIATIONS
    sfntOffset = view.getUint32(12 + faceIndex * 4, false)
  }
  if (sfntOffset + 12 > bytes.length) return EMPTY_VARIATIONS
  const numTables = view.getUint16(sfntOffset + 4, false)
  let fvarOff = 0
  let fvarLen = 0
  let nameOff = 0
  let nameLen = 0
  for (let i = 0; i < numTables; i++) {
    const rec = sfntOffset + 12 + i * 16
    if (rec + 16 > bytes.length) break
    const tag = readTag(view, rec)
    const off = view.getUint32(rec + 8, false)
    const len = view.getUint32(rec + 12, false)
    if (tag === 'fvar') {
      fvarOff = off
      fvarLen = len
    } else if (tag === 'name') {
      nameOff = off
      nameLen = len
    }
  }
  if (!fvarOff || fvarLen < 16 || fvarOff + 16 > bytes.length) return EMPTY_VARIATIONS
  const names = nameOff ? readNameTable(bytes, nameOff, nameLen) : new Map<number, string>()
  const axesArrayOffset = view.getUint16(fvarOff + 4, false)
  const axisCount = view.getUint16(fvarOff + 8, false)
  const axisSize = view.getUint16(fvarOff + 10, false)
  const instanceCount = view.getUint16(fvarOff + 12, false)
  const instanceSize = view.getUint16(fvarOff + 14, false)
  if (axisSize < 20 || axisCount === 0 || axisCount > 64) return EMPTY_VARIATIONS

  const axes: FontVariationAxisInfo[] = []
  const axesStart = fvarOff + axesArrayOffset
  for (let i = 0; i < axisCount; i++) {
    const pos = axesStart + i * axisSize
    if (pos + 20 > bytes.length) break
    const tag = readTag(view, pos)
    const min = Math.round(readFixed1616(view, pos + 4) * 1000) / 1000
    const def = Math.round(readFixed1616(view, pos + 8) * 1000) / 1000
    const max = Math.round(readFixed1616(view, pos + 12) * 1000) / 1000
    const flags = view.getUint16(pos + 16, false)
    const nameId = view.getUint16(pos + 18, false)
    axes.push({
      tag,
      name: names.get(nameId) || tag,
      min,
      default: def,
      max,
      hidden: (flags & 1) !== 0,
    })
  }

  const instances: FontNamedInstanceInfo[] = []
  const instancesStart = axesStart + axisCount * axisSize
  const minInstanceBytes = 4 + axisCount * 4
  if (instanceSize >= minInstanceBytes && instanceCount > 0 && instanceCount <= 256) {
    for (let i = 0; i < instanceCount; i++) {
      const pos = instancesStart + i * instanceSize
      if (pos + minInstanceBytes > bytes.length) break
      const subfamilyNameId = view.getUint16(pos, false)
      const coords: Record<string, number> = {}
      for (let a = 0; a < axes.length; a++) {
        coords[axes[a].tag] = Math.round(readFixed1616(view, pos + 4 + a * 4) * 1000) / 1000
      }
      instances.push({
        name: names.get(subfamilyNameId) || `Instance ${i + 1}`,
        coordinates: coords,
      })
    }
  }

  return { axes, instances }
}

// Resources with the same header, tail and length may still declare different
// named instances. Reuse only the exact bytes and face of a live resource.
const variationCache = new WeakMap<object, { data: string; index: number; table: FontVariationTable }>()

/** Parse `fvar` axes and named instances from an embedded base64 font resource. */
export function parseEmbeddedFontVariations(
  font: { data: string; index?: number } | undefined,
): FontVariationTable {
  if (!font?.data) return EMPTY_VARIATIONS
  const { data, index = 0 } = font
  const cached = variationCache.get(font)
  if (cached?.data === data && cached.index === index) return cached.table
  const bytes = decodeBase64ToBytes(data)
  if (!bytes) return EMPTY_VARIATIONS
  let result = parseFvarBytes(bytes, index)
  if (!result.axes.length) {
    try {
      const raw = font_variation_axes_json(bytes)
      const parsed = JSON.parse(raw) as FontVariationAxisInfo[]
      if (Array.isArray(parsed) && parsed.length) {
        result = { axes: parsed, instances: [] }
      }
    } catch {
      // WASM may not be initialized in pure unit tests; keep pure-TS fallback.
    }
  }
  variationCache.set(font, { data, index, table: result })
  return result
}
