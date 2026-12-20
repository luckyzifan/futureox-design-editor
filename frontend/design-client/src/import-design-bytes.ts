import { assertDocumentBytes } from './document-capacity'
import { uid, validateDocument } from './model'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { import_pdf_report_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { targetBounds } from './export'
import type { ImportedDesign } from './import-svg'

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
    const { import_pdf_report_json } = await import('./generated/design-kernel/design_kernel')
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

/** Rasterize the first page of a bundled PDF to a transparent PNG data source.
 * This reuses the kernel PDF importer and CPU renderer; no native PDF bridge is
 * required on Windows, Linux, or macOS. */
export function rasterizePdfFirstPagePng(bytes: Uint8Array, maxEdge = 512): Uint8Array {
  const report = parseDocumentJson(import_pdf_report_json(bytes)) as { document: unknown }
  const raw = report.document as { id?: string; name?: string; pages?: { id: string; children: string[] }[]; nodes?: Record<string, { id: string; children?: string[]; [key: string]: unknown }> }
  // PDF import uses temporary readable ids; rewrite them to document UUIDs
  // before the normal renderer admission contract.
  const ids = new Map<string, string>()
  for (const old of Object.keys(raw.nodes ?? {})) ids.set(old, uid())
  for (const page of raw.pages ?? []) ids.set(page.id, uid())
  if (raw.nodes) {
    const remapped: Record<string, { id: string; children?: string[]; [key: string]: unknown }> = {}
    for (const [old, node] of Object.entries(raw.nodes)) {
      const id = ids.get(old) ?? uid()
      const next = { ...node, id, children: (node.children ?? []).map(child => ids.get(child) ?? child) }
      remapped[id] = next
    }
    raw.nodes = remapped
  }
  if (raw.pages) raw.pages = raw.pages.map(page => ({ ...page, id: ids.get(page.id) ?? uid(), children: page.children.map(child => ids.get(child) ?? child) }))
  raw.id = uid()
  raw.name = raw.name?.trim() || 'PDF resource'
  const document = validateDocument(raw)
  const page = document.pages[0]
  if (!page) throw new Error('PDF has no page')
  const bounds = targetBounds(document, page.id, { kind: 'page', padding: 0 })
  if (!(bounds.width > 0) || !(bounds.height > 0)) throw new Error('PDF page is empty')
  const scale = Math.min(1, maxEdge / Math.max(bounds.width, bounds.height))
  const engine = new VectorEngine()
  try {
    engine.load_document(serializeDocumentJson(document))
    const output = engine.render_region_png(JSON.stringify({
      pageId: page.id, bounds, scale, rasterProfile: document.rasterProfile ?? 'analytic',
    }))
    return output instanceof Uint8Array ? output : new Uint8Array(output)
  } finally { engine.free() }
}
