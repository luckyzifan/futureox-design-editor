import { gzipSync, Gunzip } from 'fflate'
import { SVGPathData } from 'svg-pathdata'
import { svgNumberList } from './svg-values'
import { decodeSvgTextBytes, validateSvgOptions } from './svg-export-schema'
export { SVG_OPTION_SCHEMA, validateSvgOptions, decodeSvgTextBytes, type SvgExportOptions } from './svg-export-schema'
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
export function svgFileBytes(source: string | Uint8Array, compression: 'none' | 'gzip' = 'none'): Uint8Array {
  validateSvgOptions({ compression })
  const bytes = typeof source === 'string' ? new TextEncoder().encode(source) : source
  return compression === 'gzip' ? gzipSync(bytes, { level: 6, mtime: 0 }) : bytes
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
