/** Zero-dependency SVG export option schema, validation, and text-encoding
 * decoder. Separated from `export-options.ts` so UI/schema callers do not pull
 * `fflate` or `svg-pathdata` into the main initial bundle. */
export type SvgExportOptions = {
  scale?: number
  precision?: number
  compression?: 'none' | 'gzip'
  textMode?: 'outlines' | 'editable'
  fontMode?: 'references' | 'embed'
  fontEmbeddingAllowed?: boolean
}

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
