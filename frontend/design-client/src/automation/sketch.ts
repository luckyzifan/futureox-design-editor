import { hydrateDocumentValue, parseDocumentJson, serializeDocumentJson } from '../document-compact-json'
import { assertDocumentJson, documentCapacity } from '../document-capacity'
import { export_sketch_report_json, import_sketch_json } from '../generated/design-kernel/design_kernel'
import { kernelModuleReady } from '../kernel/module'
import { uid, validateDocument, type DesignDocument } from '../model'
import { emptySystem } from '../design-system'
import { isProtectedPage, userPages } from '../fig-document'
import { importNativeDocument } from './export'
import { base64ToBytes, bytesToBase64, canonicalBase64DecodedLength } from '../shared/encoding'
import { hasControlCharacters, wellFormed } from '../shared/text'
import { AutomationError, type AutomationContext, type AutomationExtension } from './types'
import { contextOptions, type DesignAutomationWarning } from './context'

/** The shared Rust codec enforces ZIP32, path/duplicate checks, CRCs, 4096
 * entries, 16 MiB per entry (40 MiB for document.json with inline fonts),
 * 64 MiB expansion and a 200:1 compression ceiling.
 * These are additional JSON transport/admission limits, not a second codec. */
export const SKETCH_LIMITS = Object.freeze({
  transferBytes: 32 * 1024 * 1024 - 64 * 1024,
  get documentBytes() { return documentCapacity().documentBytes },
})
const encoder = new TextEncoder()
const compatibility: DesignAutomationWarning = {
  code: 'SKETCH_COMPATIBILITY',
  message: 'This is an editable Sketch compatibility mapping, not a lossless archive roundtrip or a pixel-fidelity guarantee. Keep the original .sketch file; unsupported source fields, materials, layout, color management and interactions may differ or be omitted.',
}
const fonts: DesignAutomationWarning = {
  code: 'SKETCH_FONT_RESOURCES',
  message: 'Fonts without embedded resources, including the app default, depend on fonts available in the receiving app; substitution can change metrics and line breaks. Caller-authorized document fonts are embedded as official Sketch fontReferences with their original bytes.',
}
function hasUnembeddedTextFonts(document: DesignDocument) {
  const embedded = (id: string | undefined) => !!id && id !== 'default' && !!document.fonts?.[id]
  return Object.values(document.nodes).some(node => node.kind === 'text' &&
    (!embedded(node.textStyle?.fontId) || node.textRuns?.some(run => run.fontId !== undefined && !embedded(run.fontId))))
}
function requireKernel() {
  if (!kernelModuleReady()) throw new AutomationError('kernel_not_ready', 'The shared Sketch codec is not initialized; wait for the editor to finish loading')
}
function decodeArchive(value: unknown): Uint8Array {
  if (typeof value !== 'string' || !value.length || value.length > SKETCH_LIMITS.transferBytes || value.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(value))
    throw new AutomationError('invalid_params', 'Sketch import requires canonical base64 within the 32 MiB transfer budget (64 KiB reserved)')
  const paddingAt = value.indexOf('=')
  if (paddingAt !== -1 && !['=', '=='].includes(value.slice(paddingAt)))
    throw new AutomationError('invalid_params', 'Sketch base64 has invalid padding')
  // Reject noncanonical padding bits, not just non-base64 characters.
  if (canonicalBase64DecodedLength(value) === null) throw new AutomationError('invalid_params', 'Sketch base64 has noncanonical padding bits')
  const bytes = base64ToBytes(value)
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4)
    throw new AutomationError('invalid_document', 'Sketch input must be a real .sketch ZIP archive; SVG, JSON and .fig bytes are not Sketch files')
  return bytes
}
function readArchive(bytes: Uint8Array) {
  requireKernel()
  let json: string
  try { json = import_sketch_json(bytes) }
  catch (error) { throw new AutomationError('invalid_document', 'The shared Sketch codec rejected the archive', { reason: error instanceof Error ? error.message : String(error) }) }
  assertDocumentJson(json)
  return parseDocumentJson(json) as { document: DesignDocument; warnings: string[] }
}
function codecWarnings(messages: string[]): DesignAutomationWarning[] {
  return messages.map(message => ({ code: 'SKETCH_CODEC_NOTICE', message }))
}
export function sourceFontWarnings(document: DesignDocument): DesignAutomationWarning[] {
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata
  if (!metadata || typeof metadata !== 'object') return []
  const names = new Set<string>()
  let omitted = false
  for (const entry of Object.values(metadata)) {
    const encoded = entry?.bindings?.sketchSourceFonts
    if (typeof encoded !== 'string') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(encoded)
    } catch (error) {
      void error
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const source = parsed as { style?: unknown; fallbacks?: unknown; runs?: unknown }
    const candidates: unknown[] = [
      source.style,
      ...(Array.isArray(source.fallbacks) ? source.fallbacks : []),
      ...(source.runs && typeof source.runs === 'object' && !Array.isArray(source.runs) ? Object.values(source.runs) : []),
    ]
    for (const name of candidates) {
      if (typeof name !== 'string' || !name || names.has(name)) continue
      if (names.size >= 64 || name.length > 200) { omitted = true; continue }
      names.add(name)
    }
  }
  return names.size || omitted ? [{ code: 'SKETCH_SOURCE_FONTS', message: `Source font names before app-default substitution: ${[...names].sort().map(name => JSON.stringify(name)).join(', ')}.${omitted ? ' Additional names exceed the notice budget; inspect the original archive.' : ''}` }] : []
}

/** Pure whole-document decode for independent workspace copies. Unlike append,
 * preserve all admitted source containers and document-scoped graph identities.
 * No font activation, layout, editor mutation, filesystem or network access. */
export function decodeSketchImportCopy(base64: unknown) {
  const report = readArchive(decodeArchive(base64))
  if (!Array.isArray(report.warnings) || report.warnings.length > 253 ||
      report.warnings.some(message => typeof message !== 'string' || !message.length || message.length > 16384))
    throw new AutomationError('invalid_document', 'Invalid or oversized Sketch codec warnings')
  const warnings: DesignAutomationWarning[] = [{ ...compatibility }, ...codecWarnings(report.warnings), ...sourceFontWarnings(report.document)]
  if (hasUnembeddedTextFonts(report.document)) warnings.push({ ...fonts })
  if (encoder.encode(JSON.stringify(warnings)).byteLength > 65536)
    throw new AutomationError('response_limit', 'Sketch warnings exceed the 64 KiB notice budget')
  return { document: report.document, sourceFormat: 'sketch' as const, fidelity: 'compatibility' as const, lossless: false as const, warnings }
}

/** Binary import uses the same codec as the editor's file worker, then the
 * existing native append transaction. It never interprets SVG as Sketch or
 * fetches URLs, remote libraries or fonts. All mutation is staged so errors
 * leave both the caller's document and createdIds unchanged. */
export function importSketchDocument(document: DesignDocument, params: Record<string, unknown>, context: AutomationContext) {
  if (Object.keys(params).some(key => !['base64', 'name', 'pageId'].includes(key)))
    throw new AutomationError('invalid_params', 'Sketch import accepts base64, optional name and optional pageId only')
  if (params.name !== undefined && (typeof params.name !== 'string' || !params.name.trim() || params.name.length > 200 || hasControlCharacters(params.name) || !wellFormed(params.name)))
    throw new AutomationError('invalid_params', 'Sketch name must contain 1–200 valid Unicode characters without control characters')
  const explicitPageId = contextOptions({ pageId: params.pageId }, context.pageId).pageId
  const targetPageId = explicitPageId ?? userPages(document)[0]?.id
  if (targetPageId !== undefined && isProtectedPage(document, targetPageId))
    throw new AutomationError('protected_page', 'Cannot import a Sketch document into a protected or read-only library page')
  const report = readArchive(decodeArchive(params.base64))
  // The codec's imported-sketch identity is format-local. The destination
  // keeps its identity and importNativeDocument remaps all imported node IDs.
  report.document.id = uid()
  if (params.name !== undefined) report.document.name = params.name as string
  const draft = structuredClone(document)
  const stagedContext = { ...context, createdIds: [] as string[] }
  const imported = importNativeDocument(draft, { format: 'native-json', document: report.document, pageId: targetPageId }, stagedContext)
  // These two source records are node-local and contain no graph references.
  // Preserve exact native rotation/flip fields under the fresh node identity;
  // the shared exporter checks the stored matrix against current authored
  // geometry before reusing them. Never copy native symbol IDs or raw graphs.
  const sourceMetadata = report.document.designSystem?.sketchContainers?.nodeMetadata
  if (sourceMetadata && typeof sourceMetadata === 'object') {
    for (const [sourceId, entry] of Object.entries(sourceMetadata)) {
      const id = imported.nodeIdMap[sourceId]
      if (!id) continue
      const bindings = Object.fromEntries(['sketchSourceTransform', 'sketchSourceFonts']
        .filter(key => typeof entry?.bindings?.[key] === 'string')
        .map(key => [key, entry.bindings[key]]))
      if (!Object.keys(bindings).length) continue
      const system = draft.designSystem ??= emptySystem()
      const containers = system.sketchContainers ??= {}
      const metadata = containers.nodeMetadata ??= {}
      ;(metadata as Record<string, unknown>)[id] = { bindings, styleRefs: {} }
    }
  }
  const warnings: DesignAutomationWarning[] = [{ ...compatibility }, ...codecWarnings(report.warnings), ...sourceFontWarnings(report.document)]
  if (hasUnembeddedTextFonts(report.document)) warnings.push({ ...fonts })
  const omittedSourceContainers = Object.keys(report.document.designSystem?.sketchContainers ?? {}).sort()
  if (omittedSourceContainers.length) warnings.push({
    code: 'SKETCH_APPEND_SOURCE_METADATA',
    message: 'Append keeps editable nodes, remapped component references and node-local source transform/font records. Other opaque Sketch archive metadata and source-layout signatures are not merged; preserve the original archive for native-source fidelity.',
  })
  // Bound the final destination too: multiple individually small imports must
  // not evade the shared resource-aware document admission policy. The MCP
  // frame remains bounded independently of accumulated destination size.
  assertDocumentJson(serializeDocumentJson(draft))
  Object.assign(document, draft)
  context.createdIds.push(...stagedContext.createdIds)
  return { ...imported, sourceFormat: 'sketch', fidelity: 'compatibility', lossless: false, warnings, omittedSourceContainers }
}

/** Export the whole authored document through the existing WASM binary codec.
 * Reopen its actual bytes before returning them so a rejected archive is never
 * advertised as a successful export. No renderer or browser is involved. */
export function exportSketchDocument(document: DesignDocument) {
  requireKernel()
  validateDocument(document)
  const json = serializeDocumentJson(document)
  assertDocumentJson(json)
  const { bytes, warnings } = encodeSketchSnapshot(document, json)
  return {
    format: 'futureox.design-sketch.v1', sourceFormat: 'sketch', filename: 'design.sketch',
    mimeType: 'application/zip', encoding: 'base64', base64: bytesToBase64(bytes), bytes: bytes.byteLength,
    sourceDocumentId: document.id, sourceNodeCount: Object.keys(document.nodes).length,
    embeddedFontCount: Object.keys(document.fonts ?? {}).length,
    fidelity: 'compatibility', lossless: false, warnings,
  }
}

/** Encode and verify the already admitted authored snapshot. */
export function encodeSketchSnapshot(document: DesignDocument, json: string) {
  let bytes: Uint8Array, notices: string[]
  try {
    const [archive, report] = export_sketch_report_json(json)
    if (!(archive instanceof Uint8Array) || !Array.isArray(report) || report.some(item => typeof item !== 'string'))
      throw new Error('Invalid Sketch export report')
    bytes = archive
    notices = report
  }
  catch (error) { throw new AutomationError('unsupported_fidelity', 'The shared Sketch codec could not export this document', { reason: error instanceof Error ? error.message : String(error) }) }
  if (Math.ceil(bytes.byteLength / 3) * 4 > SKETCH_LIMITS.transferBytes)
    throw new AutomationError('response_limit', 'Sketch archive exceeds the 32 MiB base64 transfer budget (64 KiB reserved)')
  const reopened = readArchive(bytes)
  // Cold verification can replay the encoder's loss notices. Report each
  // distinct message once, in the order in which it was observed.
  const warnings = [{ ...compatibility }, ...codecWarnings([...new Set([...notices, ...reopened.warnings])])]
  if (hasUnembeddedTextFonts(document)) warnings.push({ ...fonts })
  return { bytes, warnings }
}

export const sketchExtensions: AutomationExtension[] = [
  { name: 'sketch.import', description: 'Append a real local Sketch ZIP supplied as base64 using the shared binary codec and native ID-remapping transaction. Returns editable nodeIdMap and explicit fidelity/font/source-metadata limitations. No network or filesystem access.', mutates: true,
    inputSchema: { type: 'object', required: ['base64'], properties: { base64: { type: 'string', minLength: 4, maxLength: SKETCH_LIMITS.transferBytes }, name: { type: 'string', minLength: 1, maxLength: 200 }, pageId: { type: 'string' } }, additionalProperties: false }, execute: importSketchDocument },
  { name: 'sketch.export', description: 'Export the whole authored document as a real Sketch ZIP through the shared binary codec, then verify it reopens. Preserves rigid placement; rejects scaled/sheared affine placement. Returns bounded base64 and explicit compatibility limitations; Embeds caller-authorized document font binaries using official fontReferences; unembedded/default fonts can substitute. Not a lossless Sketch or pixel-fidelity guarantee.', mutates: false,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, execute: exportSketchDocument },
]
