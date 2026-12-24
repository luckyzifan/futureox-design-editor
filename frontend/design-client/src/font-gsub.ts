/** Pure TypeScript OpenType `GSUB` feature enumeration for the typography panel.
 * Reads the FeatureList tags and the optional SS/CV FeatureParams UI names from
 * embedded TTF/OTF bytes, mirroring the existing `fvar` resource parser. */

export type FontGsubFeature = { tag: string; uiName?: string }
export type FontGsubTable = { features: FontGsubFeature[] }

const EMPTY_GSUB: FontGsubTable = { features: [] }

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  try {
    const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64
    if (typeof atob === 'function') {
      const binary = atob(clean)
      const out = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
      return out
    }
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'))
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

function readNameTable(bytes: Uint8Array, offset: number, length: number): Map<number, string> {
  const names = new Map<number, string>()
  if (offset + 6 > bytes.length || length < 6) return names
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (offset + length > bytes.length) length = bytes.length - offset
  const count = view.getUint16(offset + 2, false)
  const stringOffset = offset + view.getUint16(offset + 4, false)
  for (let i = 0; i < count; i++) {
    const rec = offset + 6 + i * 12
    if (rec + 12 > offset + length) break
    const platformId = view.getUint16(rec, false)
    const nameId = view.getUint16(rec + 6, false)
    const strLen = view.getUint16(rec + 8, false)
    const strOff = stringOffset + view.getUint16(rec + 10, false)
    if (strOff + strLen > bytes.length) continue
    if (names.has(nameId) && platformId !== 3) continue
    let decoded = ''
    if (platformId === 3 || platformId === 0) {
      for (let j = 0; j + 1 < strLen; j += 2) decoded += String.fromCharCode(view.getUint16(strOff + j, false))
    } else if (platformId === 1) {
      for (let j = 0; j < strLen; j++) decoded += String.fromCharCode(bytes[strOff + j])
    }
    if (decoded) names.set(nameId, decoded)
  }
  return names
}

/** Parse GSUB feature tags (and embedded UI names for ssXX/cvXX) from font bytes. */
export function parseGsubBytes(bytes: Uint8Array, faceIndex = 0): FontGsubTable {
  if (bytes.length < 12) return EMPTY_GSUB
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let sfntOffset = 0
  if (readTag(view, 0) === 'ttcf') {
    const numFonts = view.getUint32(8, false)
    if (faceIndex >= numFonts || 12 + (faceIndex + 1) * 4 > bytes.length) return EMPTY_GSUB
    sfntOffset = view.getUint32(12 + faceIndex * 4, false)
  }
  if (sfntOffset + 12 > bytes.length) return EMPTY_GSUB
  const numTables = view.getUint16(sfntOffset + 4, false)
  let gsubOff = 0, gsubLen = 0, nameOff = 0, nameLen = 0
  for (let i = 0; i < numTables; i++) {
    const rec = sfntOffset + 12 + i * 16
    if (rec + 16 > bytes.length) break
    const tag = readTag(view, rec)
    const off = view.getUint32(rec + 8, false)
    const len = view.getUint32(rec + 12, false)
    if (tag === 'GSUB') { gsubOff = off; gsubLen = len }
    else if (tag === 'name') { nameOff = off; nameLen = len }
  }
  if (!gsubOff || gsubLen < 10 || gsubOff + 10 > bytes.length) return EMPTY_GSUB
  const names = nameOff ? readNameTable(bytes, nameOff, nameLen) : new Map<number, string>()
  const featureListOffset = view.getUint16(gsubOff + 6, false)
  const featureList = gsubOff + featureListOffset
  if (featureList + 2 > bytes.length || featureList + 2 > gsubOff + gsubLen) return EMPTY_GSUB
  const featureCount = view.getUint16(featureList, false)
  if (featureCount > 4096) return EMPTY_GSUB
  const byTag = new Map<string, FontGsubFeature>()
  for (let i = 0; i < featureCount; i++) {
    const rec = featureList + 2 + i * 6
    if (rec + 6 > bytes.length) break
    const tag = readTag(view, rec)
    if (!/^[A-Za-z0-9]{4}$/.test(tag)) continue
    const featureOffset = view.getUint16(rec + 4, false)
    const feature = featureList + featureOffset
    if (feature + 4 > bytes.length) continue
    const paramsOffset = view.getUint16(feature, false)
    let uiName: string | undefined
    if (paramsOffset && (tag.startsWith('ss') || tag.startsWith('cv'))) {
      const params = feature + paramsOffset
      if (params + 4 <= bytes.length) {
        const nameId = view.getUint16(params + 2, false)
        uiName = names.get(nameId)
      }
    }
    if (!byTag.has(tag)) byTag.set(tag, { tag, ...(uiName ? { uiName } : {}) })
  }
  return { features: [...byTag.values()] }
}

const gsubCache = new WeakMap<object, { data: string; index: number; table: FontGsubTable }>()

/** Parse GSUB features from an embedded base64 font resource. */
export function parseEmbeddedFontGsub(font: { data: string; index?: number } | undefined): FontGsubTable {
  if (!font?.data) return EMPTY_GSUB
  const { data, index = 0 } = font
  const cached = gsubCache.get(font)
  if (cached?.data === data && cached.index === index) return cached.table
  const bytes = decodeBase64ToBytes(data)
  if (!bytes) return EMPTY_GSUB
  const table = parseGsubBytes(bytes, index)
  gsubCache.set(font, { data, index, table })
  return table
}
