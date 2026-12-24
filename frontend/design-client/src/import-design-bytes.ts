import { assertDocumentBytes } from './document-capacity'
import { validateDocument } from './model'
import { parseDocumentJson } from './document-compact-json'
import { import_pdf_report_json, VectorEngine } from './generated/design-kernel/design_kernel'
import type { ImportedDesign } from './import-svg'

export { import_pdf_report_json, VectorEngine }

export type StructuredImportFormat = 'fd' | 'json' | 'svg' | 'svgz' | 'pdf'

/** Shared format admission for the owned import worker and the local fallback. */
export async function importDesignBytes(bytes: Uint8Array, format: StructuredImportFormat, name: string,
  mime: string, signal?: AbortSignal): Promise<ImportedDesign> {
  signal?.throwIfAborted()
  if (format === 'svg' || format === 'svgz') {
    const compressed = format === 'svgz'
    const expanded = compressed && bytes.length >= 18
      ? new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true) : bytes.length
    if (expanded > 8 * 1024 * 1024 || bytes.length > 8 * 1024 * 1024) {
      if (!['', 'image/svg+xml', 'application/gzip', 'application/x-gzip'].includes(mime))
        throw new Error('大型 SVG 文件 MIME 类型无效')
      const { importSvgArtifact } = await import('./import-svg-artifact')
      return importSvgArtifact(bytes, format, signal, name)
    }
    const { importSvg } = await import('./import-svg')
    const { decodeSvgFileBytes } = await import('./export-options')
    signal?.throwIfAborted()
    const result = importSvg(decodeSvgFileBytes(bytes, compressed), name)
    validateDocument(result.document)
    return result
  }
  if (format === 'pdf') {
    assertDocumentBytes(bytes.byteLength)
    signal?.throwIfAborted()
    if (bytes.length < 5 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]) !== '%PDF-')
      throw new Error('仅支持 PDF 兼容的 Illustrator（.ai）文件')
    const report = parseDocumentJson(import_pdf_report_json(bytes)) as { document: unknown; warnings?: string[] }
    const document = validateDocument(report.document)
    return { document, warnings: Array.isArray(report.warnings) ? report.warnings : [] }
  }
  assertDocumentBytes(bytes.byteLength)
  const binary = bytes[0] === 70 && bytes[1] === 88 && bytes[2] === 68 && bytes[3] === 75
  let json: string
  if (binary) {
    const { forma_decode_json } = await import('./generated/design-kernel/design_kernel')
    json = forma_decode_json(bytes)
  } else json = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const parsed = parseDocumentJson(json)
  if (!binary && format === 'json') {
    const { isWebClipperIr, importWebClipperIr } = await import('./import-web-ir')
    if (isWebClipperIr(parsed)) return importWebClipperIr(parsed, name)
  }
  return { document: validateDocument(parsed), warnings: [] }
}

/** Synchronous image-data admission check for plugin bundle resources. */
export function validatePluginImageDataUrl(dataUrl: string): void {
  const engine = new VectorEngine()
  try { engine.image_info(dataUrl) } finally { engine.free() }
}
