import { gzipSync, Gunzip } from 'fflate'
import { SVGPathData } from 'svg-pathdata'
import { svgNumberList } from './svg-values'

/** SVG scale changes viewport dimensions, not raster resolution. Precision is
 * opt-in lossy coordinate rounding; gzip only compresses the serialized bytes. */
export type SvgExportOptions = { scale?: number; precision?: number; compression?: 'none' | 'gzip'; textMode?: 'outlines' | 'editable'; fontMode?: 'references' | 'embed'; fontEmbeddingAllowed?: boolean }
export const SVG_OPTION_SCHEMA = {
  fontEmbeddingAllowed: { type: 'boolean', description: 'Caller confirms rights to redistribute local fonts in editable SVG. OS/2 flags do not establish a license.' },
  fontMode: { type: 'string', enum: ['references', 'embed'], description: 'Embed whole local TTF/OTF fonts only when licensed for editable redistribution. 4 MiB total. Host support varies.' },
  textMode: { type: 'string', enum: ['outlines', 'editable'], description: 'Outlines preserve visual geometry (default). Editable text references unembedded fonts and may render differently; advanced typography is rejected.' },
  scale: { type: 'number', minimum: 0.001, maximum: 128, description: 'SVG viewport size multiplier; not raster resolution.' },
  precision: { type: 'integer', minimum: 0, maximum: 8, description: 'Opt-in lossy coordinate decimal places. Omit to preserve existing precision.' },
  compression: { type: 'string', enum: ['none', 'gzip'], description: 'Lossless SVG container compression; gzip produces .svgz.' },
}
export function validateSvgOptions(input: SvgExportOptions = {}): Required<Pick<SvgExportOptions, 'scale' | 'compression' | 'textMode' | 'fontMode'>> & Pick<SvgExportOptions, 'precision' | 'fontEmbeddingAllowed'> {
  for (const key of Object.keys(input)) if (!['scale', 'precision', 'compression', 'textMode', 'fontMode', 'fontEmbeddingAllowed'].includes(key)) throw new Error(`Unsupported SVG option: ${key}`)
  const { scale = 1, precision, compression = 'none', textMode = 'outlines', fontMode = 'references', fontEmbeddingAllowed } = input
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0.001 || scale > 128) throw new Error('SVG scale must be between 0.001 and 128')
  if (precision !== undefined && (!Number.isInteger(precision) || precision < 0 || precision > 8)) throw new Error('SVG precision must be an integer between 0 and 8')
  if (!['none', 'gzip'].includes(compression)) throw new Error('SVG compression must be none or gzip')
  if (!['outlines', 'editable'].includes(textMode)) throw new Error('SVG textMode must be outlines or editable')
  if (!['references', 'embed'].includes(fontMode)) throw new Error('SVG fontMode must be references or embed')
  if (fontMode === 'embed' && textMode !== 'editable') throw new Error('SVG embedded fonts require editable text mode')
  if (fontEmbeddingAllowed !== undefined && typeof fontEmbeddingAllowed !== 'boolean') throw new Error('SVG fontEmbeddingAllowed must be boolean')
  if (fontMode === 'embed' && fontEmbeddingAllowed !== true) throw new Error('Explicit rights to redistribute fonts are required for SVG embedding')
  return { scale, precision, compression, textMode, fontMode, ...(fontEmbeddingAllowed === undefined ? {} : { fontEmbeddingAllowed }) }
}
export function roundSvgCoordinates(source: string, precision?: number): string {
  if (precision === undefined) return source
  validateSvgOptions({ precision })
  const round = (n: number) => Number(n.toFixed(precision))
  // Only attributes of actual tags are touched. Never text, IDs, URLs, colors,
  // styles or embedded assets. Path commands use the existing full SVG parser.
  return source.replace(/<[^>]+>/g, tag => {
    const rounded = tag.replace(/\s(d|viewBox|transform|gradientTransform|x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|stroke-width)="([^"]*)"/g, (attribute, name: string, value: string) => {
      if (name === 'd') {
        const path = new SVGPathData(value)
        for (const command of path.commands) for (const key of ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'rX', 'rY', 'xRot']) {
          const record = command as unknown as Record<string, unknown>
          if (typeof record[key] === 'number') {
            const original = record[key] as number, next = round(original)
            if (['rX', 'rY'].includes(key) && original !== 0 && next === 0) throw new Error('SVG precision collapses an arc radius; increase precision')
            record[key] = next
          }
        }
        return ` ${name}="${path.encode()}"`
      }
      if (name === 'transform' || name === 'gradientTransform') {
        const translation = name === 'transform' && /^translate\(([^)]+)\)$/.exec(value)
        if (translation) {
          const values = svgNumberList(translation[1], name).map(round)
          if (values.length < 1 || values.length > 2) throw new Error('SVG precision requires a valid translation')
          return ` ${name}="translate(${values.join(' ')})"`
        }
        const matrix = /^matrix\(([^)]+)\)$/.exec(value)
        if (!matrix) throw new Error('SVG precision requires a matrix transform')
        const values = svgNumberList(matrix[1], name).map(round)
        if (values.length !== 6 || values[0] * values[3] - values[1] * values[2] === 0) throw new Error('SVG precision collapses a transform; increase precision')
        return ` ${name}="matrix(${values.join(' ')})"`
      }
      if (name === 'viewBox') {
        const values = svgNumberList(value, name).map(round)
        if (values.length !== 4 || values[2] <= 0 || values[3] <= 0) throw new Error('SVG precision collapses the viewport; increase precision')
        return ` ${name}="${values.join(' ')}"`
      }
      // Percentage lengths are intentionally preserved, as are nonnumeric units.
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return attribute
      const original = Number(value), next = round(original)
      if (['width', 'height', 'r', 'rx', 'ry', 'stroke-width'].includes(name) && original > 0 && next === 0) throw new Error('SVG precision collapses a dimension; increase precision')
      return ` ${name}="${next}"`
    })
    if (/^<linearGradient\b/.test(tag)) {
      const endpoint = (text: string) => ['x1', 'y1', 'x2', 'y2'].map(key => Number(new RegExp(` ${key}="([^"]+)"`).exec(text)?.[1]))
      const before = endpoint(tag), after = endpoint(rounded)
      if (before.every(Number.isFinite) && after.every(Number.isFinite) && (before[0] !== before[2] || before[1] !== before[3]) && after[0] === after[2] && after[1] === after[3]) throw new Error('SVG precision collapses a gradient; increase precision')
    }
    return rounded
  })
}
export function svgFileBytes(source: string, compression: 'none' | 'gzip' = 'none'): Uint8Array {
  validateSvgOptions({ compression })
  const bytes = new TextEncoder().encode(source)
  return compression === 'gzip' ? gzipSync(bytes, { level: 6, mtime: 0 }) : bytes
}

function declaredXmlEncoding(bytes: Uint8Array): string | undefined {
  const probeLen = Math.min(bytes.length, 256)
  let ascii = ''
  for (let i = 0; i < probeLen; i++) {
    const b = bytes[i]
    if (b === 0) continue
    if (b < 128) ascii += String.fromCharCode(b)
  }
  const match = ascii.match(/<\?xml\b[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/i)
  return match?.[1]?.toLowerCase()
}

/** Decode SVG text bytes with BOM and XML encoding inspection: accepts UTF-8,
 * UTF-16LE, and UTF-16BE (common on Windows PowerShell/Office), and throws an
 * actionable encoding message instead of raw browser TypeError on GBK/ANSI. */
export function decodeSvgTextBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try { return new TextDecoder('utf-16le', { fatal: true }).decode(bytes) }
    catch { throw new Error('SVG 的 UTF-16LE 编码已损坏，请另存为 UTF-8 后重试') }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try { return new TextDecoder('utf-16be', { fatal: true }).decode(bytes) }
    catch { throw new Error('SVG 的 UTF-16BE 编码已损坏，请另存为 UTF-8 后重试') }
  }
  const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const declared = hasUtf8Bom ? undefined : declaredXmlEncoding(bytes)
  if (declared && declared !== 'utf-8' && declared !== 'utf8' && declared !== 'us-ascii' && declared !== 'ascii') {
    if (declared === 'utf-16le' || declared === 'utf-16') {
      try { return new TextDecoder('utf-16le', { fatal: true }).decode(bytes) }
      catch { throw new Error('SVG 声明为 UTF-16，但字节无法解析；请另存为 UTF-8 后重试') }
    }
    if (declared === 'utf-16be') {
      try { return new TextDecoder('utf-16be', { fatal: true }).decode(bytes) }
      catch { throw new Error('SVG 声明为 UTF-16BE，但字节无法解析；请另存为 UTF-8 后重试') }
    }
    throw new Error(`此 SVG 使用 ${declared.toUpperCase()} 编码，暂不支持直接导入；请另存为 UTF-8 编码后重试`)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('此 SVG 不是有效的 UTF-8 或 UTF-16 编码（可能是 Windows GBK/ANSI）；请另存为 UTF-8 编码后重试')
  }
}

/** Bound expansion before the XML parser sees compressed input. Feeding 1 KiB
 * compressed chunks also bounds transient inflater output before each callback. */
export function decodeSvgFileBytes(bytes: Uint8Array, compressed = false, maxBytes = 8 * 1024 * 1024): string {
  if (!bytes.length || bytes.length > maxBytes) throw new Error('SVG exceeds its byte budget')
  if (!compressed) return decodeSvgTextBytes(bytes)
  if (bytes.length < 18) throw new Error('Invalid SVGZ gzip header/trailer')
  const trailer = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 8, 8)
  if (trailer.getUint32(4, true) > maxBytes) throw new Error('Expanded SVGZ exceeds its byte budget')
  const parts: Uint8Array[] = []; let size = 0, crc = 0xffffffff
  const table = Array.from({ length: 256 }, (_, value) => { for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0 })
  const decoder = new Gunzip(chunk => {
    size += chunk.length
    if (size > maxBytes) throw new Error('Expanded SVGZ exceeds its byte budget')
    for (const byte of chunk) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8)
    parts.push(chunk.slice())
  })
  decoder.onmember = () => { throw new Error('SVGZ requires a single gzip member') }
  for (let at = 0; at < bytes.length; at += 1024) decoder.push(bytes.subarray(at, at + 1024), at + 1024 >= bytes.length)
  if (size !== trailer.getUint32(4, true) || ((crc ^ 0xffffffff) >>> 0) !== trailer.getUint32(0, true)) throw new Error('SVGZ gzip checksum or size mismatch')
  const result = new Uint8Array(size); let at = 0
  for (const part of parts) { result.set(part, at); at += part.length }
  return decodeSvgTextBytes(result)
}
