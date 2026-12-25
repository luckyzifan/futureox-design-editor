import { parseDocumentJson, serializeDocumentJson } from '../document-compact-json'
import { resolveDocumentFontFamily } from '../font-family-resolution'
import { resourceLimits } from '../resource-budget'
import { assertDocumentJson } from '../document-capacity'
import { immutableDocument } from '../immutable-document'
import { EMBEDDED_FONT_WARNING } from '../svg-font-embedding'
import { hasLogic } from '../prototype-logic'
import { EDITABLE_TEXT_WARNING } from '../svg-editable-text'
import { importSvg } from '../import-svg-core'
import { SVG_OPTION_SCHEMA, validateSvgOptions, svgFileBytes, decodeSvgFileBytes, type SvgExportOptions } from '../export-options'
import { encodeDocumentBinary, decodeDocumentBinary } from '../kernel/binfmt'
import { svgSource } from '../export'
import { appendDocument } from '../append-document'
import { validateDocument } from '../model'
import { kernelLayout, kernelExportLayout, kernelExportPlan, kernelSvgPaths, prepareDocumentForEditing } from '../kernel/picking'
import { allParents, apply, bounds as pointBounds, boxPoints, intersectBounds, multiply, scene, shapeD, unionBounds } from '../geometry'
import { figmaSliceIncludesPageBackground, sliceExportTarget } from '../export-metadata'
import { stackOrder } from '../layer-order'
import { defaultTextStyle, type Bounds, type DesignDocument, type DesignNode, type Effect, type GridTrack, type Matrix, type Paint, type TextCase, type TextRun, type TextStyle } from '../model'
import { AutomationError, type AutomationExtension, type AutomationContext } from './types'
import {
  assetReference, boundedInteger, collectAssetReferences, contextEntries, contextOptions,
  safeWebUrl, type AssetReference, type ContextOptions, type DesignAutomationWarning,
} from './context'
import { individualStrokeWeights } from '../stroke-profile'
import { createScssColorSession } from './scss-export'
import { effectiveVariableModesForNode, variableValue } from '../design-system'
import { cssLinearGradient, cssRadialGradient } from './css-gradient'
import { base64ToBytes, bytesToBase64, utf8ByteLength } from '../shared/encoding'
import { svgColorWithAlphaParser } from '../svg-color'
import { sanitizeWebCodeSyntax, twTextDecoration } from '../tailwind-code-utils'

export type CodeExportOptions = Pick<ContextOptions, 'pageId' | 'nodeIds'> & {
  maxNodes?: number; syntax?: 'css' | 'scss'
  /** Selection-scoped previews normalize the selected roots to a local (0,0)
   * origin so a component authored off-origin stays inside the viewport.
   * Automation callers keep the authored parent coordinates by default. */
  localOrigin?: boolean
  /** Dev CSS may retain bound dimension custom-property references. */
  devLengthTokens?: boolean
  /** CSS-only consumers (Dev Mode) keep the box declaration fallback for
   * geometry that HTML renders as inline SVG, so copied CSS still carries the
   * layer's paints. The HTML package never uses both at once. */
  keepBoxPaint?: boolean
  /** Dev Mode CSS snippets may preserve safe custom-property references. Never enabled for standalone HTML exports. */
  devColorTokens?: boolean
  /** Explicit canvas region scope (custom region / canvas slice) so HTML
   * handoff captures the page content the region owns instead of the full page. */
  region?: CodeExportRegion
}
export type CodeExportRegion = {
  bounds: Bounds
  /** Authored slice axes transform; HTML uses the world-aligned AABB and emits the rotation warning. */
  transform?: Matrix
  sliceId?: string
  groupNodeId?: string
  backgroundColor?: string
  includesPageBackground?: boolean
}
export type CodeAsset = AssetReference & { path: string; emitted: boolean; dataUrl?: string }
const automationLimits = resourceLimits()
export const EXPORT_LIMITS = Object.freeze({ nodes: automationLimits.maxHtmlExportNodes, bytes: automationLimits.maxPreviewResponseBytes, nativeBytes: automationLimits.maxAutomationNativeBytes, embeddedAsset: automationLimits.maxFigImageBytes, embeddedTotal: automationLimits.maxClipboardPacketBytes, previewPixels: automationLimits.maxPreviewPixels })
const HTML_ESCAPE: Readonly<Record<string, string>> = Object.freeze({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})
const htmlEscape = (value: string) => value.replace(/[&<>"']/g, char => HTML_ESCAPE[char]!)
const CSS_STRING_NEEDS_ESCAPE = /[^A-Za-z\d _-]/gu
const cssString = (value: string) => `"${value.replace(CSS_STRING_NEEDS_ESCAPE, char => `\\${char.codePointAt(0)!.toString(16)} `)}"`
const number = (value: number) => {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) throw new AutomationError('invalid_params', 'Export contains invalid geometry')
  return String(Math.round(value * 1e6) / 1e6)
}
const px = (value: number) => `${number(value)}px`
/** True only when every subpath in SVG path data ends with a close command.
 * Checking just the trailing character misses mixed open/closed subpaths and
 * would double/clip an open stroke against a closed silhouette. */
function svgPathIsFullyClosed(d: string): boolean {
  const trimmed = d.trim()
  if (!trimmed) return false
  const subpaths = trimmed.split(/(?=[Mm])/).map(part => part.trim()).filter(Boolean)
  return subpaths.length > 0 && subpaths.every(part => /[Zz]$/.test(part))
}
function gradientBlurCssRadius(effect: Effect): number {
  const gradient = effect.gradientBlur
  if (!gradient) return Math.max(0, effect.radius)
  if (gradient.sketch) {
    const strongest = gradient.sketch.stops.reduce((max, stop) => Math.max(max, stop.strength), 0)
    return Math.max(0, effect.radius * strongest)
  }
  return Math.max(0, effect.radius * Math.max(gradient.startCount, gradient.endCount, 1))
}
function colorControlFilterTerms(controls: Effect['colorControls']): string[] {
  if (!controls) return []
  const terms: string[] = []
  if (controls.saturation !== 1) terms.push(`saturate(${number(controls.saturation * 100)}%)`)
  if (controls.brightness !== 0) terms.push(`brightness(${number((1 + controls.brightness) * 100)}%)`)
  if (controls.contrast !== 1) terms.push(`contrast(${number(controls.contrast * 100)}%)`)
  if (controls.hue !== 0) terms.push(`hue-rotate(${number((controls.hue * 180) / Math.PI)}deg)`)
  return terms
}
function variableCssToken(variable: { name?: string; codeSyntax?: { WEB?: string } } | undefined): string | undefined {
  const explicit = sanitizeWebCodeSyntax(variable?.codeSyntax?.WEB)
  if (explicit) return explicit
  const raw = variable?.name?.normalize('NFKC').trim()
  if (!raw) return undefined
  let slug = raw.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  if (!slug) return undefined
  if (/^\d/.test(slug)) slug = `color-${slug}`
  return `var(--${slug})`
}
function sketchFadeCssMask(fade: NonNullable<DesignNode['sketchFade']>, width: number, height: number): string {
  const clamp = (value: number) => Math.max(0, Math.min(1, value))
  if (fade.radial) {
    const dx = (fade.to[0] - fade.from[0]) * width
    const dy = (fade.to[1] - fade.from[1]) * height
    const ratio = fade.ellipse || 1
    let rx = Math.abs(dx), ry = Math.abs(dx * ratio)
    if (Math.abs(dy) > 1e-9) {
      if (Math.abs(dx) <= 1e-9) { rx = Math.abs(dy * ratio); ry = Math.abs(dy) }
      else { rx = Math.hypot(dx, dy * ratio); ry = Math.hypot(dy, dx * ratio) }
    }
    const rxPercent = width > 0 ? (rx / width) * 100 : 50
    const ryPercent = height > 0 ? (ry / height) * 100 : 50
    const stops = fade.stops.map(stop => `rgba(0,0,0,${number(clamp(stop.alpha))}) ${number(stop.position * 100)}%`).join(',')
    return `radial-gradient(ellipse ${number(rxPercent)}% ${number(ryPercent)}% at ${number(fade.from[0] * 100)}% ${number(fade.from[1] * 100)}%,${stops})`
  }
  const dx = (fade.to[0] - fade.from[0]) * width
  const dy = (fade.to[1] - fade.from[1]) * height
  const length = Math.hypot(dx, dy)
  if (!(length > 0)) {
    const stops = fade.stops.map(stop => `rgba(0,0,0,${number(clamp(stop.alpha))}) ${number(stop.position * 100)}%`).join(',')
    return `linear-gradient(0deg,${stops})`
  }
  const ux = dx / length, uy = dy / length
  const angle = number(((Math.atan2(ux, -uy) * 180) / Math.PI + 360) % 360)
  const lineLength = Math.abs(width * ux) + Math.abs(height * uy)
  const p0x = fade.from[0] * width, p0y = fade.from[1] * height
  const base = lineLength > 0 ? 0.5 + ((p0x - width / 2) * ux + (p0y - height / 2) * uy) / lineLength : 0
  const scale = lineLength > 0 ? length / lineLength : 1
  const stops = fade.stops.map(stop => `rgba(0,0,0,${number(clamp(stop.alpha))}) ${number((base + stop.position * scale) * 100)}%`).join(',')
  return `linear-gradient(${angle}deg,${stops})`
}
const TRANSPARENT_GRADIENT = 'linear-gradient(transparent,transparent)'
// True in the engines that fade a single background layer; false in Firefox.
const CROSS_FADE = 'background-image:-webkit-cross-fade(url(a.png),url(b.png),0%)'
const NAMED_COLORS = new Set('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen currentcolor transparent'.split(' '))
// rgb()/hsl() channel values may use exponent notation, e.g. 1e2 or 1e-2.
const CSS_NUMBER = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?%?'
const CSS_FUNCTION_COLOR = new RegExp(`^(?:rgb|rgba|hsl|hsla)\\(\\s*${CSS_NUMBER}(?:[\\s,]+${CSS_NUMBER}){2,3}\\s*(?:/\\s*${CSS_NUMBER}\\s*)?\\)$`, 'i')
const CSS_COLOR_SPACE = /^color\((?:srgb|display-p3)\s+[\d.eE+\-\s/]+\)$/
const HEX_COLOR = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i
function cssColor(value: string): string | undefined {
  if (HEX_COLOR.test(value)) return value.toLowerCase()
  const lower = value.toLowerCase()
  if (NAMED_COLORS.has(lower)) return lower
  if (CSS_FUNCTION_COLOR.test(value)) return value
  if (CSS_COLOR_SPACE.test(value)) return value
  return undefined
}
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
  }, 2)
}
export function exportNativeDocument(document: DesignDocument) {
  const content = stableJson(document)
  const bytes = utf8ByteLength(content)
  if (utf8ByteLength(JSON.stringify(content)) > EXPORT_LIMITS.nativeBytes) throw new AutomationError('invalid_params', 'Native document exceeds the 32 MiB automation transfer budget (64 KiB reserved); use the existing native file export')
  return { format: 'futureox.design-document.v1', nativeFormat: 'native-json', encoding: 'utf8', mimeType: 'application/json', filename: 'design.json', content, bytes, schemaVersion: document.schemaVersion, lossless: true }
}
export function exportBinaryDocument(document: DesignDocument) {
  const bytes = encodeDocumentBinary(document)
  // Reserve room for the response envelope; base64 expands actual binfmt bytes.
  if (Math.ceil(bytes.byteLength / 3) * 4 > EXPORT_LIMITS.nativeBytes) throw new AutomationError('response_limit', 'Native .fd exceeds the 32 MiB automation transfer budget (64 KiB reserved); use the existing native file export')
  return { format: 'futureox.design-document.v1', nativeFormat: 'fd', encoding: 'base64', mimeType: 'application/vnd.futureox-desgin', filename: 'design.fd', base64: bytesToBase64(bytes), bytes: bytes.byteLength, schemaVersion: document.schemaVersion, lossless: true }
}
function assertSafeImportTree(value: unknown) {
  const pending = [value]; let visited = 0
  while (pending.length) {
    const next = pending.pop()
    if (++visited > 1000000) throw new AutomationError('invalid_params', 'Import exceeds structural budget')
    if (!next || typeof next !== 'object') continue
    for (const [key, item] of Object.entries(next)) {
      if (['__proto__', 'constructor'].includes(key)) throw new AutomationError('invalid_params', `Unsafe import key: ${key}`)
      pending.push(item)
    }
  }
}
/** Shared bounded native decoding only. Callers choose native storage admission
 * or editing preparation; decoding never switches fonts, appends or activates. */
export function decodeNativeImportDocument(params: Record<string, unknown>): unknown {
  if (!['native-json', 'fd'].includes(String(params.format))) throw new AutomationError('unsupported_format', 'document.import supports fd and native-json append only; HTML cannot be losslessly imported')
  let value: unknown
  if (params.format === 'fd') {
    if (params.content !== undefined || params.document !== undefined || typeof params.base64 !== 'string') throw new AutomationError('invalid_params', 'fd import requires base64 only')
    const paddingAt = params.base64.indexOf('=')
    if (!params.base64.length || params.base64.length > EXPORT_LIMITS.nativeBytes || params.base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(params.base64) || (paddingAt !== -1 && !['=', '=='].includes(params.base64.slice(paddingAt)))) throw new AutomationError('invalid_params', 'Invalid or oversized fd base64')
    // Avoid materializing one JS array element per byte of a large FD.
    const bytes = base64ToBytes(params.base64)
    try { value = decodeDocumentBinary(bytes) } catch (error) { throw new AutomationError('invalid_document', 'Invalid .fd binary or checksum', { reason: error instanceof Error ? error.message : String(error) }) }
  } else {
    if (params.base64 !== undefined || (params.content === undefined) === (params.document === undefined)) throw new AutomationError('invalid_params', 'Provide exactly one of content or document for native-json')
    if (params.content !== undefined && typeof params.content !== 'string') throw new AutomationError('invalid_params', 'content must be native JSON text')
    const encoded = params.content as string | undefined ?? JSON.stringify(params.document)
    if (!encoded || utf8ByteLength(encoded) > EXPORT_LIMITS.nativeBytes) throw new AutomationError('invalid_params', 'Import exceeds the 32 MiB transfer budget (64 KiB reserved)')
    try { value = parseDocumentJson(encoded) } catch { throw new AutomationError('invalid_params', 'Import is not valid JSON') }
  }
  assertSafeImportTree(value)
  // FD wire framing remains bounded; expanded authored data uses the same
  // resource allowance as the editor, not the MCP packet byte ceiling.
  assertDocumentJson(serializeDocumentJson(value))
  return value
}
/** Append through the existing importer; preserve identity and remap the graph. */
export function importNativeDocument(document: DesignDocument, params: Record<string, unknown>, context: AutomationContext) {
  const value = decodeNativeImportDocument(params)
  const options = contextOptions({ pageId: params.pageId }, context.pageId)
  const source = prepareDocumentForEditing(value)
  let draft = structuredClone(document)
  const previousIds = new Set(Object.keys(draft.nodes))
  const rootIds = appendDocument(draft, source, options.pageId!)
  // Instance descendants derive IDs from their newly remapped owner. Resolve
  // them before building the public mapping, just as the commit boundary does.
  draft = prepareDocumentForEditing(draft)
  validateDocument(draft)
  const nodeIdMap: Record<string, string> = Object.create(null)
  const pages = source.pages.filter(p => p.children.length)
  const pending = pages.flatMap((page, index) => page.children.map((id, i) => [id, draft.nodes[rootIds[index]].children[i]] as const))
  while (pending.length) {
    const [oldId, newId] = pending.pop()!
    if (Object.hasOwn(nodeIdMap, oldId)) continue
    nodeIdMap[oldId] = newId
    source.nodes[oldId].children.forEach((id, index) => pending.push([id, draft.nodes[newId].children[index]]))
  }
  const createdIds = Object.keys(draft.nodes).filter(id => !previousIds.has(id))
  Object.assign(document, draft)
  context.createdIds.push(...createdIds)
  return { format: 'futureox.design-import.v1', mode: 'append', documentId: document.id, pageId: options.pageId, rootIds, nodeIdMap, createdIds }
}
function codeOptions(params: Record<string, unknown>, pageId?: string): CodeExportOptions {
  const options = contextOptions({ pageId: params.pageId, nodeIds: params.nodeIds }, pageId)
  if (params.syntax !== undefined && params.syntax !== 'css' && params.syntax !== 'scss') throw new AutomationError('invalid_params', 'syntax must be css or scss')
  return { pageId: options.pageId, nodeIds: options.nodeIds, maxNodes: boundedInteger(params.maxNodes, Math.min(resourceLimits().maxCodegenNodes, EXPORT_LIMITS.nodes), 1, EXPORT_LIMITS.nodes, 'maxNodes'), ...(params.syntax === 'scss' ? { syntax: 'scss' as const } : {}) }
}
/** Semantic, editable HTML, not a screenshot renderer. Resolved kernel layout,
 * component materialization and token values remain the source of truth. Every
 * approximation has an explicit fidelity warning instead of a silent fallback. */
export function exportDesignCode(document: DesignDocument, input: CodeExportOptions = {}) {
  return generateDesignCode(document, input)
}

/** Developer snippets preserve numeric binding syntax; standalone export remains literal. */
export function exportDevCssCode(document: DesignDocument, input: CodeExportOptions = {}) {
  return exportDesignCode(document, { ...input, devLengthTokens: input.syntax !== 'scss' })
}

type SliceExportScope = {
  ids: string[]
  region: Bounds
  backgroundColor?: string
  includesPageBackground: boolean
  captures: Array<{ bounds: Bounds; groupId?: string }>
  rotated: boolean
}

/** A Sketch slice marks a canvas region; it is not a layer container. Selecting
 * one therefore scopes the export to the page content that the slice captures,
 * instead of emitting a `display:none` marker with no subtree. */
function sliceExportScope(document: DesignDocument, nodeIds: readonly string[] | undefined): SliceExportScope | undefined {
  if (!nodeIds?.length) return
  const slices: DesignNode[] = []
  for (const id of nodeIds) {
    const node = document.nodes[id]
    if (!node || node.kind !== 'slice') return
    slices.push(node)
  }
  const captures: SliceExportScope['captures'] = []
  let backgroundColor: string | undefined, rotated = false
  for (const node of slices) {
    const target = sliceExportTarget(document, node.id)
    const transform = target.transform
    // A rotated slice keeps its authored axes for native export. HTML has one
    // scene rectangle, so its world AABB is the honest viewport here.
    const bounds = transform
      ? pointBounds(boxPoints(target.bounds).map(point => apply(transform, point)))
      : target.bounds
    captures.push({ bounds, groupId: target.groupNodeId })
    if (transform) rotated = true
    backgroundColor ??= target.backgroundColor
  }
  const region = unionBounds(captures.map(capture => capture.bounds))
  if (![region.x, region.y, region.width, region.height].every(Number.isFinite)) return
  return {
    ids: slices.map(node => node.id), region,
    ...(backgroundColor ? { backgroundColor } : {}),
    includesPageBackground: slices.some(node => figmaSliceIncludesPageBackground(document, node)),
    captures, rotated,
  }
}

/** An explicit custom region / canvas slice captures the same page layers as a
 * selected slice, but its viewport comes from the panel's region fields. */
function regionExportScope(region: CodeExportRegion): SliceExportScope {
  const bounds = region.bounds
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0)
    throw new AutomationError('invalid_params', 'Export region must have finite positive bounds')
  // Native exports keep a rotated slice in its own axes; HTML has one
  // axis-aligned scene rectangle, so it uses the world AABB explicitly.
  const transform = region.transform
  const captureBounds = transform
    ? pointBounds(boxPoints(bounds).map(point => apply(transform, point)))
    : bounds
  if (![captureBounds.x, captureBounds.y, captureBounds.width, captureBounds.height].every(Number.isFinite) || captureBounds.width <= 0 || captureBounds.height <= 0)
    throw new AutomationError('invalid_params', 'Export region must have finite positive bounds')
  return {
    ids: region.sliceId ? [region.sliceId] : [],
    region: { x: captureBounds.x, y: captureBounds.y, width: captureBounds.width, height: captureBounds.height },
    ...(region.backgroundColor ? { backgroundColor: region.backgroundColor } : {}),
    includesPageBackground: Boolean(region.includesPageBackground),
    captures: [{ bounds: { x: captureBounds.x, y: captureBounds.y, width: captureBounds.width, height: captureBounds.height }, ...(region.groupNodeId ? { groupId: region.groupNodeId } : {}) }],
    rotated: Boolean(region.transform),
  }
}

/** Page-level roots and intersecting node IDs for a slice capture.
 * Roots stay in their authored page coordinates so nested transforms, clipping
 * and paint survive, while non-intersecting sibling subtrees (such as text
 * outside the slice bounds) are pruned before HTML/CSS/manifest serialization
 * instead of merely hidden by overflow clipping (#3049). */
function sliceContentSelection(document: DesignDocument, pageId: string, scope: SliceExportScope): {
  roots: string[]
  includedIds: Set<string>
  prunedParents: Set<string>
} {
  const page = document.pages.find(item => item.id === pageId)
  if (!page) return { roots: [], includedIds: new Set(), prunedParents: new Set() }
  const sceneEntries = scene(document, pageId)
  const ancestorsById = new Map<string, readonly string[]>()
  for (const entry of sceneEntries) {
    ancestorsById.set(entry.id, entry.ancestors)
  }
  const includedIds = new Set<string>()
  const keepSubtree = (id: string) => {
    if (includedIds.has(id)) return
    const n = document.nodes[id]
    if (!n || !n.visible || n.kind === 'slice') return
    includedIds.add(id)
    for (const childId of n.children) keepSubtree(childId)
  }
  const keepAncestors = (id: string) => {
    const ancestors = ancestorsById.get(id) ?? []
    for (const ancestorId of ancestors) {
      const ancestor = document.nodes[ancestorId]
      if (ancestor && ancestor.visible && ancestor.kind !== 'slice') {
        includedIds.add(ancestorId)
      }
    }
  }
  for (const entry of sceneEntries) {
    const node = document.nodes[entry.id]
    if (!node || !node.visible || node.kind === 'slice') continue
    // Pad slightly for visible strokes/shadows/blurs that extend past nominal
    // geometry bounds without pulling in unrelated siblings outside the slice.
    let pad = 0
    for (const s of node.strokes) {
      if (s.visible && s.paint.visible && Number.isFinite(s.width)) pad = Math.max(pad, s.width)
    }
    for (const e of node.effects) {
      if (!e.visible) continue
      const r = Number.isFinite(e.radius) ? Math.abs(e.radius) : 0
      const spread = Number.isFinite(e.spread) ? Math.abs(e.spread) : 0
      const ox = Number.isFinite(e.x) ? Math.abs(e.x) : 0
      const oy = Number.isFinite(e.y) ? Math.abs(e.y) : 0
      pad = Math.max(pad, r + spread + Math.max(ox, oy))
    }
    const paintedBox: Bounds = pad > 0
      ? { x: entry.bounds.x - pad, y: entry.bounds.y - pad, width: entry.bounds.width + pad * 2, height: entry.bounds.height + pad * 2 }
      : entry.bounds
    // The union sizes the output viewport. A layer must belong to a real
    // capture, including that particular slice's optional parent constraint.
    if (!scope.captures.some(({ bounds, groupId }) =>
      (!groupId || groupId === entry.id || entry.ancestors.includes(groupId)) &&
      intersectBounds(paintedBox, bounds) !== null)) continue
    // Include this intersecting node and its ancestor chain. If it is a boolean
    // composite, also keep its operands so SVG boolean geometry still computes.
    // Ordinary containers (frame/group/section) do NOT automatically pull in
    // non-intersecting children; each child must intersect the slice itself.
    includedIds.add(entry.id)
    keepAncestors(entry.id)
    if (node.booleanOperation) {
      for (const childId of node.children) keepSubtree(childId)
    }
  }
  const roots = page.children.filter(id => includedIds.has(id))
  const prunedParents = new Set<string>()
  for (const id of includedIds) {
    const node = document.nodes[id]
    if (!node || !node.children.length) continue
    if (node.children.some(childId => {
      const child = document.nodes[childId]
      return !!child && child.visible && child.kind !== 'slice' && !child.mask && !includedIds.has(childId)
    })) {
      prunedParents.add(id)
    }
  }
  return { roots, includedIds, prunedParents }
}

/** Resolve an explicit region or selected-slice scope for both the HTML and
 * Tailwind handoff. The returned roots and included set keep authored page
 * coordinates while pruning layers outside the captured region. */
export type CodeExportRegionScope = {
  pageId: string
  roots: string[]
  includedIds: ReadonlySet<string>
  bounds: Bounds
  backgroundColor?: string
  includesPageBackground: boolean
  sliceIds: string[]
  pageBackground?: string
}
export function resolveCodeExportRegionScope(
  document: DesignDocument,
  input: Pick<CodeExportOptions, 'pageId' | 'nodeIds' | 'region'>,
): CodeExportRegionScope | undefined {
  const resolved = resolveAutomationLayout(document)
  const scope = sliceExportScope(resolved, input.nodeIds) ?? (input.region ? regionExportScope(input.region) : undefined)
  if (!scope) return undefined
  const page = resolved.pages.find(item => item.id === (input.pageId ?? resolved.pages[0]?.id))
  if (!page) throw new AutomationError('invalid_params', 'Page does not exist')
  const selection = sliceContentSelection(resolved, page.id, scope)
  return {
    pageId: page.id,
    roots: selection.roots,
    includedIds: selection.includedIds,
    bounds: { ...scope.region },
    ...(scope.backgroundColor ? { backgroundColor: scope.backgroundColor } : {}),
    includesPageBackground: scope.includesPageBackground,
    sliceIds: scope.ids,
    ...(page.background ? { pageBackground: page.background } : {}),
  }
}

/** The menu and the automation export share the same resolved properties.
 * Collect declarations before they are bundled with HTML-only selectors. */
const resolveAutomationLayout = (document: DesignDocument) =>
  kernelLayout(document, immutableDocument(document) ? document : undefined)
function generateDesignCode(document: DesignDocument, input: CodeExportOptions,
    collect?: (node:DesignNode,declarations:readonly string[],border?:string)=>void, declarationOnly = false) {
  const options = codeOptions(input as Record<string, unknown>)
  const maxDepth = declarationOnly ? 0 : 64
  // An explicit region is bounded after intersecting page layers are pruned;
  // checking the whole page budget first would reject large canvases whose
  // region only owns a handful of nodes.
  let sourceContext: ReturnType<typeof contextEntries> | undefined
  if (!input.region) {
    sourceContext = contextEntries(document, { ...options, maxDepth, limit: EXPORT_LIMITS.nodes })
    if (!declarationOnly && sourceContext.omittedByDepth) throw new AutomationError('invalid_params', 'Code export exceeds 64 levels; select a smaller subtree')
    if (sourceContext.entries.length > options.maxNodes!) throw new AutomationError('invalid_params', `Code export exceeds maxNodes (${options.maxNodes}); select a smaller subtree`)
  }
  const resolved = resolveAutomationLayout(document)
  const sliceScope = sliceExportScope(resolved, options.nodeIds) ?? (input.region ? regionExportScope(input.region) : undefined)
  const scopePage = sliceScope
    ? resolved.pages.find(item => item.id === (options.pageId ?? resolved.pages[0]?.id)) : undefined
  if (sliceScope && !scopePage) throw new AutomationError('invalid_params', 'Page does not exist')
  // A slice capture needs the page layers under its region, not the marker
  // node itself. Keep page-level roots so every authored coordinate space and
  // clip survives; an empty region stays an empty bounded scene.
  const sliceSelection = sliceScope && scopePage ? sliceContentSelection(resolved, scopePage.id, sliceScope) : undefined
  const scopedIds = sliceSelection?.roots
  const emptySliceScope = Boolean(sliceScope && sliceSelection && !sliceSelection.roots.length)
  const resolvedContext = emptySliceScope ? undefined
    : !sliceScope && sourceContext && resolved === document ? sourceContext
    : contextEntries(resolved, {
      ...options,
      ...(scopedIds?.length ? { nodeIds: scopedIds } : sliceScope ? { nodeIds: sliceScope.ids } : {}),
      maxDepth, limit: EXPORT_LIMITS.nodes,
    })
  const page = resolvedContext?.page ?? scopePage!
  const omittedByDepth = resolvedContext?.omittedByDepth ?? 0
  const entries = resolvedContext
    ? sliceScope
      ? resolvedContext.entries.filter(entry => entry.node.kind !== 'slice' && (sliceSelection?.includedIds.has(entry.node.id) ?? false))
      : resolvedContext.entries
    : []
  const roots = resolvedContext
    ? sliceScope
      ? resolvedContext.roots.filter(id => resolved.nodes[id]?.kind !== 'slice' && (sliceSelection?.includedIds.has(id) ?? false))
      : resolvedContext.roots
    : []
  const slicePrunedParents = sliceSelection?.prunedParents ?? new Set<string>()
  if (entries.length > options.maxNodes! || (!declarationOnly && omittedByDepth)) throw new AutomationError('invalid_params', 'Resolved component subtree exceeds export limits; select a smaller subtree')
  const warnings: DesignAutomationWarning[] = []
  const warnedKeys = new Set<string>()
  const warn = (code: string, message: string, nodeId?: string) => {
    const key = `${code}\0${nodeId ?? ''}`
    if (warnedKeys.has(key)) return
    warnedKeys.add(key)
    warnings.push({ code, message, ...(nodeId ? { nodeId } : {}) })
  }
  if (sliceScope) {
    const id = sliceScope.ids.length === 1 ? sliceScope.ids[0] : undefined
    warn('SLICE_EXPORT_REGION', sliceScope.ids.length
      ? 'The export includes visible layers inside the slice and omits the marker.'
      : 'The export includes visible layers inside the region and omits content outside it.', id)
    if (sliceScope.rotated) warn('SLICE_ROTATION_APPROXIMATION', 'A rotated slice exports its world-aligned bounding box as the scene viewport; use PNG/SVG for the exact rotated region.', id)
    if (sliceScope.ids.length > 1) warn('MULTIPLE_SLICE_SCOPE', 'Selected slices share a single HTML viewport. Layers must intersect at least one slice.', id)
  } else if (options.nodeIds?.some(id => resolved.nodes[id]?.kind === 'slice'))
    warn('MIXED_SLICE_SCOPE', 'A slice selected together with other layers stays a hidden marker. Export the slice alone to capture its region content.')
  const textTransformCss = (textCase: TextCase) => {
    if (textCase === 'smallCaps') return 'text-transform:none;font-variant-caps:small-caps'
    if (textCase === 'smallCapsForced') return 'text-transform:none;font-variant-caps:all-small-caps'
    return `text-transform:${{ original: 'none', upper: 'uppercase', lower: 'lowercase', title: 'capitalize' }[textCase]};font-variant-caps:normal`
  }
  const textTransform = (textCase: TextCase, nodeId: string) => {
    if (textCase === 'title')
      warn('TEXT_CASE_APPROXIMATION', 'Browser capitalization may preserve uppercase letters that the native title case lowers.', nodeId)
    return textTransformCss(textCase)
  }
  warn('APPROXIMATE_HTML', 'HTML/CSS is an editable approximation. Use preview.capture or native export for renderer-faithful pixels; no pixel-equivalence claim is made.')
  if (document.colorManagement) warn('COLOR_MANAGEMENT', 'Browser CSS does not reproduce native HDR, tone mapping or color-managed compositing.')
  if (document.animations?.length || document.prototype) warn('INTERACTIONS_NOT_EXPORTED', 'Animation timelines and prototype interactions remain in the native document; no executable script is generated.')
  if (Object.values(document.prototype?.interactions || {}).some(events => events.some(e => hasLogic(e.actions) || hasLogic(e.endActions ?? [])))) warn('PROTOTYPE_LOGIC_NOT_EXPORTED', 'Typed expressions, nested branches and runtime variable assignments run only in the native Web/Electron prototype preview. HTML/CSS export is static; native .fd retains this logic.')
  const assetIdentities = new Map<string, string>()
  const assets = collectAssetReferences(entries, assetIdentities).map<CodeAsset>(asset => ({ ...asset, path: `assets/${asset.id}.${asset.mediaType?.split('/')[1] === 'jpeg' ? 'jpg' : asset.mediaType?.split('/')[1] ?? 'image'}`, emitted: false }))
  const assetsById = new Map(assets.map(asset => [asset.id, asset]))
  const portableAssetPath = (asset: CodeAsset | undefined) =>
    asset?.source === 'embedded' && asset.dataUrl && /^assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpg|webp|gif|avif)$/.test(asset.path)
      ? asset.path : undefined
  const usePortableAsset = (asset: CodeAsset | undefined) => {
    const path = portableAssetPath(asset)
    if (path && asset) asset.emitted = true
    return path
  }
  let embeddedBytes = 0
  for (const { node } of entries) for (const paint of [...node.fills, ...node.strokes.map(s => s.paint)]) {
    if (!paint.image) continue
    const asset = assetsById.get(assetReference(paint.image, node.id, paint.id, assetIdentities).id)
    if (!asset) continue
    if (asset.source === 'embedded') {
      if (asset.dataUrl !== undefined) continue
      if (paint.image.length <= EXPORT_LIMITS.embeddedAsset && embeddedBytes + paint.image.length <= EXPORT_LIMITS.embeddedTotal) {
        asset.dataUrl = paint.image
        embeddedBytes += paint.image.length
      } else warn('ASSET_NOT_EMBEDDED', 'Image source is not portable or exceeds inline limits. The manifest identifies the original node/paint; retrieve it from the native document.', node.id)
    } else if (asset.source === 'remote') { asset.emitted = true }
    else warn(asset.source === 'unsafe' ? 'UNSAFE_ASSET_URL' : 'ASSET_NOT_EMBEDDED', 'Image source is not portable or exceeds inline limits. The manifest identifies the original node/paint; retrieve it from the native document.', node.id)
  }
  const nodeIdMap: Record<string, { elementId: string; selector: string }> = Object.create(null)
  entries.forEach(({ node }, index) => { nodeIdMap[node.id] = { elementId: `design-node-${index + 1}`, selector: `#design-node-${index + 1}` } })
  const rules: { css: string; scss: string; nodeId?: string }[] = []
  const pushRule = (css: string, scss = css, nodeId?: string) => rules.push({ css, scss, nodeId })
  for (const rule of ['*{box-sizing:border-box}', 'html,body{margin:0;padding:0}', '.design-scene{position:relative;isolation:isolate}', '.design-scene-content{position:absolute;left:0;top:0;width:0;height:0}', '.design-node{position:absolute;left:0;top:0;transform-origin:0 0}', '.design-flow-item{position:relative;flex-shrink:0}', '.design-text{margin:0;white-space:pre-wrap;overflow-wrap:normal}', '.design-vector{position:absolute;left:0;top:0;display:block;width:100%;height:100%;overflow:visible;pointer-events:none}']) pushRule(rule)
  const included = new Set(entries.map(e => e.node.id))
  const safeColor = (value: string, nodeId: string) => {
    const safe = cssColor(value)
    if (!safe) warn('UNSUPPORTED_COLOR', 'Unrecognized color syntax was omitted for safe CSS export.', nodeId)
    return safe
  }
  const paintOpacityColor = (color: string, opacity: number, percent?: string) => {
    const alpha = Math.max(0, Math.min(1, opacity))
    if (alpha === 1) return color
    // `color-mix(in srgb, …)` clamps wide-gamut paints to sRGB. Compose alpha in
    // the authored color space instead so Display-P3 keeps its gamut.
    const colorSpace = /^color\(\s*(display-p3|srgb)\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+))?\s*\)$/i.exec(color)
    if (colorSpace) {
      const space = colorSpace[1].toLowerCase()
      const authored = colorSpace[5] === undefined ? 1 : Number(colorSpace[5])
      if (Number.isFinite(authored)) {
        const composed = alpha * authored
        return `color(${space} ${colorSpace[2]} ${colorSpace[3]} ${colorSpace[4]} / ${number(Math.round(composed * 1e6) / 1e6)})`
      }
    }
    return `color-mix(in srgb, ${color} ${percent ?? `${number(alpha * 100)}%`}, transparent)`
  }
  const parseSvgColor = svgColorWithAlphaParser()
  const svgColor = (value: string, nodeId: string): string | undefined => {
    const safe = safeColor(value, nodeId)
    if (!safe) return undefined
    try {
      const parsed = parseSvgColor(safe)
      if (parsed.alpha === 1) return parsed.color
      if (parsed.color.startsWith('#')) {
        const r = parseInt(parsed.color.slice(1, 3), 16), g = parseInt(parsed.color.slice(3, 5), 16), b = parseInt(parsed.color.slice(5, 7), 16)
        return `rgba(${r},${g},${b},${number(parsed.alpha)})`
      }
      return parsed.color.replace(/\)$/, ` / ${number(parsed.alpha)})`)
    } catch {
      warn('UNSUPPORTED_COLOR', 'A color outside the strict SVG bundle grammar was omitted.', nodeId)
      return undefined
    }
  }
  const scssSession = options.syntax === 'scss' ? createScssColorSession(resolved, cssColor, {
    colorMismatch: () => warn('SCSS_COLOR_MISMATCH', 'A bound fill color did not match its resolved variable, so that declaration stayed a CSS literal.'),
    numberMismatch: () => warn('SCSS_NUMBER_MISMATCH', 'A bound number did not match its resolved variable, so that declaration stayed a CSS literal.'),
  }, number) : undefined
  const opacityPercent = (nodeId: string, opacityPath: string | undefined, opacity: number, inverse = false) => {
    const alpha = Math.max(0, Math.min(1, opacity))
    if (!scssSession || !opacityPath || alpha === 1) return undefined
    const literal = `${number((inverse ? 1 - alpha : alpha) * 100)}%`
    const token = scssSession.number(resolved.nodes[nodeId], opacityPath, opacity, inverse ? 'inverse-percent' : 'percent', literal)
    return token === literal ? undefined : token
  }
  const paintCss = (paint: Paint, nodeId: string, width: number, height: number, colorPath?: string): { css?: string; scss?: string; prefixed?: string; prefixedScss?: string; fade?: { opacity: string; opacityScss?: string } } => {
    if (paint.blend !== 'normal' || paint.opacity !== 1) warn('PAINT_COMPOSITING', 'Per-paint blend and opacity may differ from the native compositor.', nodeId)
    const pair = (css?: string, scss = css) => ({ css, scss })
    const opacityPath = colorPath?.endsWith('.color') ? `${colorPath.slice(0, -'color'.length)}opacity` : undefined
    const fillIndex = colorPath?.startsWith('fills.') ? Number(colorPath.split('.')[1]) : undefined
    const percent = paint.kind === 'image' ? undefined : opacityPercent(nodeId, opacityPath, paint.opacity)
    if (paint.kind === 'solid') {
      const color = safeColor(paint.color, nodeId)
      if (!color) return {}
      let token = color
      if (scssSession && colorPath) {
        const bound = scssSession.color(resolved.nodes[nodeId], colorPath, color)
        token = bound !== color ? bound : fillIndex !== undefined && Number.isInteger(fillIndex) ? scssSession.fillColor(resolved.nodes[nodeId], fillIndex, color) ?? color : color
      }
      // Only admit a single CSS custom-property reference for developer snippets.
      // Keep standalone exports, per-paint alpha and arbitrary source strings literal.
      let devColor = color
      if (input.devColorTokens && paint.opacity === 1 && colorPath) {
        const id = resolved.nodes[nodeId]?.bindings?.[colorPath]
        const variable = id ? resolved.designSystem?.variables[id] : undefined
        const web = variable?.kind === 'color' ? sanitizeWebCodeSyntax(variable.codeSyntax?.WEB) : undefined
        if (web && /^var\(--[A-Za-z_0-9-]+\)$/.test(web)) devColor = web
      }
      return pair(paintOpacityColor(devColor, paint.opacity), paintOpacityColor(token, paint.opacity, percent))
    }
    if (paint.kind === 'image') {
      const asset = paint.image && assetsById.get(assetReference(paint.image, nodeId, paint.id, assetIdentities).id)
      if (paint.transform || paint.tile || paint.adjust) warn('IMAGE_TRANSFORM', 'Image transforms, pattern tiling and color adjustments are not reproduced by CSS background sizing.', nodeId)
      if (!asset || paint.opacity <= 0) return {}
      const portablePath = usePortableAsset(asset)
      const uri = portablePath ?? asset.dataUrl ?? asset.uri
      if (!uri) return {}
      const url = portablePath ? `url("${portablePath}")` : `url(${cssString(uri)})`
      const alpha = Math.max(0, Math.min(1, paint.opacity))
      if (alpha === 1) return pair(url)
      // Only Chromium and WebKit fade one background layer, and only through
      // the prefixed three-argument cross-fade, whose percentage weights the
      // second image. A gradient stands in for transparency because neither
      // accepts a colour there. Other engines get the plain image on a box of
      // its own, so the url and the opacity travel with the layer.
      const toward = opacityPercent(nodeId, opacityPath, paint.opacity, true)
      const keep = opacityPercent(nodeId, opacityPath, paint.opacity)
      return {
        css: url, scss: url,
        prefixed: `-webkit-cross-fade(${url},${TRANSPARENT_GRADIENT},${number((1 - alpha) * 100)}%)`,
        prefixedScss: toward && `-webkit-cross-fade(${url},${TRANSPARENT_GRADIENT},${toward})`,
        fade: { opacity: `${number(alpha * 100)}%`, opacityScss: keep },
      }
    }
    if (paint.kind === 'linear' || paint.kind === 'radial') {
      if (paint.stops.length > 64) { warn('GRADIENT_LIMIT', 'Gradient with more than 64 stops was omitted.', nodeId); return {} }
      if (paint.kind === 'linear' && paint.spreadMethod && paint.spreadMethod !== 'pad')
        warn('GRADIENT_APPROXIMATION', 'CSS gradients cannot express spreadMethod repeat/reflect; the fill shows one period.', nodeId)
      warn('GRADIENT_APPROXIMATION', 'CSS gradient coordinates and interpolation can differ from native rendering.', nodeId)
      const stopsFor = (percentToken?: string) => paint.stops.flatMap(stop => {
        const color = safeColor(stop.color, nodeId)
        return color ? [{ offset: stop.offset, color: paintOpacityColor(color, paint.opacity, percentToken) }] : []
      })
      const stops = stopsFor()
      if (!stops.length) return {}
      const css = paint.kind === 'linear'
        ? cssLinearGradient(width, height, paint.angle, paint.transform, stops, paint.colorInterpolation)
        : cssRadialGradient(stops, paint.transform, paint.colorInterpolation)
      if (!css) {
        if (paint.kind === 'radial' && paint.transform) warn('RADIAL_TRANSFORM', 'This radial transform cannot be written as an axis-aligned CSS ellipse, so the fill was omitted instead of a centered gradient.', nodeId)
        return {}
      }
      if (!percent) return pair(css)
      const scssStops = stopsFor(percent)
      const scss = paint.kind === 'linear'
        ? cssLinearGradient(width, height, paint.angle, paint.transform, scssStops, paint.colorInterpolation)
        : cssRadialGradient(scssStops, paint.transform, paint.colorInterpolation)
      return pair(css, scss ?? css)
    }
    if (paint.kind === 'angular') {
      if (paint.stops.length > 64) { warn('GRADIENT_LIMIT', 'Gradient with more than 64 stops was omitted.', nodeId); return {} }
      warn('GRADIENT_APPROXIMATION', 'CSS conic-gradient approximates the angular gradient; gradient transforms are not applied.', nodeId)
      const stopsFor = (percentToken?: string) => [...paint.stops]
        .sort((left, right) => left.offset - right.offset)
        .flatMap(stop => {
          const color = safeColor(stop.color, nodeId)
          return color ? `${paintOpacityColor(color, paint.opacity, percentToken)} ${number(stop.offset * 100)}%` : []
        })
      const stops = stopsFor()
      if (!stops.length) return {}
      const cssAngle = number((((paint.angle + 90) % 360) + 360) % 360)
      const interpolation = paint.colorInterpolation && paint.colorInterpolation !== 'rgb' ? ` in ${paint.colorInterpolation}` : ''
      const css = `conic-gradient(from ${cssAngle}deg${interpolation},${stops.join(',')})`
      if (!percent) return pair(css)
      const scss = `conic-gradient(from ${cssAngle}deg${interpolation},${stopsFor(percent).join(',')})`
      return pair(css, scss)
    }
    if (paint.kind === 'diamond') {
      if (paint.stops.length > 64) { warn('GRADIENT_LIMIT', 'Gradient with more than 64 stops was omitted.', nodeId); return {} }
      warn('GRADIENT_APPROXIMATION', 'CSS has no diamond gradient; a radial gradient approximates its center-out falloff.', nodeId)
      const stops = [...paint.stops]
        .sort((left, right) => left.offset - right.offset)
        .flatMap(stop => {
          const color = safeColor(stop.color, nodeId)
          return color ? `${paintOpacityColor(color, paint.opacity)} ${number(stop.offset * 100)}%` : []
        })
      if (!stops.length) return {}
      const interpolation = paint.colorInterpolation && paint.colorInterpolation !== 'rgb' ? ` in ${paint.colorInterpolation}` : ''
      return pair(`radial-gradient(circle${interpolation},${stops.join(',')})`)
    }
    if (paint.kind === 'mesh') {
      if (!paint.mesh?.points?.length) return {}
      warn('GRADIENT_APPROXIMATION', 'Mesh gradients are approximated with layered radial CSS gradients.', nodeId)
      const layers = paint.mesh.points.slice(0, 64).flatMap(point => {
        const color = safeColor(point.color, nodeId)
        if (!color) return []
        const x = number(Math.max(0, Math.min(1, point.x)) * 100)
        const y = number(Math.max(0, Math.min(1, point.y)) * 100)
        return [`radial-gradient(circle at ${x}% ${y}%,${paintOpacityColor(color, paint.opacity * (point.opacity ?? 1))} 0%,transparent 68%)`]
      })
      if (!layers.length) return {}
      const image = layers.join(',')
      return pair(image, image)
    }
    warn('UNSUPPORTED_GRADIENT', `${paint.kind} gradients are not supported in semantic HTML export.`, nodeId)
    return {}
  }
  const align: Record<string, string> = { start: 'flex-start', end: 'flex-end', center: 'center', baseline: 'baseline', 'unsafe-center': 'unsafe center', 'unsafe-end': 'unsafe end', stretch: 'stretch', 'space-between': 'space-between', 'space-around': 'space-around', 'space-evenly': 'space-evenly' }
  const reversesFlex = (layout: DesignNode['layout']) =>
    (layout?.mode === 'horizontal' || layout?.mode === 'vertical') && stackOrder(layout) === 'first-on-top'
  const rootSet = new Set(roots)
  // Selection-scoped previews can shift the selected roots to their own
  // content origin. Only the roots move: descendants keep coordinates
  // relative to their parent element.
  const localOrigin = input.localOrigin === true && options.nodeIds !== undefined && !sliceScope
  const keepBoxPaint = input.keepBoxPaint === true
  // Non-box geometry (imported SVG paths, booleans, stars, lines) keeps its
  // authored outline as inline SVG. A CSS box plus a dashed placeholder was
  // both unrecognizable and lossy.
  const paintsAsSvg = (n: DesignNode) => n.kind !== 'text' &&
    (n.kind === 'vector' || n.kind === 'polygon' || n.kind === 'star' || n.kind === 'line' ||
      !!n.network || !!n.vectorGeometry || !!n.booleanOperation || !!n.arc || !!n.vectorBrush || !!n.pathOffset ||
      !!n.cornerStyle || !!n.cornerStyles?.some(Boolean) || n.smoothing > 0)
  const isFlowEntry = (n: DesignNode, parentId: string | null) => {
    const parent = parentId && !rootSet.has(n.id) ? resolved.nodes[parentId] : undefined
    return !!parent?.layout && parent.layout.mode !== 'none' && !n.sizing?.absolute
  }
  // Scene bounds cover every painted layer, including layers at negative
  // authored coordinates and layers that overflow a group. Operands of a
  // boolean, mask layers and clipped descendants are not independently
  // visible, so their ancestors' boxes already bound them.
  const contentBounds: Bounds = (() => {
    const matrices = new Map<string, Matrix>()
    const pruned = new Set<string>()
    const boxes: Bounds[] = []
    for (const { node: n, parentId } of entries) {
      const parent = parentId ? matrices.get(parentId) : undefined
      const world = parent ? multiply(parent, n.transform) : [...n.transform] as Matrix
      matrices.set(n.id, world)
      const selfPainted = n.visible && n.kind !== 'slice' && !n.mask
      if (selfPainted && !pruned.has(parentId ?? '')) {
        if (!isFlowEntry(n, parentId))
          boxes.push(pointBounds(boxPoints({ x: 0, y: 0, width: Math.max(0, n.width), height: Math.max(0, n.height) })
            .map(point => apply(world, point))))
      }
      // Descendants of these layers are composited through the ancestor, not
      // positioned as independent scene content.
      if (!selfPainted || pruned.has(parentId ?? '') || !!n.clip || !!n.booleanOperation || n.mask) pruned.add(n.id)
    }
    return boxes.length ? pointBounds(boxes.flatMap(box => boxPoints(box))) : { x: 0, y: 0, width: 0, height: 0 }
  })()
  const sceneOrigin = sliceScope ? { x: sliceScope.region.x, y: sliceScope.region.y } : { x: contentBounds.x, y: contentBounds.y }
  const sceneSize = sliceScope
    ? { width: Math.max(1, sliceScope.region.width), height: Math.max(1, sliceScope.region.height) }
    : { width: Math.max(1, contentBounds.width), height: Math.max(1, contentBounds.height) }
  // Keep the authored coordinates inside the visible scene box. A zero-size
  // inner layer carries the content offset so every root keeps its matrix.
  // Offset with left/top rather than transform: the wrapper must not become a
  // stacking context, or root blend modes would lose the scene backdrop.
  const sceneOffset = localOrigin ? { x: 0, y: 0 } : { x: -sceneOrigin.x, y: -sceneOrigin.y }
  // The kernel/SVG renderer maps a linear angle across the normalized paint
  // box; the same endpoints keep SVG gradients aligned with the native paint.
  const svgGradientLine = (angle: number) => {
    const radians = (angle * Math.PI) / 180, x = Math.cos(radians), y = Math.sin(radians)
    const half = (Math.abs(x) + Math.abs(y)) / 2
    return { x1: 0.5 - x * half, y1: 0.5 - y * half, x2: 0.5 + x * half, y2: 0.5 + y * half }
  }
  /** SVG paint attributes for inline path geometry. The HTML box fallback is
   * never used for these paints; unsupported syntax is reported explicitly. */
  const svgPaintAttrs = (paint: Paint, nodeId: string, elementId: string, slot: string, width: number, height: number,
      kind: 'fill' | 'stroke', defs: string[], silhouette?: { d: string; rule: string }) => {
    if (paint.blend !== 'normal' || paint.opacity !== 1)
      warn('PAINT_COMPOSITING', 'Per-paint blend and opacity may differ from the native compositor.', nodeId)
    // These kernel-only modes are not CSS compositing modes; emitting them
    // would create an invalid declaration instead of an approximation.
    const kernelOnlyBlend = ['linear-burn', 'linear-dodge', 'plus-darker'].includes(paint.blend)
    if (kernelOnlyBlend) warn('UNSUPPORTED_BLEND', `${paint.blend} paint blend is omitted.`, nodeId)
    const blendClass = paint.blend === 'normal' || kernelOnlyBlend ? '' : `${elementId}-paint-${slot}`
    if (blendClass) pushRule(`.${blendClass}{mix-blend-mode:${paint.blend}}`)
    const blend = blendClass ? ` class="${blendClass}"` : ''
    const alpha = paint.opacity >= 1 ? '' : ` ${kind}-opacity="${number(Math.max(0, paint.opacity))}"`
    if (paint.kind === 'solid') {
      const color = svgColor(paint.color, nodeId)
      return color ? { attrs: ` ${kind}="${htmlEscape(color)}"${alpha}${blend}` } : undefined
    }
    if (paint.kind === 'linear' || paint.kind === 'radial') {
      warn('GRADIENT_APPROXIMATION', 'SVG gradient coordinates and interpolation can differ from native rendering.', nodeId)
      if (paint.stops.length > 64) { warn('GRADIENT_LIMIT', 'Gradient with more than 64 stops was omitted.', nodeId); return undefined }
      const stops = [...paint.stops].sort((left, right) => left.offset - right.offset).flatMap(stop => {
        const color = svgColor(stop.color, nodeId)
        return color && Number.isFinite(stop.offset) ? [`<stop offset="${number(stop.offset)}" stop-color="${htmlEscape(color)}"/>`] : []
      })
      if (!stops.length) return undefined
      const id = `${elementId}-${slot}`
      const transform = paint.transform ? ` gradientTransform="matrix(${paint.transform.map(number).join(' ')})"` : ''
      const geometry = paint.kind === 'radial' ? ''
        : paint.transform ? ' x1="0" y1="0" x2="1" y2="0"'
          : (() => { const line = svgGradientLine(paint.angle); return ` x1="${number(line.x1)}" y1="${number(line.y1)}" x2="${number(line.x2)}" y2="${number(line.y2)}"` })()
      const spread = paint.kind === 'linear' && paint.spreadMethod && paint.spreadMethod !== 'pad'
        ? ` spreadMethod="${paint.spreadMethod}"` : ''
      defs.push(`<${paint.kind === 'linear' ? 'linearGradient' : 'radialGradient'} id="${id}"${geometry}${transform}${spread} color-interpolation="sRGB">${stops.join('')}</${paint.kind === 'linear' ? 'linearGradient' : 'radialGradient'}>`)
      return { attrs: ` ${kind}="url(#${id})"${alpha}${blend}` }
    }
    if (paint.kind === 'image') {
      if (kind === 'stroke') { warn('UNSUPPORTED_GRADIENT', 'Image strokes are not supported in semantic HTML export.', nodeId); return undefined }
      if (paint.transform || paint.tile || paint.adjust) warn('IMAGE_TRANSFORM', 'Image transforms, pattern tiling and color adjustments are not reproduced by SVG image placement.', nodeId)
      const asset = paint.image && assetsById.get(assetReference(paint.image, nodeId, paint.id, assetIdentities).id)
      if (!asset || paint.opacity <= 0 || !silhouette?.d) return undefined
      const portablePath = usePortableAsset(asset)
      if (!portablePath) {
        if (asset.source === 'remote') warn('ASSET_NOT_EMBEDDED', 'Remote image paint was omitted from the portable inline vector bundle.', nodeId)
        return undefined
      }
      const clip = `${elementId}-${slot}-clip`
      defs.push(`<clipPath id="${clip}" clipPathUnits="userSpaceOnUse"><path d="${htmlEscape(silhouette.d)}" clip-rule="${silhouette.rule}"/></clipPath>`)
      const fit = paint.fit === 'stretch' ? 'none' : paint.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'
      const imageAlpha = paint.opacity >= 1 ? '' : ` opacity="${number(Math.max(0, paint.opacity))}"`
      return { element: `<image href="${htmlEscape(portablePath)}" x="0" y="0" width="${number(width)}" height="${number(height)}" preserveAspectRatio="${fit}" clip-path="url(#${clip})"${imageAlpha}${blend}/>` }
    }
    warn('UNSUPPORTED_GRADIENT', `${paint.kind} gradients are not supported in semantic HTML export.`, nodeId)
    return undefined
  }
  const svgGeometry = (n: DesignNode) => {
    try {
      const kernel = kernelSvgPaths(n)
      if (kernel && (kernel.fill || kernel.stroke)) return { fill: kernel.fill, stroke: kernel.stroke }
    } catch {
      // Unavailable kernel geometry for this node falls through to the network
      // projection below, which is exact for imported SVG paths.
    }
    // Without the kernel a path offset or brush cannot be reproduced from the
    // source network, so fail over to the explicit box placeholder.
    if (n.pathOffset || n.vectorBrush) return undefined
    return { fill: shapeD(n, true), stroke: shapeD(n) }
  }
  // Keep selected roots in their authored parent coordinate system. Different
  // parents require world composition, so explicitly report this limitation.
  if (new Set(entries.filter(e => rootSet.has(e.node.id)).map(e => e.parentId)).size > 1)
    warn('MULTIPLE_PARENT_SPACES', 'Selected roots have different parent spaces; each root keeps its local transform. Export a common ancestor for a spatially aligned composition.')
  const effectDeclarations = (effects: Effect[], nodeId: string, emitWarnings: boolean, text = false, includeGradientBlur = false) => {
    const shadows: string[] = [], filters: string[] = [], backdrop: string[] = []
    for (const effect of effects.filter(item => item.visible)) {
      if (effect.kind === 'shadow' || effect.kind === 'inner-shadow') {
        const color = safeColor(effect.color, nodeId)
        if (color) {
          const mixSpace = /^color\(\s*display-p3\b/i.test(color) ? 'display-p3' : 'srgb'
          const mixed = `color-mix(in ${mixSpace}, ${color} ${number(effect.opacity * 100)}%, transparent)`
          const lit = `${px(effect.x)} ${px(effect.y)} ${px(effect.radius)} ${px(effect.spread)} ${mixed}`
          // Text shadows are glyph shadows, never box shadows around the text box.
          if (text) shadows.push(`${px(effect.x)} ${px(effect.y)} ${px(effect.radius)} ${mixed}`)
          else shadows.push(`${effect.kind === 'inner-shadow' ? 'inset ' : ''}${lit}`)
        }
        if (emitWarnings) warn('EFFECT_APPROXIMATION', text ? 'CSS text-shadow approximates the glyph shadow; spread and inner shadows are not representable.' : 'Browser CSS shadow and blur kernels differ from the native compositor.', nodeId)
      } else if ((effect.kind === 'blur' || effect.kind === 'gaussian-blur' || effect.kind === 'background-blur')) {
        const blurTarget = effect.kind === 'background-blur' ? backdrop : filters
        if (!effect.gradientBlur || includeGradientBlur) {
          blurTarget.push(`blur(${px(effect.gradientBlur ? gradientBlurCssRadius(effect) : effect.radius)})`)
          if (effect.kind === 'background-blur') blurTarget.push(...colorControlFilterTerms(effect.colorControls))
          if (effect.gradientBlur && includeGradientBlur) {
            if (emitWarnings) warn('EFFECT_APPROXIMATION', 'Gradient blur is approximated with a uniform CSS blur in copied attributes.', nodeId)
          } else if (emitWarnings) {
            warn('EFFECT_APPROXIMATION', 'Browser CSS shadow and blur kernels differ from the native compositor.', nodeId)
          }
        } else if (emitWarnings) {
          warn('UNSUPPORTED_EFFECT', `${effect.kind} with gradient blur is omitted; native material parameters remain in semantic context and canonical export.`, nodeId)
        }
      } else if (effect.kind === 'glass') {
        const radius = effect.glass ? Math.max(1, effect.radius) : effect.radius
        backdrop.push(`blur(${px(radius)})`, ...colorControlFilterTerms(effect.colorControls))
        if (effect.glass && effect.glass.lightIntensity > 0) {
          shadows.push(`inset 0 1px 1px rgba(255,255,255,${number(Math.min(1, effect.glass.lightIntensity * 0.65))})`)
        }
        if (emitWarnings) warn('EFFECT_APPROXIMATION', 'Glass optical refraction and dispersion are approximated as CSS backdrop-filter.', nodeId)
      } else if (emitWarnings) warn('UNSUPPORTED_EFFECT', `${effect.kind}${effect.gradientBlur ? ' with gradient blur' : ''} is omitted; native material parameters remain in semantic context and canonical export.`, nodeId)
    }
    const decls: string[] = []
    if (shadows.length) decls.push(`${text ? 'text-shadow' : 'box-shadow'}:${shadows.join(',')}`)
    if (filters.length) decls.push(`filter:${filters.join(' ')}`)
    if (backdrop.length) decls.push(`backdrop-filter:${backdrop.join(' ')}`)
    return decls
  }
  const textParts = (node: DesignNode | undefined, style: TextStyle | undefined, fontSize: number | undefined, bindNumbers: boolean) => {
    const parts: { css: string; scss: string }[] = []
    const token = (path: string, value: number, unit: 'px' | 'none', cssValue: string) =>
      scssSession && node && bindNumbers ? scssSession.number(node, path, value, unit, cssValue) : cssValue
    if (fontSize !== undefined) {
      const cssValue = px(fontSize)
      parts.push({ css: `font-size:${cssValue}`, scss: `font-size:${token('fontSize', fontSize, 'px', cssValue)}` })
    }
    const family = `font-family:${cssString(resolveDocumentFontFamily(document, style?.fontId))},sans-serif`
    parts.push({ css: family, scss: family })
    const weight = number(style?.weight ?? 400)
    parts.push({ css: `font-weight:${weight}`, scss: `font-weight:${token('textStyle.weight', style?.weight ?? 400, 'none', weight)}` })
    if (style?.lineHeightAuto) parts.push({ css: 'line-height:normal', scss: 'line-height:normal' })
    else if (style?.lineHeightPixels !== undefined) {
      const line = `line-height:${px(style.lineHeightPixels)}`
      parts.push({ css: line, scss: line })
    } else {
      const line = number(style?.lineHeight ?? 1.35)
      parts.push({ css: `line-height:${line}`, scss: `line-height:${token('textStyle.lineHeight', style?.lineHeight ?? 1.35, 'none', line)}` })
    }
    const spacing = px(style?.letterSpacing ?? 0)
    parts.push({ css: `letter-spacing:${spacing}`, scss: `letter-spacing:${token('textStyle.letterSpacing', style?.letterSpacing ?? 0, 'px', spacing)}` })
    parts.push({ css: `text-align:${style?.align ?? 'start'}`, scss: `text-align:${style?.align ?? 'start'}` })
    const white = `white-space:${style?.wrap ? 'pre-wrap' : 'pre'}`
    parts.push({ css: white, scss: white })
    if (style?.wrap && (style.wrapStyle === 'balance' || style.wrapStyle === 'pretty')) {
      const wrapping = `text-wrap:${style.wrapStyle}`
      parts.push({ css: wrapping, scss: wrapping })
    }
    if (style?.direction && style.direction !== 'auto') parts.push({ css: `direction:${style.direction}`, scss: `direction:${style.direction}` })
    if (style?.writingMode === 'vertical') parts.push({ css: 'writing-mode:vertical-rl', scss: 'writing-mode:vertical-rl' })
    if (style?.italic) parts.push({ css: 'font-style:italic', scss: 'font-style:italic' })
    if (style?.verticalAlign && style.verticalAlign !== 'top') {
      const vertical = { center: 'center', bottom: 'end' }[style.verticalAlign]
      parts.push({ css: `align-content:${vertical}`, scss: `align-content:${vertical}` })
    }
    const displayable = node?.visible !== false
    if (style?.truncation === 'ending' && displayable) {
      const lines = style.maxLines ?? 1
      if (lines > 1) parts.push({ css: `display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${Math.round(lines)};overflow:hidden`, scss: `display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${Math.round(lines)};overflow:hidden` })
      else parts.push({ css: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap', scss: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' })
    }
    if (style?.paragraphIndent) parts.push({ css: `text-indent:${px(style.paragraphIndent)}`, scss: `text-indent:${px(style.paragraphIndent)}` })
    if (style?.list && displayable) parts.push({ css: `display:list-item;list-style-type:${style.list === 'ordered' ? 'decimal' : style.list === 'checklist' ? 'none' : 'disc'}`, scss: `display:list-item;list-style-type:${style.list === 'ordered' ? 'decimal' : style.list === 'checklist' ? 'none' : 'disc'}` })
    if (style?.features?.length) {
      const features = style.features.slice(0, 32).map(feature => {
        const tag = /^[-+]?([A-Za-z0-9]{4})$/.exec(feature)
        return tag ? `"${tag[1]}" ${feature.startsWith('-') ? 0 : 1}` : undefined
      }).filter(Boolean)
      if (features.length) {
        const value = `font-feature-settings:${features.join(',')}`
        parts.push({ css: value, scss: value })
      }
    }
    if (style?.variations?.length) {
      const variations = style.variations.slice(0, 32).filter(axis => /^[A-Za-z0-9]{4}$/.test(axis.tag) && Number.isFinite(axis.value))
      if (variations.length) {
        const value = `font-variation-settings:${variations.map(axis => `"${axis.tag}" ${number(axis.value)}`).join(',')}`
        parts.push({ css: value, scss: value })
      }
    }
    if (style?.paragraphSpacing && node) warn('TEXT_PARAGRAPH_SPACING', 'Paragraph spacing has no CSS text declaration; the exported fragment uses line-height only.', node.id)
    if (style?.textCase && style.textCase !== 'original') {
      const transform = bindNumbers && node ? textTransform(style.textCase, node.id) : textTransformCss(style.textCase)
      parts.push({ css: transform, scss: transform })
    }
    if (node) {
      const decoration = twTextDecoration(node)
      if (decoration.underline || decoration.lineThrough) {
        const value = `text-decoration:${[decoration.underline && 'underline', decoration.lineThrough && 'line-through'].filter(Boolean).join(' ')}`
        parts.push({ css: value, scss: value })
      }
    }
    return parts
  }
  const cssGridTrack = (track: GridTrack) => {
    if (track.min !== undefined || track.max !== undefined) {
      if (track.mode === 'flex') return `minmax(${track.min === undefined ? '0px' : px(track.min)},${number(track.value)}fr)`
      if (track.mode === 'hug') return `minmax(${track.min === undefined ? 'max-content' : px(track.min)},${track.max === undefined ? 'max-content' : px(track.max)})`
      return `minmax(${px(track.min ?? track.value)},${px(track.max ?? track.value)})`
    }
    return track.mode === 'fixed' ? px(track.value) : track.mode === 'flex' ? `minmax(0,${number(track.value)}fr)` : 'max-content'
  }
  const isIdentityMatrix = (m: readonly number[]) =>
    m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0
  const strokeRules: { css: string; scss: string }[] = []
  const supportRules: { css: string; scss: string }[] = []
  const fallbackFillMarkup = new Map<string, string>()
  const shapeMarkup = new Map<string, string>()
  const flowIds = new Set<string>()
  const devLengthParents = input.devLengthTokens ? allParents(resolved) : undefined
  for (const [index, { node, parentId }] of entries.entries()) {
    const n = node, selector = nodeIdMap[n.id].selector, declarations: string[] = [], scssDeclarations: string[] = []
    const decl = (...css: string[]) => { declarations.push(...css); if (scssSession) scssDeclarations.push(...css) }
    const declPair = (css: string, scss: string) => { declarations.push(css); if (scssSession) scssDeclarations.push(scss) }
    const parent = parentId && !rootSet.has(n.id) ? resolved.nodes[parentId] : undefined
    const parentLayout = parent?.layout && parent.layout.mode !== 'none' ? parent.layout : undefined
    // If a slice export pruned non-intersecting siblings inside a flex/grid
    // container, emit the remaining children at their exact resolved local
    // coordinates instead of collapsing them in CSS flow.
    const flow = !!parentLayout && !n.sizing?.absolute &&
      !(parentId && slicePrunedParents.has(parentId))
    if (flow) flowIds.add(n.id)
    const parentWrapsInReverse = parent?.layout?.wrap && reversesFlex(parent.layout)
    let devLengthModes: Record<string, string> | undefined
    const devLength = (path: string, value: number) => {
      const system = resolved.designSystem
      if (devLengthParents && system) {
        const id = n.bindings?.[path]
        const variable = id ? system.variables[id] : undefined
        const web = variable?.kind === 'number' ? sanitizeWebCodeSyntax(variable.codeSyntax?.WEB) : undefined
        if (id && web && /^var\(--[A-Za-z_0-9-]+\)$/.test(web)) {
          try {
            devLengthModes ??= effectiveVariableModesForNode(resolved, n.id, devLengthParents)
            const raw = variableValue(system, id, devLengthModes)
            // Layout can clamp or change dimensions. Only emit a reference
            // when its resolved value agrees with the actual CSS length.
            if (typeof raw === 'number' && Number.isFinite(raw) && number(raw) === number(value)) return web
          } catch { /* An unresolved variable retains the resolved literal. */ }
        }
      }
      return px(value)
    }
    const lengthToken = (path: string, value: number, unit: 'px' | 'none') => {
      const cssValue = unit === 'px' ? px(value) : number(value)
      return scssSession ? scssSession.number(n, path, value, unit, cssValue) : cssValue
    }
    const gridFlow = flow && parentLayout?.mode === 'grid'
    const semanticWidthHug = !n.bindings?.width && n.sizing?.width === 'hug' && (flow || (!!n.layout && n.layout.mode !== 'none'))
    const semanticHeightHug = !n.bindings?.height && n.sizing?.height === 'hug' && (flow || (!!n.layout && n.layout.mode !== 'none'))
    const semanticWidthFillCross = !n.bindings?.width && flow && n.sizing?.width === 'fill' && parentLayout?.mode === 'vertical'
    const semanticHeightFillCross = !n.bindings?.height && flow && n.sizing?.height === 'fill' && parentLayout?.mode === 'horizontal'
    const semanticWidthFillGrid = !n.bindings?.width && gridFlow && n.sizing?.width === 'fill'
    const semanticHeightFillGrid = !n.bindings?.height && gridFlow && n.sizing?.height === 'fill'
    if (semanticWidthHug) decl('width:fit-content')
    else if (semanticWidthFillCross || semanticWidthFillGrid) decl('width:100%')
    else declPair(`width:${devLength('width', n.width)}`, `width:${lengthToken('width', n.width, 'px')}`)
    if (semanticHeightHug) decl('height:fit-content')
    else if (semanticHeightFillCross || semanticHeightFillGrid) decl('height:100%')
    else declPair(`height:${devLength('height', n.height)}`, `height:${lengthToken('height', n.height, 'px')}`)
    if (n.sizing) {
      // 1e7 is the no-limit sentinel; only authored bounds become declarations.
      if (n.sizing.minWidth > 0.01) declPair(`min-width:${px(n.sizing.minWidth)}`, `min-width:${lengthToken('sizing.minWidth', n.sizing.minWidth, 'px')}`)
      if (n.sizing.minHeight > 0.01) declPair(`min-height:${px(n.sizing.minHeight)}`, `min-height:${lengthToken('sizing.minHeight', n.sizing.minHeight, 'px')}`)
      if (n.sizing.maxWidth < 1e7) declPair(`max-width:${px(n.sizing.maxWidth)}`, `max-width:${lengthToken('sizing.maxWidth', n.sizing.maxWidth, 'px')}`)
      if (n.sizing.maxHeight < 1e7) declPair(`max-height:${px(n.sizing.maxHeight)}`, `max-height:${lengthToken('sizing.maxHeight', n.sizing.maxHeight, 'px')}`)
    }
    declPair(`opacity:${number(n.opacity)}`, `opacity:${lengthToken('opacity', n.opacity, 'none')}`)
    if (scssSession && n.bindings?.visible) scssSession.boolean(n, 'visible')
    const matrix = [...n.transform]
    if (localOrigin && rootSet.has(n.id)) { matrix[4] -= sceneOrigin.x; matrix[5] -= sceneOrigin.y }
    if (flow) {
      decl('position:relative', 'flex-shrink:0')
      if (parentWrapsInReverse) decl(`order:${-index}`)
      // Flex places the static box at the resolved slot. Keep the linear part
      // of a flipped/rotated matrix, but re-anchor its translation to that
      // slot instead of zeroing it so origin 0 0 never throws the child out.
      const minX = Math.min(0, matrix[0] * n.width) + Math.min(0, matrix[2] * n.height)
      const minY = Math.min(0, matrix[1] * n.width) + Math.min(0, matrix[3] * n.height)
      matrix[4] = -minX; matrix[5] = -minY
      if (n.sizing?.width === 'fill' && parentLayout?.mode === 'horizontal') {
        decl('flex:1 1 0')
        if (!(n.sizing.minWidth > 0.01)) decl('min-width:0')
      }
      if (n.sizing?.height === 'fill' && parentLayout?.mode === 'vertical') {
        decl('flex:1 1 0')
        if (!(n.sizing.minHeight > 0.01)) decl('min-height:0')
      }
      if (n.sizing?.width === 'fill' && parentLayout?.mode === 'vertical' && !n.sizing?.alignSelf) decl('align-self:stretch')
      if (n.sizing?.height === 'fill' && parentLayout?.mode === 'horizontal' && !n.sizing?.alignSelf) decl('align-self:stretch')
      if (n.sizing?.alignSelf) decl(`align-self:${align[n.sizing.alignSelf]}`)
      if (parentLayout?.mode === 'grid') {
        const colPrefix = n.sizing?.columnStart !== undefined ? `${number(n.sizing.columnStart)} / ` : ''
        const rowPrefix = n.sizing?.rowStart !== undefined ? `${number(n.sizing.rowStart)} / ` : ''
        decl(`grid-column:${colPrefix}span ${number(n.sizing?.columnSpan ?? 1)}`, `grid-row:${rowPrefix}span ${number(n.sizing?.rowSpan ?? 1)}`)
        if (n.sizing?.width === 'fill') decl('justify-self:stretch')
        else if (n.sizing?.justifySelf) decl(`justify-self:${align[n.sizing.justifySelf]}`)
        if (n.sizing?.height === 'fill' && !n.sizing?.alignSelf) decl('align-self:stretch')
      }
    }
    // Flex order changes paint order too. Keep the authored order across all
    // direct children, including the absolute children that skip flex layout.
    if (parentWrapsInReverse) decl(`z-index:${index}`)
    if (n.spatial?.perspective?.visible) decl(`perspective:${px(n.spatial.perspective.distance)}`)
    if (n.spatial?.preserve3d) decl('transform-style:preserve-3d')
    const spatialPose = n.spatial?.pose?.visible ? n.spatial.pose : undefined
    let emittedTransform = false
    if (spatialPose) {
      const parts = [`matrix(${matrix.map(number).join(',')})`]
      const poseParts: string[] = []
      if (spatialPose.depth) poseParts.push(`translateZ(${px(spatialPose.depth)})`)
      if (spatialPose.rotateX) poseParts.push(`rotateX(${number(spatialPose.rotateX)}deg)`)
      if (spatialPose.rotateY) poseParts.push(`rotateY(${number(spatialPose.rotateY)}deg)`)
      if (spatialPose.rotateZ) poseParts.push(`rotateZ(${number(spatialPose.rotateZ)}deg)`)
      if (poseParts.length) {
        // The kernel applies the 2D matrix about the local origin and the 3D
        // pose about the authored box center. CSS has one transform-origin, so
        // keep it at 0 0 and translate around the center explicitly.
        const originX = spatialPose.origin[0] * n.width, originY = spatialPose.origin[1] * n.height
        parts.push(`translate(${px(originX)},${px(originY)})`, ...poseParts, `translate(${px(-originX)},${px(-originY)})`)
      }
      decl(`transform:${parts.join(' ')}`)
      decl('transform-origin:0 0')
      if (!spatialPose.backfaceVisible) decl('backface-visibility:hidden')
      emittedTransform = true
    } else if (!flow || !isIdentityMatrix(matrix)) {
      decl(`transform:matrix(${matrix.map(number).join(',')})`)
      emittedTransform = true
    }
    if (n.clip) decl('overflow:hidden')
    if (n.blend !== 'normal' && n.blend !== 'pass-through') {
      if (['linear-burn', 'linear-dodge'].includes(n.blend)) warn('UNSUPPORTED_BLEND', `${n.blend} blend is omitted.`, n.id)
      else decl(`mix-blend-mode:${n.blend}`)
    }
    if (n.blend === 'pass-through') warn('PASS_THROUGH_COMPOSITING', 'Pass-through group compositing is approximated by DOM stacking.', n.id)
    if (n.kind === 'ellipse') decl('border-radius:50%')
    else {
      const radiusLimit = Math.min(Math.max(0, n.width), Math.max(0, n.height)) / 2
      const radii = n.radii.map(radius => {
        const value = Number.isFinite(radius) ? Math.max(0, radius) : 0
        if (radiusLimit > 0) return Math.min(value, radiusLimit)
        return value >= 1e7 ? 0 : value
      })
      declPair(`border-radius:${radii.map(px).join(' ')}`, `border-radius:${radii.map((radius, index) => lengthToken(`radii.${index}`, radius, 'px')).join(' ')}`)
      const cornerShape = radii.some(radius => radius > 0) ? cssCornerShape(n) : undefined
      if (cornerShape) declPair(`corner-shape:${cornerShape}`, `corner-shape:${cornerShape}`)
    }
    if (n.repeat) warn('REPEAT_TRANSFORMS_NOT_EXPORTED', 'Semantic HTML includes only the editable source, not its derived repeat appearances. Use native FD/JSON to preserve the repeat, or PNG/SVG/PDF for visual output.', n.id)
    const strokes = n.strokes.filter(s => s.visible && s.paint.visible)
    const stroke = strokes[0]
    const strokeOutline = stroke?.paint.kind === 'solid' && (stroke.align === 'center' || stroke.align === 'outside')
    const plainGroupTintHost = n.kind === 'group' && !n.booleanOperation && !n.instance
    const isTintPaint = (paint: Paint) => plainGroupTintHost || paint.id === 'sketch-instance-tint'
    const visibleFills = n.fills.map((paint, index) => ({ paint, index })).filter(item => item.paint.visible && !isTintPaint(item.paint))
    const tintFills = n.fills.filter(paint => paint.visible && paint.kind === 'solid' && paint.opacity > 0 && isTintPaint(paint))
    if (tintFills.length) warn('EFFECT_APPROXIMATION', 'Sketch Tint recolors descendant pixels and cannot be represented as a CSS background.', n.id)
    const fills = visibleFills.slice(0, 16)
    if (visibleFills.length > 16) warn('PAINT_LIMIT', 'Only the first 16 visible fills are exported.', n.id)
    // Inline SVG keeps the authored network/boolean geometry. CSS cannot
    // express a path outline, so the previous bounding-box placeholder lost
    // every rounded corner and clipped vector shape.
    const elementId = nodeIdMap[n.id].elementId
    let svgPainted = false
    if (!collect && paintsAsSvg(n)) {
      try {
        const geometry = svgGeometry(n)
        if (!geometry) throw new Error('Kernel geometry is unavailable')
        const rule = n.vectorGeometry?.fillRule || n.network?.fillRule || 'evenodd'
        const defs: string[] = [], paths: string[] = []
        const fillD = geometry.fill, strokeD = geometry.stroke
        const silhouette = fillD ? { d: fillD, rule } : undefined
        let needsSilhouette = false, needsOutside = false
        if (n.kind !== 'line') for (const { paint, index } of fills) {
          const paintAttrs = svgPaintAttrs(paint, n.id, elementId, `fill-${index}`, n.width, n.height, 'fill', defs, silhouette)
          if (paintAttrs?.element) { paths.push(paintAttrs.element); continue }
          if (paintAttrs?.attrs && fillD) paths.push(`<path d="${htmlEscape(fillD)}" fill-rule="${rule}"${paintAttrs.attrs}/>`)
        }
        for (const [index, item] of strokes.entries()) {
          if (!strokeD) break
          const paintAttrs = svgPaintAttrs(item.paint, n.id, elementId, `stroke-${index}`, n.width, n.height, 'stroke', defs)
          if (!paintAttrs?.attrs) continue
          // Inside/outside strokes need a closed silhouette to clip or mask.
          // Open paths and Lines have no closed fill outline, so widening them
          // would double the visible stroke without any clipping.
          const closedOutline = !!strokeD && svgPathIsFullyClosed(strokeD)
          const canClip = !!silhouette && n.kind !== 'line' && closedOutline
          const inside = item.align === 'inside' && canClip
          const outside = item.align === 'outside' && canClip
          if (inside) needsSilhouette = true
          if (outside) needsOutside = true
          const width = item.width * (inside || outside ? 2 : 1)
          const attrs = [
            `d="${htmlEscape(strokeD)}"`, 'fill="none"', paintAttrs.attrs.trim(),
            `stroke-width="${number(width)}"`, `stroke-linecap="${item.cap}"`, `stroke-linejoin="${item.join}"`,
            `stroke-miterlimit="${number(item.miterLimit ?? 4)}"`,
            item.dash ? `stroke-dasharray="${htmlEscape(item.dash)}"` : '',
            item.dashOffset ? `stroke-dashoffset="${number(item.dashOffset)}"` : '',
            inside ? `clip-path="url(#${elementId}-silhouette)"` : '',
            outside ? `mask="url(#${elementId}-outside)"` : '',
          ].filter(Boolean)
          paths.push(`<path ${attrs.join(' ')}/>`)
        }
        if (needsSilhouette && silhouette) defs.push(`<clipPath id="${elementId}-silhouette" clipPathUnits="userSpaceOnUse"><path d="${htmlEscape(silhouette.d)}" clip-rule="${silhouette.rule}"/></clipPath>`)
        if (needsOutside && silhouette) {
          const pad = Math.max(16, ...strokes.map(item => item.width * 3 + 16))
          defs.push(`<mask id="${elementId}-outside" maskUnits="userSpaceOnUse" x="${number(-pad)}" y="${number(-pad)}" width="${number(n.width + pad * 2)}" height="${number(n.height + pad * 2)}"><rect x="${number(-pad)}" y="${number(-pad)}" width="${number(n.width + pad * 2)}" height="${number(n.height + pad * 2)}" fill="#fff"/><path d="${htmlEscape(silhouette.d)}" fill="#000" fill-rule="${silhouette.rule}"/></mask>`)
        }
        // A horizontal/vertical Line has a zero-width or zero-height box. An
        // SVG with a zero dimension or zero-extent viewBox is not rendered at
        // all, so pad the viewport/box around the authored stroke geometry.
        const zeroExtent = !(n.width > 0) || !(n.height > 0)
        const svgPad = zeroExtent ? Math.max(1, ...strokes.map(item => Math.abs(item.width))) : 0
        const viewX = -svgPad, viewY = -svgPad
        const viewW = Math.max(n.width, 0) + svgPad * 2, viewH = Math.max(n.height, 0) + svgPad * 2
        if (zeroExtent) pushRule(`${selector} .design-vector{left:${px(-svgPad)};top:${px(-svgPad)};width:${px(viewW)};height:${px(viewH)}}`)
        shapeMarkup.set(n.id, `<svg class="design-vector" viewBox="${number(viewX)} ${number(viewY)} ${number(viewW)} ${number(viewH)}" width="${number(viewW)}" height="${number(viewH)}" preserveAspectRatio="none" aria-hidden="true" focusable="false">${defs.length ? `<defs>${defs.join('')}</defs>` : ''}${paths.join('')}</svg>`)
        svgPainted = true
      } catch (error) {
        warn('UNSUPPORTED_SHAPE', `Geometry could not be serialized as SVG: ${String(error)}. The layer falls back to a bounding-box placeholder; use native SVG/image export for its exact shape.`, n.id)
      }
    }
    if (n.mask || (n.booleanOperation && !svgPainted)) warn('MASK_OR_BOOLEAN', 'Mask and boolean geometry is not reproduced; the source graph is retained in native export.', n.id)
    if (n.smoothing && (!svgPainted || n.clip)) warn('CORNER_SMOOTHING', 'Continuous corner smoothing is approximated by CSS border-radius.', n.id)
    if (n.textPath || ((n.arc || n.pathOffset || n.vectorBrush) && !svgPainted)) warn('SPECIAL_GEOMETRY', 'Arc, text-on-path, path-offset and vector-brush geometry is not reproduced in HTML.', n.id)
    if (!svgPainted && ['vector', 'polygon', 'star', 'line'].includes(n.kind)) {
      warn('UNSUPPORTED_SHAPE', `${n.kind} geometry uses a bounding-box placeholder; use native SVG/image export for its exact shape.`, n.id)
      if (!strokeOutline) decl('outline:1px dashed #999')
    }
    if (n.kind === 'text') {
      // Text paints stack bottom-to-top: the topmost opaque solid fill is the
      // visible ink; a gradient top fill is painted into the glyphs through
      // background-clip:text instead of being dropped.
      const color = [...fills].reverse().find(item => item.paint.kind === 'solid' && item.paint.opacity > 0)
      const gradientFill = [...fills].reverse().find(item => ['linear', 'radial', 'angular', 'diamond', 'mesh'].includes(item.paint.kind))
      if (color) {
        const safe = paintCss(color.paint, n.id, n.width, n.height, `fills.${color.index}.color`)
        if (safe.css) declPair(`color:${safe.css}`, `color:${safe.scss ?? safe.css}`)
      } else if (gradientFill) {
        const safe = paintCss(gradientFill.paint, n.id, n.width, n.height, `fills.${gradientFill.index}.color`)
        if (safe.css) {
          declPair(`background-image:${safe.css}`, `background-image:${safe.scss ?? safe.css}`)
          declPair('-webkit-background-clip:text', '-webkit-background-clip:text')
          declPair('background-clip:text', 'background-clip:text')
          declPair('-webkit-text-fill-color:transparent', '-webkit-text-fill-color:transparent')
          declPair('color:transparent', 'color:transparent')
        }
      }
      if (fills.length > 1 || fills.some(item => item.paint.kind !== 'solid')) warn('TEXT_PAINTS', 'Text export uses one solid or gradient fill; additional text paints are omitted.', n.id)
    } else if (!svgPainted || keepBoxPaint) {
      const layers = fills.flatMap(item => {
        const value = paintCss(item.paint, n.id, n.width, n.height, `fills.${item.index}.color`)
        if (!value.css) return []
        const wrap = (color: string) => item.paint.kind === 'solid' ? `linear-gradient(${color},${color})` : color
        const size = item.paint.kind === 'image'
          ? item.paint.fit === 'stretch' ? '100% 100%' : item.paint.fit
          : 'auto'
        return [{ css: wrap(value.css), scss: wrap(value.scss ?? value.css), size, prefixed: value.prefixed, prefixedScss: value.prefixedScss, fade: value.fade }]
      })
      const glassTintLayers = n.effects.filter(fx => fx.visible && fx.kind === 'glass' && fx.glass &&
        fx.glass.material !== 'clear' && !!fx.glass.tintColor).flatMap(fx => {
        const glass = fx.glass, tint = glass?.tintColor
        if (!glass || !tint) return []
        const color = safeColor(tint, n.id)
        if (!color) return []
        const image = `linear-gradient(${color},${color})`
        return [{ css: image, scss: image, size: 'auto' as const, prefixed: undefined, prefixedScss: undefined, fade: undefined }]
      })
      const solidFill = fills.length === 1 && fills[0].paint.kind === 'solid' && !glassTintLayers.length
        ? paintCss(fills[0].paint, n.id, n.width, n.height, `fills.${fills[0].index}.color`) : undefined
      if (solidFill?.css) {
        // A single solid paint is a background colour, not a fake gradient.
        declPair(`background-color:${solidFill.css}`, `background-color:${solidFill.scss ?? solidFill.css}`)
      } else if (layers.length || glassTintLayers.length) {
        layers.reverse()
        // Glass tint sits over the filtered backdrop below the authored fills.
        layers.push(...glassTintLayers)
        if (!layers.some(item => item.fade)) {
          declPair(`background-image:${layers.map(item => item.css).join(',')}`, `background-image:${layers.map(item => item.scss).join(',')}`)
        } else {
          type Layer = typeof layers[number]
          const listing = (items: Layer[], pick: (item: Layer) => string) => [
            `background-image:${items.map(pick).join(',')}`,
            ...(items.some(item => item.size !== 'auto') ? [`background-size:${items.map(item => item.size).join(',')}`, 'background-position:center', 'background-repeat:no-repeat'] : []),
          ].join(';')
          const exactCss = listing(layers, item => item.prefixed ?? item.css)
          const exactScss = listing(layers, item => item.prefixedScss ?? item.prefixed ?? item.scss)
          // Each transformed node is a stacking context. Absolutely positioned
          // fill boxes paint from bottom to top below the stroke and children.
          const fallback = layers.slice().reverse().map((item, index) => {
            const className = `${nodeIdMap[n.id].elementId}-fill-${index}`
            const opacity = item.fade ? `;opacity:${item.fade.opacity}` : ''
            const opacityScss = item.fade ? `;opacity:${item.fade.opacityScss ?? item.fade.opacity}` : ''
            return {
              markup: `<span class="design-fallback-fill ${className}" aria-hidden="true"></span>`,
              css: `.${className}{${listing([item], layer => layer.css)}${opacity}}`,
              scss: `.${className}{${listing([item], layer => layer.scss)}${opacityScss}}`,
            }
          })
          fallbackFillMarkup.set(n.id, fallback.map(item => item.markup).join(''))
          if (!emittedTransform) decl('isolation:isolate')
          supportRules.push(
            { css: `@supports (${CROSS_FADE}){${selector}{${exactCss}}}`, scss: `@supports (${CROSS_FADE}){${selector}{${exactScss}}}` },
            { css: `@supports not (${CROSS_FADE}){${fallback.map(item => item.css).join('')}}`,
              scss: `@supports not (${CROSS_FADE}){${fallback.map(item => item.scss).join('')}}` },
          )
        }
      }
      if (layers.some(layer => layer.size !== 'auto') && !layers.some(layer => layer.fade)) {
        decl(`background-size:${layers.map(layer => layer.size).join(',')}`, 'background-position:center', 'background-repeat:no-repeat')
      }
    }
    let border: string | undefined
    if ((!svgPainted || keepBoxPaint) && stroke && stroke.paint.kind !== 'image') {
      const strokeIndex = n.strokes.indexOf(stroke)
      const color = paintCss(stroke.paint, n.id, n.width, n.height, `strokes.${strokeIndex}.paint.color`)
      const gradientStroke = stroke.paint.kind !== 'solid'
      if (color.css && (!gradientStroke || n.kind !== 'text')) {
        const widthCss = px(stroke.width)
        const lineStyle = stroke.dash.trim() ? 'dashed' : 'solid'
        const weights = n.kind === 'text' ? undefined : individualStrokeWeights(n, stroke)
        if (n.kind === 'text') {
          // Text ink is stroked along glyph outlines; a box border or outline
          // would frame the text box instead of the glyphs.
          const token = color.scss ?? color.css
          declPair(`-webkit-text-stroke:${widthCss} ${color.css}`, `-webkit-text-stroke:${lengthToken(`strokes.${strokeIndex}.width`, stroke.width, 'px')} ${token}`)
          if (stroke.align !== 'center') warn('STROKE_ALIGNMENT_TEXT', 'Glyph strokes are centered; outside text stroke alignment is approximated.', n.id)
        } else if (gradientStroke) {
          // CSS has no gradient border colour; border-image carries the ramp on
          // a transparent border box instead of silently dropping the stroke.
          const widthScss = lengthToken(`strokes.${strokeIndex}.width`, stroke.width, 'px')
          declPair(`border:${widthCss} ${lineStyle} transparent`, `border:${widthScss} ${lineStyle} transparent`)
          declPair(`border-image-source:${color.css}`, `border-image-source:${color.scss ?? color.css}`)
          declPair('border-image-slice:1', 'border-image-slice:1')
          warn('STROKE_APPROXIMATION', 'Gradient strokes use CSS border-image; alignment, individual side widths, gradients on text and corner smoothing remain approximate.', n.id)
        } else if (weights && weights.some(value => value > 0)) {
          // Individual side weights are CSS border widths in top/right/bottom/left order.
          const sideCss = weights.map(px).join(' ')
          const sideScss = weights.map((value, index) => lengthToken(`strokeWeights.${index}`, value, 'px')).join(' ')
          declPair(`border-style:${lineStyle}`, `border-style:${lineStyle}`)
          declPair(`border-color:${color.css}`, `border-color:${color.scss ?? color.css}`)
          declPair(`border-width:${sideCss}`, `border-width:${sideScss}`)
          // The declarations above already carry the whole-block border; passing
          // a second shorthand to Copy as CSS duplicated every border property.
          warn('STROKE_SIDES', 'Individual side widths use CSS border widths; joins and alignment remain approximate.', n.id)
        } else {
          border = `border:${widthCss} ${lineStyle} ${color.css}`
          const widthScss = lengthToken(`strokes.${strokeIndex}.width`, stroke.width, 'px')
          const token = color.scss ?? color.css
          if (stroke.align === 'outside') {
            declPair(`outline:${widthCss} ${lineStyle} ${color.css}`, `outline:${widthScss} ${lineStyle} ${token}`)
          } else {
            const centered = stroke.align === 'center'
            const innerCss = centered ? px(stroke.width / 2) : widthCss
            const innerScss = centered ? widthScss === widthCss ? innerCss : `calc(${widthScss} / 2)` : widthScss
            if (centered) declPair(`outline:${innerCss} ${lineStyle} ${color.css}`, `outline:${innerScss} ${lineStyle} ${token}`)
            // A border on the layer itself shifts its children and shrinks its
            // flex content box. Paint the inner stroke on a separate box.
            const pseudo = `${selector}::before{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none`
            strokeRules.push({ css: `${pseudo};border:${innerCss} ${lineStyle} ${color.css}}`, scss: `${pseudo};border:${innerScss} ${lineStyle} ${token}}` })
          }
        }
      } else if (gradientStroke && n.kind === 'text') {
        warn('UNSUPPORTED_GRADIENT', 'Gradient text strokes cannot be represented by CSS text stroke; the glyph stroke is omitted from copied attributes.', n.id)
      }
    }
    if (strokes.length) warn('STROKE_APPROXIMATION', svgPainted && !keepBoxPaint
      ? 'SVG strokes keep the path outline; center-dash phases, markers, width profiles and blend semantics may differ.'
      : 'CSS border approximates strokes; alignment, multiple strokes, dashes, joins, markers and width profiles may differ.', n.id)
    const effectCss = effectDeclarations(n.effects, n.id, true, n.kind === 'text', !!collect)
    let effectScss = effectCss
    if (scssSession && n.styleRefs?.effects) {
      const shared = resolved.designSystem?.styles[n.styleRefs.effects]
      if (shared?.kind === 'effect' && Array.isArray(shared.value)) effectScss = scssSession.effectScss(n.styleRefs.effects, shared.name, effectDeclarations(shared.value as Effect[], n.id, false, n.kind === 'text', !!collect), effectCss)
    }
    for (const css of effectCss) declarations.push(css)
    if (scssSession) for (const piece of effectScss) scssDeclarations.push(piece)
    if (n.layout && n.layout.mode !== 'none') {
      const l = n.layout
      const reverse = reversesFlex(l)
      if (l.wrap && (l.align === 'unsafe-center' || l.align === 'unsafe-end')) decl('align-content:' + align[l.align])
      else if (l.wrap && l.sketchWrapAlignment) decl('align-content:' + align[l.sketchWrapAlignment])
      else if (l.alignContent) decl('align-content:' + align[l.alignContent])
      else if (l.wrap && reverse) decl('align-content:start')
      else if (l.wrap && l.alignContent === 'space-between') decl('align-content:space-between')
      const mainValue = l.mode === 'vertical' ? l.gap : l.lineGap
      const crossValue = l.mode === 'vertical' ? l.lineGap : l.gap
      const mainPath = l.mode === 'vertical' ? 'layout.gap' : 'layout.lineGap'
      const crossPath = l.mode === 'vertical' ? 'layout.lineGap' : 'layout.gap'
      // CSS gap cannot be negative; clamp so the whole declaration stays valid.
      const mainGap = Math.max(0, mainValue), crossGap = Math.max(0, crossValue)
      if (n.visible) decl(`display:${l.mode === 'grid' ? 'grid' : 'flex'}`)
      declPair(`padding:${l.padding.map((value, index) => devLength(`layout.padding.${index}`, value)).join(' ')}`, `padding:${l.padding.map((value, index) => lengthToken(`layout.padding.${index}`, value, 'px')).join(' ')}`)
      declPair(`gap:${mainValue < 0 ? px(0) : devLength(mainPath, mainGap)} ${crossValue < 0 ? px(0) : devLength(crossPath, crossGap)}`, `gap:${mainValue < 0 ? px(0) : lengthToken(mainPath, mainValue, 'px')} ${crossValue < 0 ? px(0) : lengthToken(crossPath, crossValue, 'px')}`)
      let justify = align[l.justify]
      if (reverse && !l.wrap) {
        // Rust reverses item order and keeps the original main-axis origin.
        // CSS flex-start and flex-end change sides with flex-direction.
        if (l.justify === 'start' || l.justify === 'stretch') justify = 'start'
        else if (l.justify === 'end') justify = 'safe end'
        else if (l.justify === 'center') justify = 'safe center'
        else if (l.justify === 'space-between' && n.children.filter(id => {
          const child = resolved.nodes[id]
          return included.has(id) && child.visible && child.kind !== 'slice' && !child.sizing?.absolute
        }).length <= 1) justify = 'start'
      }
      decl(`justify-content:${justify}`, `align-items:${align[l.align]}`)
      if (l.mode === 'grid') {
        decl(`grid-template-columns:${l.gridColumns?.length ? l.gridColumns.map(cssGridTrack).join(' ') : `repeat(${number(l.columns)},minmax(0,1fr))`}`)
        if (l.gridRows?.length) decl(`grid-template-rows:${l.gridRows.map(cssGridTrack).join(' ')}`)
      } else {
        const axis = l.mode === 'horizontal' ? 'row' : 'column'
        // Wrapped stacks sort the items before CSS chooses which line they fit.
        decl(`flex-direction:${reverse && !l.wrap ? `${axis}-reverse` : axis}`, `flex-wrap:${l.wrap ? 'wrap' : 'nowrap'}`)
      }
      warn('LAYOUT_APPROXIMATION', 'CSS flex/grid uses resolved dimensions but may size and wrap differently from the design layout engine.', n.id)
    }
    if (n.kind === 'text') {
      const parts = textParts(n, n.textStyle, n.fontSize, true)
      let scssParts = parts.map(part => part.scss)
      if (scssSession && n.styleRefs?.textStyle) {
        const shared = resolved.designSystem?.styles[n.styleRefs.textStyle]
        const value = shared?.kind === 'text' ? shared.value : undefined
        if (shared && value && typeof value === 'object' && !Array.isArray(value)) {
          const styleCss = textParts(undefined, { ...defaultTextStyle(), ...(value as TextStyle) }, undefined, false).map(part => part.css)
          scssParts = scssSession.applyText(n.styleRefs.textStyle, shared.name, styleCss, parts)
        }
      }
      for (const part of parts) declarations.push(part.css)
      if (scssSession) for (const piece of scssParts) scssDeclarations.push(piece)
      warn('FONT_METRICS', 'HTML uses installed browser fonts; embedded font binaries, native shaping, OpenType features and paragraph metrics are not exported.', n.id)
    }
    // Hidden layers and slice markers stay hidden even when later text/list
    // declarations would otherwise set a display value.
    if (!n.visible || n.kind === 'slice') {
      declarations.push('display:none')
      if (scssSession) scssDeclarations.push('display:none')
    }
    if (collect && rootSet.has(n.id)) {
      const attributeDeclarations = [...declarations]
      if (n.sketchFade?.enabled) {
        const mask = sketchFadeCssMask(n.sketchFade, n.width, n.height)
        attributeDeclarations.push(`mask-image:${mask}`, `-webkit-mask-image:${mask}`)
        warn('EFFECT_APPROXIMATION', 'Sketch Fade is approximated with a CSS mask gradient; native ramps may differ.', n.id)
      }
      if (n.textRuns?.length) warn('TEXT_RUNS','CSS attributes omit individually styled text runs.',n.id)
      collect(n, attributeDeclarations, border)
    }
    pushRule(`${selector}{${declarations.join(';')}}`, scssSession ? `${selector}{${scssDeclarations.join(';')}}` : undefined, n.id)
  }
  for (const rule of strokeRules) pushRule(rule.css, rule.scss)
  if (fallbackFillMarkup.size) {
    pushRule('.design-fallback-fill{display:none}')
    pushRule(`@supports not (${CROSS_FADE}){.design-fallback-fill{display:block;position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none}}`)
  }
  for (const rule of supportRules) pushRule(rule.css, rule.scss)
  const sceneWidth = sceneSize.width, sceneHeight = sceneSize.height
  pushRule(`.design-scene-content{left:${px(sceneOffset.x)};top:${px(sceneOffset.y)}}`)
  const sliceBackground = sliceScope?.backgroundColor ? cssColor(sliceScope.backgroundColor) : undefined
  if (sliceScope?.backgroundColor && !sliceBackground) warn('UNSUPPORTED_COLOR', 'The slice background color was not recognized, so the scene stayed transparent.', sliceScope.ids[0])
  const sceneBackground = sliceScope
    ? sliceBackground ?? (sliceScope.includesPageBackground ? cssColor(page.background) : undefined) ?? 'transparent'
    : cssColor(page.background) ?? 'transparent'
  // A slice owns only its pixels. The scene becomes the slice viewport, so
  // content that overflows the region is clipped exactly like the native
  // PNG/SVG slice capture instead of bleeding into the component package.
  pushRule(`.design-scene{width:${px(sceneWidth)};height:${px(sceneHeight)};background:${sceneBackground}${sliceScope ? ';overflow:hidden' : ''}}`)
  const renderText = (n: DesignNode) => {
    if (!n.textRuns?.length) return htmlEscape(n.text)
    if (n.textRuns.length > 128) { warn('TEXT_RUN_LIMIT', 'More than 128 text runs: plain text retained; run formatting omitted.', n.id); return htmlEscape(n.text) }
    const runs = n.textRuns.filter(r => r.end > r.start && r.start >= 0 && r.end <= n.text.length)
    const cuts = [...new Set([0, n.text.length, ...runs.flatMap(r => [r.start, r.end])])].sort((a, b) => a - b)
    return cuts.slice(0, -1).map((start, index) => {
      const end = cuts[index + 1], run = Object.assign({}, ...runs.filter(r => r.start <= start && r.end >= end)) as Partial<TextRun>
      const declarations: string[] = [], className = `${nodeIdMap[n.id].elementId}-run-${index}`
      if (run.color) { const c = safeColor(run.color, n.id); if (c) declarations.push(`color:${c}`) }
      if (run.fontSize !== undefined) declarations.push(`font-size:${px(run.fontSize)}`)
      if (run.italic !== undefined) declarations.push(`font-style:${run.italic ? 'italic' : 'normal'}`)
      if (run.weight !== undefined) declarations.push(`font-weight:${number(run.weight)}`)
      if (run.letterSpacing !== undefined) declarations.push(`letter-spacing:${px(run.letterSpacing)}`)
      if (run.lineHeight !== undefined) declarations.push(`line-height:${number(run.lineHeight)}`)
      if (run.baselineOffset !== undefined && run.baselineOffset !== 0) declarations.push(`vertical-align:${px(run.baselineOffset)}`)
      if (run.fontId && document.fonts?.[run.fontId]) declarations.push(`font-family:${cssString(document.fonts[run.fontId].family)},sans-serif`)
      if (run.underline || run.strikethrough) declarations.push(`text-decoration:${[run.underline && 'underline', run.strikethrough && 'line-through'].filter(Boolean).join(' ')}`)
      if (run.textCase) declarations.push(textTransform(run.textCase, n.id))
      if (declarations.length) pushRule(`.${className}{${declarations.join(';')}}`)
      const text = htmlEscape(n.text.slice(start, end)), link = run.link && safeWebUrl(run.link)
      if (run.link && !link) warn('UNSAFE_LINK', 'A non-HTTP(S) or unsafe text link was omitted; its text remains.', n.id)
      return link ? `<a class="${className}" href="${htmlEscape(link)}" rel="noopener noreferrer">${text}</a>` : `<span class="${className}">${text}</span>`
    }).join('')
  }
  // Post-order assembly avoids recursive calls on arbitrary document objects.
  const markup = new Map<string, string>()
  for (const { node: n } of [...entries].reverse()) {
    // Boolean operands and mask layers are composites consumed by their
    // owner, not independently visible page content.
    const childMarkup = n.booleanOperation ? '' : n.children
      .filter(id => included.has(id) && !resolved.nodes[id]?.mask)
      .map(id => markup.get(id) ?? '').join('')
    const content = (shapeMarkup.get(n.id) ?? '') + (fallbackFillMarkup.get(n.id) ?? '') + (n.kind === 'text' ? renderText(n) : '') + childMarkup
    const classes = `design-node${flowIds.has(n.id) ? ' design-flow-item' : ''}${n.kind === 'text' ? ' design-text' : ''}`
    const layoutAttr = n.layout && n.layout.mode !== 'none' ? ` data-layout="${htmlEscape(n.layout.mode)}"` : ''
    const componentAttr = n.component || n.componentSet || n.instance
      ? ` data-component="${htmlEscape(n.name)}"`
      : ''
    markup.set(n.id, `<div id="${nodeIdMap[n.id].elementId}" class="${classes}" data-node-id="${htmlEscape(n.id)}" data-node-kind="${htmlEscape(n.kind)}"${layoutAttr}${componentAttr} aria-label="${htmlEscape(n.name)}">${content}</div>`)
  }
  const sceneAttribute = sliceScope?.ids.length ? ` data-export-slice="${htmlEscape(sliceScope.ids.join(' '))}"` : ''
  const html = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self' data: https: http:; script-src 'none'; object-src 'none'; base-uri 'none'"><title>${htmlEscape(document.name)}</title><link rel="stylesheet" href="styles.css"></head><body><main class="design-scene"${sceneAttribute}><!-- Futureox Design approximate handoff HTML/CSS: editable semantic layout approximation, not pixel-exact raster export. --><div class="design-scene-content">${roots.map(id => markup.get(id) ?? '').join('')}</div></main></body></html>`
  const css = `${rules.map(rule => rule.css).join('\n')}\n`
  const scssResult = scssSession?.render(rules.map(rule => ({ scss: rule.scss, nodeId: rule.nodeId })), entries)
  if (scssResult) for (const warning of scssResult.warnings) warn(warning.code, warning.message, warning.nodeId)
  const result = { format: 'futureox.design-code.v1', language: 'html-css', html, css, ...(scssResult ? { scss: scssResult.scss } : {}), nodeIdMap, assets, warnings, fidelity: 'approximate', sourceDocumentId: document.id, pageId: page.id, bounds: { x: sceneOrigin.x, y: sceneOrigin.y, width: sceneWidth, height: sceneHeight } }
  if (utf8ByteLength(JSON.stringify(result)) > EXPORT_LIMITS.bytes) throw new AutomationError('invalid_params', 'Code export exceeds 8 MiB; select a smaller subtree')
  return result
}

/** Split the generated flat declaration list without breaking a quoted
 * font name or semicolon inside a function such as url(data:...). */
function* inspectorDeclarationParts(line: string): Iterable<string> {
  let start = 0, depth = 0, quote = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\') { i++; continue }
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (ch === ';' && depth === 0) {
      yield line.slice(start, i)
      start = i + 1
    }
  }
  yield line.slice(start)
}

const cssCornerShapes = { rounded: 'round', angled: 'bevel', 'inside-square': 'notch', 'inside-arc': 'scoop' } as const

function cssCornerShape(node: DesignNode): string | undefined {
  const shapes = (node.cornerStyles ?? [node.cornerStyle]).map(style => style ? cssCornerShapes[style] : 'round')
  if (!shapes.some(shape => shape !== 'round')) return undefined
  const values = shapes.every(shape => shape === shapes[0]) ? [shapes[0]] : shapes
  return values.join(' ')
}

/** Return the local Inspector's CSS declaration map for one layer. It shares
 * the handoff CSS values but does not traverse the selected layer's children. */
export function nodeInspectorCss(document: DesignDocument, pageId: string, nodeId: string): Record<string, string> {
  const target = document.nodes[nodeId]
  if (!target || target.kind === 'slice') throw new AutomationError('invalid_params', 'No CSS declarations available for this layer')
  let result: Record<string, string> | undefined
  generateDesignCode(document, { pageId, nodeIds: [nodeId], keepBoxPaint: true }, (node, declarations, border) => {
    if (node.id !== nodeId) return
    const values: [string, string][] = []
    for (const line of declarations) {
      for (const declaration of inspectorDeclarationParts(line)) {
        const colon = declaration.indexOf(':')
        if (colon <= 0) continue
        const key = declaration.slice(0, colon).trim()
        if (!/^(-[a-z]+-)?[a-z][a-z-]*$/.test(key) || key === 'z-index' || key === 'position') continue
        values.push([key, declaration.slice(colon + 1).trim()])
      }
    }
    // An inside/centered stroke can be drawn by a pseudo-element in the HTML
    // handoff, which cannot be represented in a single-node property map.
    if (border && !values.some(([key]) => key === 'outline')) values.push(['border', border.slice('border:'.length)])
    result = Object.fromEntries(values)
  }, true)
  if (!result) throw new AutomationError('invalid_params', 'No CSS declarations available for this layer')
  return result
}

/** Sketch copies appearance attributes for each selected layer. Scene CSS,
 * generated elements and HTML are unnecessary for clipboard declarations. */
export function sketchCssAttributes(
  document:DesignDocument,
  pageId:string,
  nodeIds:string[],
  options?: { includeLayoutDimensions?: boolean },
) {
  if (!nodeIds.length) throw new Error('Select at least one layer')
  const blocks: string[] = []
  const result = generateDesignCode(document,{pageId,nodeIds},(node,declarations,border) => {
    const lines:string[] = []
    for (const declaration of declarations) {
      if (declaration.startsWith('transform:')) {
        const [a, b, c, d] = node.transform
        const effects = declaration.slice(declaration.indexOf(')') + 1)
        if (a !== 1 || b !== 0 || c !== 0 || d !== 1 || effects) {
          lines.push(`transform: matrix(${[a, b, c, d, 0, 0].map(number).join(',')})${effects};`)
          if (!node.spatial?.pose?.visible) lines.push('transform-origin: 0 0;')
        }
        continue
      }
      const skipPattern = options?.includeLayoutDimensions
        ? /^(position|outline|border-radius|corner-shape|z-index):/
        : /^(width|height|position|overflow|outline|border-radius|corner-shape|z-index):/
      if (skipPattern.test(declaration) ||
          declaration === 'opacity:1') continue
      lines.push(declaration.replace(/^([a-z-]+):/, '$1: ') + ';')
    }
    if (border) lines.push(border.replace('border:', 'border: ') + ';')
    // Multiple strokes cannot share one CSS border; keep additional strokes as
    // inset/outer ring shadows so the copied attributes retain every stroke.
    const visibleStrokes = node.strokes.filter(item => item.visible && item.paint.visible && item.paint.opacity > 0 && item.width > 0)
    if (visibleStrokes.length > 1) {
      const extra = visibleStrokes.slice(1).flatMap(item => {
        if (item.paint.kind !== 'solid') return []
        const color = cssColor(item.paint.color) ?? item.paint.color.trim().replace(/\s+/g, ' ')
        const mixSpace = /^color\(\s*display-p3\b/i.test(color) ? 'display-p3' : 'srgb'
        const ringColor = item.paint.opacity < 1
          ? `color-mix(in ${mixSpace}, ${color} ${number(Math.max(0, Math.min(1, item.paint.opacity)) * 100)}%, transparent)`
          : color
        const weights = individualStrokeWeights(node, item)
        const uniformWidth = weights ? weights.every(value => value === weights[0]) : true
        const prefix = item.align === 'outside' ? '' : 'inset '
        if (!weights || uniformWidth) return [`${prefix}0 0 0 ${px(weights?.[0] ?? item.width)} ${ringColor}`]
        const [top, right, bottom, left] = weights
        return [
          top > 0 ? `${prefix}0 ${px(top)} 0 0 ${ringColor}` : '',
          bottom > 0 ? `${prefix}0 ${px(-bottom)} 0 0 ${ringColor}` : '',
          left > 0 ? `${prefix}${px(left)} 0 0 0 ${ringColor}` : '',
          right > 0 ? `${prefix}${px(-right)} 0 0 0 ${ringColor}` : '',
        ].filter(Boolean)
      })
      if (extra.length) {
        const shadowIndex = lines.findIndex(line => line.startsWith('box-shadow:'))
        if (shadowIndex >= 0) {
          lines[shadowIndex] = lines[shadowIndex].replace(/;\s*$/, `, ${extra.join(', ')};`)
        } else {
          lines.push(`box-shadow: ${extra.join(', ')};`)
        }
      }
    }
    // Replace resolved paint literals with bound color-variable references so
    // copied CSS keeps variables (including stops and shadows) instead of
    // baking the active mode value. A fresh Sketch variable has no WEB code
    // syntax yet, so derive a bounded custom-property name from its name.
    const replacements: { literal: string; token: string; property: 'fill' | 'stroke' | 'effect' }[] = []
    const addReplacement = (literal: string | undefined, token: string, property: 'fill' | 'stroke' | 'effect') => {
      if (!literal?.trim()) return
      replacements.push({ literal: literal.trim(), token, property })
      const normalized = cssColor(literal)
      if (normalized && normalized !== literal.trim()) replacements.push({ literal: normalized, token, property })
    }
    for (const [path, variableId] of Object.entries(node.bindings ?? {})) {
      const variable = document.designSystem?.variables[variableId]
      const token = variableCssToken(variable)
      if (!token) continue
      const fillMatch = /^fills\.(\d+)\.color$/.exec(path)
      const fillStopMatch = /^fills\.(\d+)\.stops\.(\d+)\.color$/.exec(path)
      const strokeMatch = /^strokes\.(\d+)\.paint\.color$/.exec(path)
      const strokeStopMatch = /^strokes\.(\d+)\.paint\.stops\.(\d+)\.color$/.exec(path)
      const effectMatch = /^effects\.(\d+)\.color$/.exec(path)
      if (fillMatch) {
        const paint = node.fills[Number(fillMatch[1])]
        if (paint?.color && paint.visible && paint.opacity > 0) addReplacement(paint.color, token, 'fill')
      } else if (fillStopMatch) {
        const paint = node.fills[Number(fillStopMatch[1])]
        const stop = paint?.stops[Number(fillStopMatch[2])]
        if (stop?.color && paint?.visible && paint.opacity > 0) addReplacement(stop.color, token, 'fill')
      } else if (strokeMatch) {
        const paint = node.strokes[Number(strokeMatch[1])]?.paint
        if (paint?.color && paint.visible && paint.opacity > 0) addReplacement(paint.color, token, 'stroke')
      } else if (strokeStopMatch) {
        const paint = node.strokes[Number(strokeStopMatch[1])]?.paint
        const stop = paint?.stops[Number(strokeStopMatch[2])]
        if (stop?.color && paint?.visible && paint.opacity > 0) addReplacement(stop.color, token, 'stroke')
      } else if (effectMatch) {
        const effect = node.effects[Number(effectMatch[1])]
        if (effect?.visible && (effect.kind === 'shadow' || effect.kind === 'inner-shadow')) addReplacement(effect.color, token, 'effect')
      }
    }
    if (replacements.length) {
      const fillProperties = new Set(['background-color', 'background-image', 'color'])
      const strokeProperties = new Set(['border', 'border-color', 'outline', '-webkit-text-stroke', 'border-image-source'])
      const effectProperties = new Set(['box-shadow', 'text-shadow'])
      for (let index = 0; index < lines.length; index++) {
        let line = lines[index]
        const property = /^(-?[a-z-]+):/.exec(line)?.[1]
        if (!property) continue
        const kind = fillProperties.has(property) ? 'fill'
          : strokeProperties.has(property) ? 'stroke'
          : effectProperties.has(property) ? 'effect' : undefined
        if (!kind) continue
        for (const { literal, token, property: owner } of replacements) {
          if (owner !== kind || !literal) continue
          const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const hex = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(literal)
          line = line.replace(new RegExp(`${hex ? '(?<![0-9a-f])' : ''}${escaped}${hex ? '(?![0-9a-f])' : ''}`, 'gi'), token)
        }
        lines[index] = line
      }
    }
    if (node.kind === 'ellipse') lines.push('border-radius: 50%;')
    else {
      const radiusLimit = Math.min(Math.max(0, node.width), Math.max(0, node.height)) / 2
      const clampedRadii = node.radii.map(radius => {
        const value = Number.isFinite(radius) ? Math.max(0, radius) : 0
        if (radiusLimit > 0) return Math.min(value, radiusLimit)
        return value >= 1e7 ? 0 : value
      })
      if (clampedRadii.some(v=>v>0)) {
        const radii = clampedRadii.every(n=>n===clampedRadii[0]) ? [clampedRadii[0]] : clampedRadii
        // The document stores physical corners clockwise from the top left.
        const shapes = (node.cornerStyles ?? [node.cornerStyle]).map(style => style ? cssCornerShapes[style] : 'round')
        const smooth = node.smoothing && shapes.includes('round')
          ? ` /* Smooth: ${number(Math.round(node.smoothing * 10_000) / 100)}% */`
          : ''
        lines.push(`border-radius: ${radii.map(px).join(' ')};${smooth}`)
        const cornerShape = cssCornerShape(node)
        if (cornerShape) lines.push(`corner-shape: ${cornerShape};`)
      }
    }
    // Comments may include user-chosen names. Never allow a closing comment
    // or HTML style boundary to turn a name into executable syntax.
    const name = node.name.slice(0,256).replaceAll('*/','* /').replace(/[<>\r\n]/g,' ')
    blocks.push(['/* '+name+' */',...lines].join('\n'))
  }, true)
  return {text:blocks.join('\n\n'),warnings:result.warnings.filter(w=>!w.nodeId || nodeIds.includes(w.nodeId))}
}

/** Vector serialization reuses the existing native SVG path exporter. Unsupported
 * effects are rejected, never silently rasterized or claimed to be editable SVG. */
export function exportDesignSvg(document: DesignDocument, input: CodeExportOptions & SvgExportOptions = {}) {
  const resolved = resolveAutomationLayout(document)
  for (const key of Object.keys(input)) if (!['pageId', 'nodeIds', 'maxNodes', 'scale', 'precision', 'compression', 'textMode', 'fontMode', 'fontEmbeddingAllowed'].includes(key)) throw new AutomationError('invalid_params', `Unsupported SVG option: ${key}`)
  let svgOptions: ReturnType<typeof validateSvgOptions>
  try { svgOptions = validateSvgOptions({ scale: input.scale, precision: input.precision, compression: input.compression, textMode: input.textMode, fontMode: input.fontMode, fontEmbeddingAllowed: input.fontEmbeddingAllowed }) } catch (error) { throw new AutomationError('invalid_params', String(error)) }
  const options = codeOptions(input as Record<string, unknown>)
  const selected = contextEntries(resolved, { ...options, maxDepth: 64 })
  if (selected.entries.length > options.maxNodes! || selected.omittedByDepth) throw new AutomationError('response_limit', 'SVG export scope exceeds node/depth limits')

  for (const { node } of selected.entries) for (const paint of [...node.fills, ...node.strokes.map(s => s.paint)]) {
    if (!paint.image) continue
    const source = assetReference(paint.image, node.id, paint.id)
    if (source.source === 'unsafe' || source.source === 'local') throw new AutomationError('unsafe_asset_url', 'SVG contains a nonportable or unsafe image URL; use native document export')
  }
  const target = options.nodeIds ? { kind: 'selection' as const, nodeIds: selected.roots } : { kind: 'page' as const, padding: 0 }
  let result: ReturnType<typeof svgSource>
  try { result = svgSource(resolved, selected.page.id, target, svgOptions.scale, svgOptions.precision, svgOptions.textMode, svgOptions.fontMode, svgOptions.fontEmbeddingAllowed) } catch (error) { throw new AutomationError('invalid_params', String(error)) }
  if (result.issues.length) throw new AutomationError('unsupported_fidelity', 'SVG cannot faithfully represent this scope; use preview.capture or native document export', { issues: result.issues })
  if (utf8ByteLength(result.source) > EXPORT_LIMITS.bytes) throw new AutomationError('response_limit', 'SVG exceeds 8 MiB')
  const payload = svgOptions.compression === 'gzip' ? { filename: 'design.svgz', encoding: 'base64', base64: bytesToBase64(svgFileBytes(result.source, 'gzip')) } : { filename: 'design.svg', encoding: 'utf8', content: result.source }
  const output = { format: 'futureox.design-vector.v1', mimeType: 'image/svg+xml', ...payload, options: svgOptions, precisionLossy: svgOptions.precision !== undefined, bounds: result.box, sourceNodeIds: selected.roots, warnings: [...(svgOptions.textMode === 'editable' ? [{ code: 'SVG_EDITABLE_TEXT', message: svgOptions.fontMode === 'embed' ? EMBEDDED_FONT_WARNING : EDITABLE_TEXT_WARNING }] : []), ...(svgOptions.precision === undefined ? [] : [{ code: 'SVG_PRECISION_LOSS', message: 'Opt-in decimal rounding changes geometry and may merge nearby points; this is not lossless native export.' }]), { code: 'SVG_NODE_MAPPING', message: 'Source root IDs identify this export scope. Native SVG path and definition IDs are internal and are not a DOM editing API.' }] }
  if (utf8ByteLength(JSON.stringify(output)) > EXPORT_LIMITS.bytes) throw new AutomationError('response_limit', 'SVG response exceeds 8 MiB including encoding and metadata')
  return output
}

export const PREVIEW_LIMITS = Object.freeze({ pixels: EXPORT_LIMITS.previewPixels, maxSide: automationLimits.maxExportSide, responseBytes: EXPORT_LIMITS.bytes, envelopeBytes: 64 * 1024, nodeIds: automationLimits.maxSmartSelectionLayers, minScale: 0.01, maxScale: 4 })
export const PREVIEW_FORMATS = ['png', 'jpeg', 'webp', 'pdf'] as const
type ProductRegionFormat = typeof PREVIEW_FORMATS[number]
export type PreviewOptions = Pick<ContextOptions, 'pageId' | 'nodeIds'> & {
  format?: ProductRegionFormat; scale?: number; maxDimension?: number; contentsOnly?: boolean; signal?: AbortSignal
}
type ProductRegionOptions = Omit<PreviewOptions, 'format'>

/** Actual product CPU raster export, not the displayed GPU canvas or app chrome.
 * Never falls back to SVG/DOM rasterization when the product renderer fails. */
async function renderProductRegion(document: DesignDocument, options: ProductRegionOptions, format: ProductRegionFormat) {
  options.signal?.throwIfAborted()
  const selection = contextEntries(document, { ...options, maxDepth: 0 })
  const requestedScale = options.scale ?? 1
  if (typeof requestedScale !== 'number' || !Number.isFinite(requestedScale) || requestedScale < PREVIEW_LIMITS.minScale || requestedScale > PREVIEW_LIMITS.maxScale)
    throw new AutomationError('invalid_params', `Preview scale must be between ${PREVIEW_LIMITS.minScale} and ${PREVIEW_LIMITS.maxScale}`)
  const max = options.maxDimension
  if (max !== undefined && (!Number.isSafeInteger(max) || max < 1 || max > 65536))
    throw new AutomationError('invalid_params', 'maxDimension must be an integer from 1 to 65536')
  if (options.contentsOnly !== undefined && typeof options.contentsOnly !== 'boolean')
    throw new AutomationError('invalid_params', 'contentsOnly must be a boolean')
  if (options.nodeIds && options.nodeIds.length > PREVIEW_LIMITS.nodeIds) throw new AutomationError('invalid_params', 'Preview supports at most 256 node ids')
  const { exportImage, exportRasterBatch, rasterExportBounds } = await import('../export')
  options.signal?.throwIfAborted()
  const prepared = kernelExportLayout(document, selection.page.id)
  const target = options.nodeIds ? { kind: 'selection' as const, nodeIds: selection.roots } : { kind: 'page' as const, padding: 0 }
  const bounds = rasterExportBounds(prepared, selection.page.id, target, format)
  const longest = Math.max(bounds.width, bounds.height)
  let scale = max === undefined || longest <= 0 ? requestedScale : Math.min(requestedScale, max / longest)
  if (max !== undefined && Math.ceil(longest * scale) > max) scale *= 1 - Number.EPSILON
  if (scale < 0.001) throw new AutomationError('preview_limit', 'The requested maximum dimension requires a scale smaller than the CPU exporter supports')
  const plannedWidth = Math.ceil(bounds.width * scale), plannedHeight = Math.ceil(bounds.height * scale)
  if (![plannedWidth, plannedHeight].every(Number.isSafeInteger) || plannedWidth > PREVIEW_LIMITS.maxSide || plannedHeight > PREVIEW_LIMITS.maxSide || plannedWidth * plannedHeight > PREVIEW_LIMITS.pixels) throw new AutomationError('preview_limit', 'Preview exceeds 16 megapixels or 16384 pixels per side; select a smaller region or explicit lower scale')
  const { width, height } = kernelExportPlan(bounds, scale)
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width * height > PREVIEW_LIMITS.pixels) throw new AutomationError('preview_limit', 'Preview exceeds 16 megapixels; select a smaller region or explicit lower scale')
  if (max !== undefined && Math.max(width, height) > max) throw new AutomationError('preview_limit', 'Preview exceeds maxDimension')
  if (typeof Worker !== 'function') throw new AutomationError('renderer_unavailable', 'Product CPU export requires the mounted renderer Worker runtime; no substitute image was generated')
  const contentsOnly = options.contentsOnly !== false
  const result = !contentsOnly && target.kind === 'selection'
    ? (await exportRasterBatch(prepared, selection.page.id, [scale], { kind: 'page', padding: 0 }, undefined, options.signal, format, bounds))[0]
    : await exportImage(prepared, selection.page.id, format, scale, undefined, options.signal, target)
  options.signal?.throwIfAborted()
  const mime = format === 'pdf' ? 'application/pdf' : `image/${format}`
  if (result.backend !== 'cpu' || result.blob.type !== mime || result.width !== width || result.height !== height) throw new AutomationError('invalid_preview', 'Product export returned inconsistent renderer, media type or dimensions')
  return { selection, target, bounds, requestedScale, scale, width, height, result, contentsOnly }
}

/** The plugin bridge returns only the bounded product bytes, including bitmap PDF. */
export async function capturePluginRegion(document: DesignDocument, options: ProductRegionOptions & { format: 'png' | 'jpeg' | 'pdf' }, maxBase64Bytes: number) {
  const { result } = await renderProductRegion(document, options, options.format)
  if (!result.blob.size) throw new AutomationError('invalid_preview', 'Product export did not return bytes')
  if (4 * Math.ceil(result.blob.size / 3) > maxBase64Bytes)
    throw new AutomationError('export_limit', 'Export exceeds the plugin transport. Lower the scale or narrow the selection.')
  const bytes = new Uint8Array(await result.blob.arrayBuffer())
  options.signal?.throwIfAborted()
  return { base64: bytesToBase64(bytes) }
}

export async function captureDesignPreview(document: DesignDocument, options: PreviewOptions = {}) {
  options.signal?.throwIfAborted()
  const format = options.format ?? 'png'
  if (!PREVIEW_FORMATS.includes(format)) throw new AutomationError('invalid_params', 'Preview format must be png, jpeg, webp or pdf')
  const { selection, target, bounds, requestedScale, scale, width, height, result, contentsOnly } = await renderProductRegion(document, options, format)
  // The transport carries base64, not raw binary. Reserve envelope/ID metadata
  // before reading or expanding the Blob, then check the exact serialized result.
  if (!result.blob.size || 4 * Math.ceil(result.blob.size / 3) > PREVIEW_LIMITS.responseBytes - PREVIEW_LIMITS.envelopeBytes) throw new AutomationError('response_limit', 'Encoded preview exceeds the 8 MiB transport budget; lower scale or narrow the selection')
  const bytes = new Uint8Array(await result.blob.arrayBuffer())
  options.signal?.throwIfAborted()
  const preview = {
    format: 'futureox.design-preview.v1', documentId: document.id, pageId: selection.page.id, nodeIds: selection.roots,
    target: target.kind, bounds, mimeType: result.blob.type, name: result.name, bytes: bytes.byteLength,
    dataUrl: `data:${result.blob.type};base64,${bytesToBase64(bytes)}`, width, height, scale, requestedScale, contentsOnly,
    naturalWidth: Math.max(1, Math.ceil(bounds.width)), naturalHeight: Math.max(1, Math.ceil(bounds.height)),
    backend: result.backend, renderer: 'product-cpu-export', screenshot: false,
    warnings: [{ code: 'CPU_EXPORT_PREVIEW', message: format === 'pdf'
      ? 'Bitmap PDF from the product CPU export. Its embedded raster represents the selected design content.'
      : 'Product CPU raster export of design content. Does not capture app chrome, selection overlays or the displayed GPU canvas; GPU/display pixel equivalence is not asserted.' }] as DesignAutomationWarning[],
  }
  if (utf8ByteLength(JSON.stringify(preview)) > PREVIEW_LIMITS.responseBytes - PREVIEW_LIMITS.envelopeBytes) throw new AutomationError('response_limit', 'Preview metadata and encoded pixels exceed the transport budget; lower scale or narrow the selection')
  options.signal?.throwIfAborted()
  return preview
}

const EMBEDDED_SOURCE_LIMITS = Object.freeze({ images: 20, depth: 64, bytes: EXPORT_LIMITS.bytes - PREVIEW_LIMITS.envelopeBytes })
const imageDataPrefix = /^data:(image\/(?:png|jpeg|gif|webp));base64,/
const validImageBase64 = /^[A-Za-z0-9+/]*={0,2}$/

function matchesImageHeader(mimeType: string, base64: string): boolean {
  try {
    const bytes = atob(base64.slice(0, 16))
    switch (mimeType) {
      case 'image/png': return bytes.startsWith('\x89PNG\r\n\x1a\n')
      case 'image/jpeg': return bytes.startsWith('\xff\xd8\xff')
      case 'image/gif': return bytes.startsWith('GIF87a') || bytes.startsWith('GIF89a')
      case 'image/webp': return bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP'
      default: return false
    }
  } catch { return false }
}

export function exportEmbeddedImages(document: DesignDocument, params: Record<string, unknown>, context: AutomationContext) {
  const nodeIds = params.nodeIds
  if (!Array.isArray(nodeIds) || !nodeIds.length || nodeIds.length > EMBEDDED_SOURCE_LIMITS.images ||
      nodeIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 128))
    throw new AutomationError('invalid_params', 'Choose 1–20 local node IDs')
  // The host grants the operation for this document/session. An explicit
  // page narrows its requested roots; contextEntries checks their membership.
  const selection = contextEntries(document, {
    ...contextOptions({ pageId: params.pageId, nodeIds }, context.pageId),
    maxDepth: EMBEDDED_SOURCE_LIMITS.depth,
  })
  const seen = new Set<string>()
  const assets: Array<{ nodeId: string; mimeType: string; base64: string }> = []
  let bytes = 0, rawImagesTruncated = Boolean(selection.omittedByDepth), unavailableImages = 0
  source: for (const { node } of selection.entries) {
    for (const paint of node.fills) {
      if (paint.kind !== 'image' || paint.video || !paint.image || seen.has(paint.image)) continue
      seen.add(paint.image)
      const prefix = imageDataPrefix.exec(paint.image)
      if (!prefix) { unavailableImages++; continue }
      const encodedLength = paint.image.length - prefix[0].length
      if (assets.length >= EMBEDDED_SOURCE_LIMITS.images || bytes + encodedLength > EMBEDDED_SOURCE_LIMITS.bytes) {
        rawImagesTruncated = true
        break source
      }
      const base64 = paint.image.slice(prefix[0].length)
      if (encodedLength % 4 || !validImageBase64.test(base64) || !matchesImageHeader(prefix[1], base64)) {
        unavailableImages++
        continue
      }
      bytes += base64.length
      assets.push({ nodeId: node.id, mimeType: prefix[1], base64 })
    }
  }
  return { format: 'futureox.design-asset-batch.v1', pageId: selection.page.id, assets,
    rawImagesOnly: true, rawImagesTruncated, unavailableImages, urls: false }
}

export function importDesignSvg(document: DesignDocument, params: Record<string, unknown>, context: AutomationContext) {
  const format = params.format ?? 'svg'
  if (!['svg', 'svgz'].includes(String(format))) throw new AutomationError('invalid_params', 'SVG import format must be svg or svgz')
  let source: string
  try {
    if (format === 'svgz') {
      if (params.content !== undefined || typeof params.base64 !== 'string' || !params.base64.length || params.base64.length > EXPORT_LIMITS.bytes || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(params.base64)) throw new Error('SVGZ requires bounded valid base64 only')
      source = decodeSvgFileBytes(base64ToBytes(params.base64), true)
    } else {
      if (params.base64 !== undefined || typeof params.content !== 'string') throw new Error('SVG requires content text only')
      source = decodeSvgFileBytes(new TextEncoder().encode(params.content))
    }
    if (typeof DOMParser !== 'function') throw new AutomationError('renderer_unavailable', 'SVG import requires the mounted XML parser runtime')
    const imported = importSvg(source, typeof params.name === 'string' ? params.name : 'Imported SVG', document.fonts)
    const result = importNativeDocument(document, { format: 'native-json', document: imported.document, pageId: params.pageId }, context)
    return { ...result, sourceFormat: format, warnings: imported.warnings, lossless: false }
  } catch (error) {
    if (error instanceof AutomationError) throw error
    throw new AutomationError('invalid_document', `SVG import failed: ${String(error)}`)
  }
}

export const exportExtensions: AutomationExtension[] = [
  { name: 'raster.sourceAssets', description: 'Read exact PNG, JPEG, GIF or WebP image bytes embedded in fills on the requested local subtrees. Up to 20 distinct sources, within the response byte budget. An explicit pageId narrows the roots to that page; otherwise uses the active page. External or invalid image references are reported separately.', mutates: false,
    inputSchema: { type: 'object', required: ['nodeIds'], additionalProperties: false,
      properties: { pageId: { type: 'string', minLength: 1, maxLength: 512 }, nodeIds: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 128 } } } },
    execute: exportEmbeddedImages },
  { name: 'svg.import', description: 'Append editable SVG text or bounded gzip SVGZ base64 through the shared SVG importer. Returns remapped node IDs and compatibility warnings; foreign format conversion is not native-lossless.', mutates: true,
    inputSchema: { type: 'object', properties: { format: { type: 'string', enum: ['svg', 'svgz'] }, content: { type: 'string' }, base64: { type: 'string' }, name: { type: 'string', maxLength: 200 }, pageId: { type: 'string' } }, additionalProperties: false }, execute: importDesignSvg },

  { name: 'vector.export', description: 'Export real editable SVG using existing native geometry and font outlines. Rejects unsupported effects or unsafe resources; never substitutes a fake screenshot.', mutates: false,
    inputSchema: { type: 'object', properties: { ...SVG_OPTION_SCHEMA, pageId: { type: 'string' }, nodeIds: { type: 'array', items: { type: 'string' }, maxItems: EXPORT_LIMITS.nodes }, maxNodes: { type: 'integer', minimum: 1, maximum: EXPORT_LIMITS.nodes } }, additionalProperties: false },
    execute: (document, params, context) => exportDesignSvg(document, { ...codeOptions(params, context.pageId), scale: params.scale as number | undefined, precision: params.precision as number | undefined, compression: params.compression as SvgExportOptions['compression'], textMode: params.textMode as SvgExportOptions['textMode'], fontMode: params.fontMode as SvgExportOptions['fontMode'], fontEmbeddingAllowed: params.fontEmbeddingAllowed as boolean | undefined }) },
  { name: 'document.import', description: 'Atomically append a validated fd binary or native-json document through the existing importer. Preserves destination identity and remaps nodes, components, tokens, fonts and interactions; returns nodeIdMap. HTML import is unsupported.', mutates: true,
    inputSchema: { type: 'object', required: ['format'], properties: { format: { type: 'string', enum: ['fd', 'native-json'] }, base64: { type: 'string' }, content: { type: 'string' }, document: { type: 'object' }, pageId: { type: 'string' } }, additionalProperties: false },
    execute: importNativeDocument },
  { name: 'code.export', description: 'Deterministic editable HTML/CSS plus stable node-ID map, portable image manifest and explicit fidelity gaps. No scripts are generated. syntax scss also returns selection-scoped Sass for bound values, unused variable modes, solid fill styles, text and effect mixins, and @at-root nesting. The css field stays the flat stylesheet.', mutates: false,
    inputSchema: { type: 'object', properties: { pageId: { type: 'string' }, nodeIds: { type: 'array', items: { type: 'string' }, maxItems: EXPORT_LIMITS.nodes }, maxNodes: { type: 'integer', minimum: 1, maximum: EXPORT_LIMITS.nodes }, syntax: { type: 'string', enum: ['css', 'scss'] } }, additionalProperties: false },
    execute: (document, params, context) => exportDesignCode(document, codeOptions(params, context.pageId)) },
  { name: 'document.export', description: 'Lossless native carrier: format fd uses the existing checksum-protected kernel binfmt codec and returns base64. Default native-json preserves compatibility. Includes nodes, tokens, fonts, components, assets and materials; native transfers capped at 32 MiB including a 64 KiB envelope reserve.', mutates: false,
    inputSchema: { type: 'object', properties: { format: { type: 'string', enum: ['fd', 'native-json'] } }, additionalProperties: false }, execute: (document, params) => params.format === 'fd' ? exportBinaryDocument(document) : exportNativeDocument(document) },
]
