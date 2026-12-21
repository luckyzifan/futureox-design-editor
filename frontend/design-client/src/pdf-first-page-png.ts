import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { targetBounds } from './export'
import { import_pdf_report_json, VectorEngine } from './import-design-bytes'
import { validateDocument, uid } from './model'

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
