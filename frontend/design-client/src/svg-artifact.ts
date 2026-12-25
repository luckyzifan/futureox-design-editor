import { kernelLayout } from './kernel/picking'
import { immutableDocument } from './immutable-document'
import type { DesignDocument } from './model'
import { scene } from './geometry'
import { svgSource } from './export'
import type { ExportTarget } from './export-metadata'
import { validateSvgOptions, svgFileBytes, type SvgExportOptions } from './export-options'
import { readKernelAsset } from './kernel/initialization'
import { EMBEDDED_FONT_WARNING, inspectSvgFont } from './svg-font-embedding'
import { EDITABLE_TEXT_WARNING } from './svg-editable-text'
import { bytesToBase64, utf8ByteLength } from './shared/encoding'
import { resourceLimits } from './resource-budget'

const svgLimits = resourceLimits()
export const SVG_ARTIFACT_LIMITS = Object.freeze({ fontBytes: svgLimits.maxDocumentFontTotalBytes, bytes: svgLimits.maxExportFileBytes, estimatedTransientBytes: Math.max(256 * 1024 * 1024, Math.floor(svgLimits.memoryBytes / 4)) })
const HAN_TEXT = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/
// Compare in base64 quanta without constructing a second whole font string.
function matchesFontBytes(data: string, bytes: Uint8Array) {
  if (data.length !== Math.ceil(bytes.length / 3) * 4) return false
  const step = 12 * 1024
  for (let offset = 0; offset < bytes.length; offset += step) {
    const encoded = bytesToBase64(bytes.subarray(offset, offset + step))
    if (!data.startsWith(encoded, offset / 3 * 4)) return false
  }
  return true
}
/** The only provider is a fixed bundled same-origin asset, never a font URL from a document. */
export type BundledFontProvider = (signal: AbortSignal) => Promise<Uint8Array>
export const bundledSvgFont: BundledFontProvider = signal => readKernelAsset('/fonts/NotoSansSC.ttf', SVG_ARTIFACT_LIMITS.fontBytes, signal)
export async function createSvgArtifact(
  document: DesignDocument,
  pageId: string,
  target: ExportTarget,
  input: SvgExportOptions,
  signal: AbortSignal,
  loadDefault: BundledFontProvider = bundledSvgFont,
  extra?: { includeIds?: boolean; simplifyStroke?: boolean },
) {
  const options = validateSvgOptions(input)
  signal.throwIfAborted()
  let doc = kernelLayout(document, immutableDocument(document) ? document : undefined)
  const selected = target.kind === 'selection' ? new Set(target.nodeIds) : undefined
  const entries = scene(doc,pageId).filter(e => !selected || selected.has(e.id) || e.ancestors.some(id => selected.has(id)))
  const used = new Set(entries.filter(e=>doc.nodes[e.id].kind === 'text').flatMap(e => { const n=doc.nodes[e.id]; return [n.textStyle?.fontId || 'default', ...(n.textStyle?.fallbacks || []), ...(n.textRuns || []).map(r=>r.fontId || n.textStyle?.fontId || 'default')] }))
  const hasExplicitDefault = used.has('default')
  // The bundled default is the CJK fallback face. Latin-only documents using a
  // local font never render it, so embedding 17.8 MiB here only wasted budget.
  if (entries.some(e=>{ const n=doc.nodes[e.id]; return n.kind === 'text' && HAN_TEXT.test(n.text) })) used.add('default')
  let embeddedFonts: DesignDocument['fonts']
  let decodedFontBytes = 0
  if (options.fontMode === 'embed') {
    const fonts: NonNullable<DesignDocument['fonts']> = {}
    for (const id of used) {
      if (id === 'default') continue
      const font=doc.fonts?.[id]
      if (!font) throw new Error(`Cannot embed unavailable local font: ${id}`)
      decodedFontBytes += inspectSvgFont(font.data,font.index,SVG_ARTIFACT_LIMITS.fontBytes).bytes
      if (decodedFontBytes > SVG_ARTIFACT_LIMITS.fontBytes) throw new Error(`SVG artifact fonts exceed ${Math.round(SVG_ARTIFACT_LIMITS.fontBytes / 1024 / 1024)} MiB`)
      fonts[id]=font
    }
    if (used.has('default')) {
      if (doc.fonts?.__svg_bundled_default) throw new Error('Reserved bundled SVG font ID conflicts with document font')
      const bytes = await loadDefault(signal)
      signal.throwIfAborted()
      const [only, second] = Object.values(fonts)
      // A sole explicitly chosen face already supplies the same glyphs as its
      // automatic fallback. Keep the fallback entry when it is explicitly used
      // or a different face needs it; never infer identity from a family name.
      if (hasExplicitDefault || second || only?.index !== 0 || !matchesFontBytes(only.data, bytes)) {
        if (bytes.length > SVG_ARTIFACT_LIMITS.fontBytes - decodedFontBytes) throw new Error(`SVG artifact fonts exceed ${Math.round(SVG_ARTIFACT_LIMITS.fontBytes / 1024 / 1024)} MiB including bundled default`)
        const data=bytesToBase64(bytes)
        inspectSvgFont(data,0,SVG_ARTIFACT_LIMITS.fontBytes)
        decodedFontBytes += bytes.length
        fonts.__svg_bundled_default={family:'Noto Sans SC',data,index:0}
      }
    }
    if (Object.keys(fonts).length > svgLimits.maxDocumentFonts) throw new Error(`SVG artifact exceeds ${svgLimits.maxDocumentFonts} fonts including bundled default`)
    embeddedFonts=fonts
  }
  // Bound multiple live string copies conservatively: source font bytes, base64
  // UTF-16, serialized XML UTF-16 and UTF-8 output. Blob storage is capped separately.
  const estimatedFontWorkingBytes=decodedFontBytes + Math.ceil(decodedFontBytes/3)*4*6
  if (estimatedFontWorkingBytes > SVG_ARTIFACT_LIMITS.estimatedTransientBytes) throw new Error('SVG artifact font working-memory budget exceeded')
  signal.throwIfAborted()
  let result: ReturnType<typeof svgSource>
  try { result=svgSource(doc,pageId,target,options.scale,options.precision,options.textMode,options.fontMode,options.fontEmbeddingAllowed,SVG_ARTIFACT_LIMITS.fontBytes,embeddedFonts,extra?.includeIds,extra?.simplifyStroke) }
  finally { if (doc !== document) kernelLayout(document) }
  if (result.issues.length) throw new Error(`SVG cannot preserve effects: ${result.issues.join(', ')}`)
  const sourceBytes=utf8ByteLength(result.source)
  if (sourceBytes > SVG_ARTIFACT_LIMITS.bytes || estimatedFontWorkingBytes + sourceBytes*2 > SVG_ARTIFACT_LIMITS.estimatedTransientBytes) throw new Error('SVG artifact exceeds byte or working-memory budget')
  signal.throwIfAborted()
  const bytes=svgFileBytes(result.source,options.compression)
  if (bytes.length > SVG_ARTIFACT_LIMITS.bytes) throw new Error(`SVG artifact exceeds ${Math.round(SVG_ARTIFACT_LIMITS.bytes / 1024 / 1024)} MiB`)
  signal.throwIfAborted()
  return {blob:new Blob([new Uint8Array(bytes).buffer],{type:'image/svg+xml'}),name:options.compression === 'gzip' ? 'design.svgz' : 'design.svg',bounds:result.box,options,decodedFontBytes,sourceBytes,estimatedFontWorkingBytes,warnings:options.textMode === 'editable' ? [{code:'SVG_EDITABLE_TEXT',message:options.fontMode === 'embed' ? EMBEDDED_FONT_WARNING : EDITABLE_TEXT_WARNING}] : []}
}
