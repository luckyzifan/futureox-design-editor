import {
  blank,
  container,
  node,
  paint,
  uid,
  validateDocument,
  type AutoLayout,
  type Constraints,
  type DesignDocument,
  type DesignNode,
  type Effect,
  type Network,
  type Paint,
  type Sizing,
  type Stroke,
} from './model'
import { utf8ByteLength } from './shared/encoding'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import { importDesignDependencies, remapDesignDependencies } from './design-system'
import { clearWholeTextRunColor, importFonts } from './text'
import { allParents } from './geometry'
import { isEmbeddedRasterUri } from './embedded-raster'
import { isRasterReference } from './raster-assets'
import { hasExtendedPrototypeTriggers, PROTOTYPE_TRIGGER_SCHEMA } from './prototype-triggers'
import { profileTopology, syncProfileSeamAt } from './stroke-profile'
import { prototypeInteractionNeedsSchema38 } from './schema-features'
import { hasLogic, validateLogicActions } from './prototype-logic'
import { prototypeNeedsSchema12, type PrototypeAction } from './prototype'
type PrototypeEvent = NonNullable<DesignDocument['prototype']>['interactions'][string][number]
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { sanitizeDesignSystemForUnmanaged, sanitizeNodeForUnmanaged } from './unmanaged-colors'
import { copyReferencedRasterAssets } from './raster-assets'

export const PROPERTY_PREFIX = 'FUTUREOX-DESGIN-PROPERTIES-V1\n'
export type PropertyKind = 'all' | 'fills' | 'strokes' | 'effects'
export type SelectivePasteKind =
  | 'fills-append'
  | 'fills-replace'
  | 'image-as-fill'
  | 'borders-append'
  | 'borders-replace'
  | 'shadows-append'
  | 'shadows-replace'
  | 'inner-shadows-append'
  | 'inner-shadows-replace'
  | 'effects'
  | 'position'
  | 'size'
  | 'layout'
  | 'interactions'

export type SelectiveClipboardMeta = {
  position?: { x: number; y: number }
  size?: { width: number; height: number }
  layout?: {
    layout?: AutoLayout
    sizing?: Sizing
    constraints?: Constraints
    smartLayout?: string
  }
  interactions?: PrototypeEvent[]
  styleIncludesCorners?: boolean
}

export type PropertyClipboardPacket = {
  kind: PropertyKind
  document: DesignDocument
  node: DesignNode
  selective?: SelectiveClipboardMeta
  styleIncludesCorners: boolean
}

const MAX_STACK_ITEMS = 16
const appearance = [
  'opacity',
  'blend',
  'fills',
  'strokes',
  'strokeWeights',
  'effects',
  'layout',
  'sketchFade',
  'spatial',
  'radii',
  'cornerStyle',
  'cornerStyles',
  'autoCorners',
  'smoothing',
  'cornerRadius',
  'layoutGrids',
  'clip',
  'exportSettings',
] as const
const cornerFields = new Set(['radii', 'cornerStyle', 'cornerStyles', 'autoCorners', 'smoothing', 'cornerRadius'])
const typography = ['fontSize', 'textStyle'] as const
const NODE_TARGETED_ACTIONS = new Set(['navigate', 'swap-with', 'overlay', 'swap-overlay', 'scroll-to', 'change-to', 'set-visibility'])

function fields(kind: PropertyKind, text: boolean): string[] {
  return kind === 'all'
    ? [...appearance, ...(text ? typography : [])]
    : kind === 'strokes'
      ? ['strokes', 'strokeWeights']
      : kind === 'effects'
        ? ['effects', 'sketchFade', 'spatial']
        : [kind]
}

function keepReferences(n: DesignNode, allowed: string[]) {
  const nextBindings = Object.fromEntries(Object.entries(n.bindings || {}).filter(([key]) => allowed.includes(key.split('.')[0])))
  if (Object.keys(nextBindings).length) n.bindings = nextBindings
  else delete n.bindings
  const nextStyleRefs = Object.fromEntries(Object.entries(n.styleRefs || {}).filter(([key]) => allowed.includes(key)))
  if (Object.keys(nextStyleRefs).length) n.styleRefs = nextStyleRefs
  else delete n.styleRefs
  if (!n.styleRefs?.fills) delete n.sketchLayerStyleOverridden
  if (!n.styleRefs?.textStyle) delete n.sketchTextStyleOverridden
}

function sourceStyleIncludesCorners(doc: DesignDocument, n: DesignNode): boolean {
  // Sketch's Paste Style includes a plain shape's own corners. Only a linked
  // layer style with Include Corners turned off omits them (#4738).
  const fillStyleId = n.styleRefs?.fills
  if (!fillStyleId) return true
  const style = doc.designSystem?.styles[fillStyleId]
  return style?.kind === 'paint' ? style.sketchCorners?.enabled === true : true
}

function captureSelectiveMeta(source: DesignDocument, original: DesignNode): SelectiveClipboardMeta {
  const meta: SelectiveClipboardMeta = {
    position: { x: original.transform[4], y: original.transform[5] },
    size: { width: original.width, height: original.height },
  }
  const smartLayout = readSketchNodeBinding(source, original, 'sketchInferredGroupLayout')
  if (original.layout || original.sizing || original.constraints || smartLayout) {
    meta.layout = {
      ...(original.layout ? { layout: cloneValue(original.layout) } : {}),
      ...(original.sizing ? { sizing: cloneValue(original.sizing) } : {}),
      ...(original.constraints ? { constraints: cloneValue(original.constraints) } : {}),
      ...(smartLayout ? { smartLayout } : {}),
    }
  }
  const events = source.prototype?.interactions?.[original.id]
  if (events?.length) meta.interactions = cloneValue(events)
  if (sourceStyleIncludesCorners(source, original)) meta.styleIncludesCorners = true
  return meta
}

function sanitizeSelectiveMeta(raw: unknown): SelectiveClipboardMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const out: SelectiveClipboardMeta = {}
  if (obj.position && typeof obj.position === 'object' && !Array.isArray(obj.position)) {
    const p = obj.position as Record<string, unknown>
    if (typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.y === 'number' && Number.isFinite(p.y)) {
      out.position = { x: p.x, y: p.y }
    }
  }
  if (obj.size && typeof obj.size === 'object' && !Array.isArray(obj.size)) {
    const s = obj.size as Record<string, unknown>
    if (typeof s.width === 'number' && Number.isFinite(s.width) && s.width > 0 &&
        typeof s.height === 'number' && Number.isFinite(s.height) && s.height > 0) {
      out.size = { width: s.width, height: s.height }
    }
  }
  if (obj.layout && typeof obj.layout === 'object' && !Array.isArray(obj.layout)) {
    const l = obj.layout as Record<string, unknown>
    const next: NonNullable<SelectiveClipboardMeta['layout']> = {}
    if (l.layout && typeof l.layout === 'object' && !Array.isArray(l.layout)) next.layout = cloneValue(l.layout as AutoLayout)
    if (l.sizing && typeof l.sizing === 'object' && !Array.isArray(l.sizing)) next.sizing = cloneValue(l.sizing as Sizing)
    if (l.constraints && typeof l.constraints === 'object' && !Array.isArray(l.constraints)) next.constraints = cloneValue(l.constraints as Constraints)
    if (typeof l.smartLayout === 'string' && l.smartLayout.length > 0 && l.smartLayout.length <= 4096) next.smartLayout = l.smartLayout
    if (Object.keys(next).length) out.layout = next
  }
  if (Array.isArray(obj.interactions)) {
    out.interactions = cloneValue(obj.interactions as PrototypeEvent[])
  }
  if (typeof obj.styleIncludesCorners === 'boolean') {
    out.styleIncludesCorners = obj.styleIncludesCorners
  }
  return Object.keys(out).length ? out : undefined
}

/** A style-only carrier never places source text, children, prototypes or other
 * document content on the system clipboard. Dependencies are reachable only. */
export function copyProperties(source: DesignDocument, id: string, kind: PropertyKind = 'all'): string {
  const original = source.nodes[id]
  if (!original) throw Error('请选择一个来源图层')
  const text = kind === 'all' && original.kind === 'text'
  // The carrier keeps the source layer type so frame-only 3D pose/perspective
  // and open tapered strokes remain valid document data.
  const carrier = node(text ? 'text' : original.kind, 0, 0, 100, 100)
  carrier.name = '属性'
  carrier.text = text ? 'X' : ''
  const allowed = fields(kind, text)
  for (const key of allowed) (carrier as any)[key] = cloneValue((original as any)[key])
  if (original.kind === 'ellipse') {
    if (original.arc) carrier.arc = cloneValue(original.arc)
    else delete carrier.cornerRadius
  }
  if (original.kind === 'vector' && original.strokes.some(s => s.widthProfile?.length) && !profileTopology(original).closed) {
    carrier.network = {
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'evenodd',
    }
  }
  if (kind === 'strokes' || kind === 'effects') carrier.fills = []
  carrier.bindings = cloneValue(original.bindings)
  carrier.styleRefs = cloneValue(original.styleRefs)
  if (original.sketchLayerStyleOverridden) carrier.sketchLayerStyleOverridden = true
  if (original.sketchTextStyleOverridden) carrier.sketchTextStyleOverridden = true
  // Preserve the effective variable mode at the copy site, including ancestors.
  const parents = allParents(source)
  const chain: string[] = []
  let current: string | undefined = id
  while (current && source.nodes[current]) {
    chain.unshift(current)
    current = parents.get(current)
  }
  const modes = Object.assign({}, ...chain.map(cid => source.nodes[cid].variableModes || {}))
  if (Object.keys(modes).length) carrier.variableModes = modes
  keepReferences(carrier, allowed)
  const document = blank('属性')
  // Keep the source document identity so same-document paste binds to the
  // existing variables and styles instead of cloning a detached copy.
  document.id = source.id
  document.schemaVersion = source.schemaVersion
  document.colorManagement = cloneValue(source.colorManagement)
  document.rasterProfile = source.rasterProfile
  const deps = importDesignDependencies(document, source, [carrier])
  importFonts(document, source, [carrier])
  copyReferencedRasterAssets(document, source, [carrier], [], [])
  remapDesignDependencies(carrier, deps)
  document.nodes[carrier.id] = carrier
  document.pages[0].children = [carrier.id]
  validateDocument(document)
  const selective = kind === 'all' ? captureSelectiveMeta(source, original) : undefined
  return PROPERTY_PREFIX + JSON.stringify({
    format: 'futureox-desgin-properties',
    version: 1,
    kind,
    document,
    ...(selective ? { selective } : {}),
  })
}

export function readProperties(source: string): PropertyClipboardPacket {
  if (!source.startsWith(PROPERTY_PREFIX) || utf8ByteLength(source) > 32 * 1024 * 1024)
    throw Error('无效的属性剪贴板')
  const packet = JSON.parse(source.slice(PROPERTY_PREFIX.length))
  if (packet.format !== 'futureox-desgin-properties' || packet.version !== 1 || !['all', 'fills', 'strokes', 'effects'].includes(packet.kind))
    throw Error('无效的属性剪贴板')
  validateDocument(packet.document)
  const doc = packet.document as DesignDocument
  const roots = doc.pages[0]?.children
  if (doc.pages.length !== 1 || roots.length !== 1 || Object.keys(doc.nodes).length !== 1)
    throw Error('属性剪贴板只能包含一个样式来源')
  const n = doc.nodes[roots[0]]
  if (n.children.length || n.instance || n.instanceOrigin || n.component)
    throw Error('属性剪贴板不能包含组件结构')
  const selective = sanitizeSelectiveMeta(packet.selective)
  const styleIncludesCorners = selective?.styleIncludesCorners ?? sourceStyleIncludesCorners(doc, n)
  return { kind: packet.kind, document: doc, node: n, selective, styleIncludesCorners }
}
/** Extract a selective-paste source from a regular copied node graph (`forma-nodes`). */
export function readSelectiveSourceFromGraph(encoded: string): PropertyClipboardPacket | null {
  try {
    const parsed = JSON.parse(encoded)
    if (parsed?.format !== 'forma-nodes' || parsed?.version !== 1 || !parsed?.document || !Array.isArray(parsed?.roots) || !parsed.roots.length) {
      return null
    }
    const doc = parsed.document as DesignDocument
    validateDocument(doc)
    const rootId = parsed.roots[0]
    const original = typeof rootId === 'string' ? doc.nodes[rootId] : undefined
    if (!original) return null
    const carrier = cloneValue(original)
    carrier.children = []
    delete carrier.instance
    delete carrier.instanceOrigin
    delete carrier.component
    delete carrier.componentSet
    const selective = captureSelectiveMeta(doc, original)
    const styleIncludesCorners = selective.styleIncludesCorners ?? sourceStyleIncludesCorners(doc, original)
    return { kind: 'all', document: doc, node: carrier, selective, styleIncludesCorners }
  } catch {
    return null
  }
}

function promoteSchemaForNode(target: DesignDocument, n: DesignNode, keys: readonly string[]) {
  if (target.schemaVersion < 4 && (Object.keys(n.bindings || {}).length > 0 || Object.keys(n.styleRefs || {}).length > 0)) {
    target.schemaVersion = 4
  }
  if (target.schemaVersion < 5 && n.effects.some(e => e.glass != null || e.texture != null)) {
    target.schemaVersion = 5
  }
  if (target.schemaVersion < 10 && n.exportSettings?.length) {
    target.schemaVersion = 10
  }
  if (target.schemaVersion < 14 && n.layoutGrids?.length) {
    target.schemaVersion = 14
  }
  if (target.schemaVersion < 17 && n.effects.some(e => e.kind === 'color-controls' || e.colorControls != null)) {
    target.schemaVersion = 17
  }
  if (target.schemaVersion < 18 && n.effects.some(e => e.kind === 'gaussian-blur' || e.kind === 'motion-blur')) {
    target.schemaVersion = 18
  }
  if (target.schemaVersion < 19 && n.effects.some(e => e.kind === 'zoom-blur')) {
    target.schemaVersion = 19
  }
  if (target.schemaVersion < 34 && (
    (keys.includes('fills') && n.fills.some(p => p.video)) ||
    (keys.includes('strokes') && n.strokes.some(s => s.paint.video))
  )) {
    target.schemaVersion = 34
  }
  if (target.schemaVersion < 38 && (
    n.sketchFade !== undefined ||
    n.autoCorners ||
    n.cornerStyle !== undefined ||
    n.cornerStyles !== undefined ||
    n.strokeWeights !== undefined ||
    n.strokes.some(s => s.sideWeights !== undefined) ||
    (keys.includes('fills') && n.fills.some(p => p.colorInterpolation !== undefined || p.mesh !== undefined || p.kind === 'mesh')) ||
    (keys.includes('strokes') && n.strokes.some(s => s.paint.colorInterpolation !== undefined || s.paint.mesh !== undefined || s.paint.kind === 'mesh')) ||
    Object.keys(n.bindings || {}).some(k => k.startsWith('strokeWeights.'))
  )) {
    target.schemaVersion = 38
  }
  if (target.schemaVersion < 42 && (
    (keys.includes('fills') && n.fills.some(p => p.spreadMethod !== undefined)) ||
    (keys.includes('strokes') && n.strokes.some(s => s.paint.spreadMethod !== undefined))
  )) {
    target.schemaVersion = 42
  }
}

function promoteSchemaForLayout(target: DesignDocument, layout: AutoLayout | undefined) {
  if (!layout) return
  if (layout.reverseFlow && target.schemaVersion < 22) target.schemaVersion = 22
  if (layout.bordersAffectLayout && target.schemaVersion < 30) target.schemaVersion = 30
  if (layout.stackingOrder !== undefined && target.schemaVersion < 31) target.schemaVersion = 31
  if ((layout.sketchWrapAlignment !== undefined || layout.alignContent !== undefined ||
      (layout.gridColumns?.length ?? 0) > 0 || (layout.gridRows?.length ?? 0) > 0) &&
      target.schemaVersion < 38) {
    target.schemaVersion = 38
  }
}

function shiftIndexedBindings(
  bindings: Record<string, string> | undefined,
  prefix: 'fills' | 'strokes',
  offset: number,
): Record<string, string> {
  if (!bindings) return {}
  const out: Record<string, string> = {}
  const re = new RegExp(`^${prefix}\\.(\\d+)(\\..+)$`)
  for (const [key, value] of Object.entries(bindings)) {
    const m = re.exec(key)
    if (!m) continue
    out[`${prefix}.${Number(m[1]) + offset}${m[2]}`] = value
  }
  return out
}

function remapEffectBindings(
  bindings: Record<string, string> | undefined,
  mapping: ReadonlyMap<number, number>,
): Record<string, string> {
  if (!bindings) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(bindings)) {
    if (!key.startsWith('effects.')) continue
    const rest = key.slice('effects.'.length)
    const dot = rest.indexOf('.')
    const raw = dot < 0 ? rest : rest.slice(0, dot)
    if (!/^\d+$/.test(raw)) continue
    const mapped = mapping.get(Number(raw))
    if (mapped === undefined) continue
    out[`effects.${mapped}${dot < 0 ? '' : rest.slice(dot)}`] = value
  }
  return out
}

function mergeRemappedEffectBindings(
  target: DesignNode,
  oldMapping: ReadonlyMap<number, number>,
  source: DesignNode,
  sourceMapping: ReadonlyMap<number, number>,
) {
  const next = {
    ...Object.fromEntries(Object.entries(target.bindings || {}).filter(([key]) => !key.startsWith('effects.'))),
    ...remapEffectBindings(target.bindings, oldMapping),
    ...remapEffectBindings(source.bindings, sourceMapping),
  }
  if (Object.keys(next).length) target.bindings = next
  else delete target.bindings
}

function scaleNetworkGeometry(network: Network, sx: number, sy: number): Network {
  const point = (p: { x: number; y: number }) => ({ x: p.x * sx, y: p.y * sy })
  return {
    ...network,
    vertices: network.vertices.map(vertex => ({ ...vertex, ...point(vertex) })),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: point(edge.c1) } : {}),
      ...(edge.c2 ? { c2: point(edge.c2) } : {}),
    })),
  }
}

function validAgainstDestination(doc: DesignDocument, action: PrototypeAction): boolean {
  try {
    validateLogicActions(doc, [action])
    return true
  } catch {
    return false
  }
}

function filterValidActions(doc: DesignDocument, actions: PrototypeAction[]): PrototypeAction[] {
  const valid: PrototypeAction[] = []
  for (const action of actions) {
    const copy = cloneValue(action)
    if (copy.kind === 'if') {
      copy.thenActions = copy.thenActions ? filterValidActions(doc, copy.thenActions) : []
      if (copy.elseActions) copy.elseActions = filterValidActions(doc, copy.elseActions)
      if ((copy.thenActions.length || copy.elseActions?.length) && validAgainstDestination(doc, copy)) valid.push(copy)
      continue
    }
    if (NODE_TARGETED_ACTIONS.has(copy.kind)) {
      if (copy.target && Object.hasOwn(doc.nodes, copy.target)) {
        valid.push(copy)
      }
      continue
    }
    if (copy.kind === 'set-variable') {
      if (validAgainstDestination(doc, copy)) valid.push(copy)
      continue
    }
    valid.push(copy)
  }
  return valid
}

function filterValidEvents(doc: DesignDocument, events: PrototypeEvent[]): PrototypeEvent[] {
  const out: PrototypeEvent[] = []
  for (const event of events) {
    const actions = filterValidActions(doc, event.actions)
    const endActions = event.endActions ? filterValidActions(doc, event.endActions) : undefined
    if (!actions.length && !endActions?.length) continue
    out.push({
      ...cloneValue(event),
      actions,
      ...(endActions?.length ? { endActions } : {}),
    })
  }
  return out
}

function sanitizePastedStrokeProfiles(n: DesignNode) {
  if (!n.strokes.some(s => s.widthProfile?.length)) return
  const { branched, closed } = profileTopology(n)
  if (branched || n.kind === 'text') {
    for (const stroke of n.strokes) delete stroke.widthProfile
    return
  }
  if (closed) {
    for (const stroke of n.strokes) {
      if (stroke.widthProfile?.length) syncProfileSeamAt(stroke.widthProfile, 0)
    }
  }
}

/** Called inside Editor.change so dependencies, overrides and all targets share
 * a single validated undo entry. Geometry and textual content remain authored. */
export function pasteProperties(
  target: DesignDocument,
  ids: string[],
  packet: PropertyClipboardPacket,
  options: { includeCorners?: boolean } = {},
) {
  const source = cloneValue(packet.node)
  const managed = !!target.colorManagement
  if (!managed) sanitizeNodeForUnmanaged(source, false)
  const allowed = fields(packet.kind, source.kind === 'text').filter(
    key => options.includeCorners !== false || !cornerFields.has(key),
  )
  keepReferences(source, allowed)
  const deps = importDesignDependencies(target, packet.document, [source])
  if (!managed) sanitizeDesignSystemForUnmanaged(target.designSystem, false)
  importFonts(target, packet.document, [source])
  copyReferencedRasterAssets(target, packet.document, [source], [], [])
  remapDesignDependencies(source, deps)
  const sourceIsPrimitive = ['polygon', 'star'].includes(source.kind)
  const sourceIsBox = ['rectangle', 'frame', 'section'].includes(source.kind)
  const copyCorners = options.includeCorners !== false && packet.kind === 'all' && (sourceIsPrimitive || sourceIsBox)
  for (const id of ids) {
    const n = target.nodes[id]
    if (!n) throw Error('粘贴目标已移除')
    const targetIsBox = ['rectangle', 'frame', 'section'].includes(n.kind) && !n.network
    const targetIsPrimitive = ['polygon', 'star'].includes(n.kind) && !n.network
    const keys = allowed.filter(
      key =>
        (!typography.includes(key as any) || n.kind === 'text') &&
        // Layout is owned by the structural/Layout-paste command. Copying
        // appearance must never add, overwrite or delete a container's layout.
        key !== 'layout' &&
        // Slices own no paint stack. Copying one into a slice always failed
        // document validation after the UI had already promised a paste.
        (n.kind !== 'slice' || !['fills', 'strokes', 'strokeWeights', 'effects', 'sketchFade', 'spatial',
          'radii', 'cornerStyle', 'cornerStyles', 'autoCorners', 'smoothing', 'cornerRadius'].includes(key)) &&
        (key !== 'cornerRadius' || (targetIsPrimitive && sourceIsPrimitive)) &&
        (key !== 'radii' || (targetIsBox && sourceIsBox)) &&
        (!['cornerStyle', 'cornerStyles', 'autoCorners', 'smoothing'].includes(key) || targetIsBox) &&
        (key !== 'strokeWeights' || targetIsBox) &&
        (key !== 'layoutGrids' || (n.kind === 'frame' && source.kind === 'frame')) &&
        (key !== 'clip' || (n.kind === 'frame' && source.kind === 'frame')),
    )
    for (const key of keys) {
      if ((source as any)[key] === undefined) delete (n as any)[key]
      else (n as any)[key] = cloneValue((source as any)[key])
    }
    if (keys.includes('layoutGrids') && n.layoutGrids?.length) delete n.layoutGrid
    if (keys.includes('strokes')) sanitizePastedStrokeProfiles(n)
    // Bridge single-radius primitives (polygon/star) <-> 4-corner boxes (rectangle/frame/section).
    if (copyCorners && sourceIsPrimitive && targetIsBox) {
      const r = source.cornerRadius ?? 0
      n.radii = [r, r, r, r]
    } else if (copyCorners && sourceIsBox && targetIsPrimitive) {
      const r = Math.max(...source.radii)
      if (r > 0) n.cornerRadius = r
      else delete n.cornerRadius
    }
    // Applying one text style intentionally clears mixed run formatting without
    // copying character ranges from text with a different length.
    if (packet.kind === 'all' && source.kind === 'text' && n.kind === 'text') delete n.textRuns
    // A fill pasted onto rich text must be visible: per-run colours otherwise
    // keep painting the old blue over the new red fill.
    if (keys.includes('fills') && n.kind === 'text') clearWholeTextRunColor(n)
    const bindingKeys = new Set(keys)
    if (copyCorners && sourceIsPrimitive && targetIsBox) bindingKeys.add('radii')
    if (copyCorners && sourceIsBox && targetIsPrimitive) bindingKeys.add('cornerRadius')
    const nextBindings = {
      ...Object.fromEntries(Object.entries(n.bindings || {}).filter(([key]) => !bindingKeys.has(key.split('.')[0]))),
      ...Object.fromEntries(Object.entries(source.bindings || {}).filter(([key]) => keys.includes(key.split('.')[0]))),
    }
    if (Object.keys(nextBindings).length) n.bindings = nextBindings
    else delete n.bindings
    const nextStyleRefs = {
      ...Object.fromEntries(Object.entries(n.styleRefs || {}).filter(([key]) => !keys.includes(key))),
      ...Object.fromEntries(Object.entries(source.styleRefs || {}).filter(([key]) => keys.includes(key))),
    }
    if (Object.keys(nextStyleRefs).length) n.styleRefs = nextStyleRefs
    else delete n.styleRefs
    if (target.schemaVersion < 7 && (n.cornerRadius ?? 0) !== 0) target.schemaVersion = 7
    if (keys.includes('fills')) {
      if (source.sketchLayerStyleOverridden) {
        n.sketchLayerStyleOverridden = true
        if (target.schemaVersion < 26) target.schemaVersion = 26
      } else delete n.sketchLayerStyleOverridden
    }
    if (keys.includes('textStyle')) {
      if (source.sketchTextStyleOverridden) {
        n.sketchTextStyleOverridden = true
        if (target.schemaVersion < 26) target.schemaVersion = 26
      } else delete n.sketchTextStyleOverridden
    }
    // Paste Style without Corners must keep the destination corners even when
    // the incoming linked paint style includes its own corners. Without the
    // layer-level override the kernel would re-apply the style's radii.
    if (options.includeCorners === false && targetIsBox && n.styleRefs?.fills) {
      const linked = target.designSystem?.styles[n.styleRefs.fills]
      if (linked?.kind === 'paint' && linked.sketchCorners?.enabled) {
        n.sketchLayerStyleOverridden = true
        if (target.schemaVersion < 26) target.schemaVersion = 26
      }
    }
    if (keys.includes('spatial')) {
      if (source.spatial === undefined) delete n.spatial
      else {
        const spatial = cloneValue(source.spatial)
        if (n.kind !== 'frame') { delete spatial.perspective; delete spatial.preserve3d }
        // Sections carry no 3D pose (schema validation rejects it).
        if (n.kind === 'section') delete spatial.pose
        if (spatial.pose || spatial.perspective || spatial.preserve3d) n.spatial = spatial
        else delete n.spatial
      }
      if (n.spatial) {
        const minSchema = n.spatial.preserve3d ? 25 : 24
        if (target.schemaVersion < minSchema) target.schemaVersion = minSchema
      }
    }
    promoteSchemaForNode(target, n, keys)
    if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
  }
}

/** Append an embedded raster image URI or document-local `fd-raster:` reference
 * as a new image fill on every target node. */
export function pasteImageAsFill(target: DesignDocument, ids: string[], imageUri: string) {
  if (!isRasterReference(imageUri) && !isEmbeddedRasterUri(imageUri)) throw Error('剪贴板图片格式不支持')
  for (const id of ids) {
    const n = target.nodes[id]
    if (!n) throw Error('粘贴目标已移除')
    if (n.kind === 'slice') throw Error('切片图层不支持粘贴图像填充')
    if (n.fills.length >= MAX_STACK_ITEMS) {
      throw Error(`填充数量已达上限（${MAX_STACK_ITEMS}），无法继续追加`)
    }
    const nextFill: Paint = { ...paint('#ffffff', 'image'), image: imageUri, fit: 'cover' }
    n.fills = [...n.fills, nextFill]
  }
}

/** Apply one of Sketch 2026's 14 granular Selective Paste operations inside an atomic change. */
export function pasteSelectiveProperties(
  target: DesignDocument,
  ids: string[],
  packet: PropertyClipboardPacket,
  mode: SelectivePasteKind,
) {
  if (!ids.length) throw Error('请选择未锁定的粘贴目标')
  const source = cloneValue(packet.node)
  const managed = !!target.colorManagement
  if (!managed) sanitizeNodeForUnmanaged(source, false)
  const selective = packet.selective

  if (mode === 'position') {
    const pos = selective?.position
    if (!pos) throw Error('剪贴板中没有位置信息；请先复制图层或拷贝属性')
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      n.transform = [n.transform[0], n.transform[1], n.transform[2], n.transform[3], pos.x, pos.y]
    }
    return
  }

  if (mode === 'size') {
    const size = selective?.size
    if (!size) throw Error('剪贴板中没有尺寸信息；请先复制图层或拷贝属性')
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.network) {
        const sx = n.width > 0 && Number.isFinite(n.width) ? size.width / n.width : 1
        const sy = n.height > 0 && Number.isFinite(n.height) ? size.height / n.height : 1
        n.network = scaleNetworkGeometry(n.network, sx, sy)
      }
      n.width = size.width
      n.height = size.height
    }
    return
  }

  if (mode === 'layout') {
    const layoutInfo = selective?.layout
    if (!layoutInfo || (!layoutInfo.layout && !layoutInfo.sizing && !layoutInfo.constraints && !layoutInfo.smartLayout)) {
      throw Error('剪贴板中没有布局配置')
    }
    let applied = 0
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      let touched = false
      if (layoutInfo.layout && container(n)) {
        n.layout = cloneValue(layoutInfo.layout)
        promoteSchemaForLayout(target, n.layout)
        touched = true
      }
      if (layoutInfo.sizing) {
        n.sizing = cloneValue(layoutInfo.sizing)
        touched = true
      }
      if (layoutInfo.constraints) {
        n.constraints = cloneValue(layoutInfo.constraints)
        touched = true
      }
      if (layoutInfo.smartLayout && container(n)) {
        setSketchNodeBinding(target, n, 'sketchInferredGroupLayout', layoutInfo.smartLayout)
        touched = true
      }
      if (touched) applied++
    }
    if (!applied) throw Error('所选图层不支持粘贴此布局配置')
    return
  }

  if (mode === 'interactions') {
    const events = selective?.interactions
    if (!events?.length) throw Error('剪贴板中没有原型交互')
    const valid = filterValidEvents(target, events)
    if (!valid.length) throw Error('剪贴板中的原型交互目标不存在于当前文档中')
    target.prototype ??= { interactions: {} }
    if (target.schemaVersion < 4) target.schemaVersion = 4
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      target.prototype.interactions[id] = valid.map(event => cloneValue(event))
    }
    if (hasExtendedPrototypeTriggers(target) && target.schemaVersion < PROTOTYPE_TRIGGER_SCHEMA) {
      target.schemaVersion = PROTOTYPE_TRIGGER_SCHEMA
    }
    if (prototypeNeedsSchema12(target) && target.schemaVersion < 12) {
      target.schemaVersion = 12
    }
    for (const event of valid) {
      if (prototypeInteractionNeedsSchema38(event) && target.schemaVersion < 38) {
        target.schemaVersion = 38
      }
      if ((hasLogic(event.actions) || (event.endActions && hasLogic(event.endActions))) && target.schemaVersion < 15) {
        target.schemaVersion = 15
      }
      const hasTransition = (list?: PrototypeAction[]): boolean =>
        !!list?.some(a => a.transitionStyle !== undefined || hasTransition(a.thenActions) || hasTransition(a.elseActions))
      if ((hasTransition(event.actions) || hasTransition(event.endActions)) && target.schemaVersion < 20) {
        target.schemaVersion = 20
      }
    }
    return
  }

  if (mode === 'image-as-fill') {
    const imageFill = source.fills.find(f => f.kind === 'image' && !!f.image)
    if (!imageFill?.image) throw Error('剪贴板中没有可用的图像')
    copyReferencedRasterAssets(target, packet.document, [source], [], [])
    pasteImageAsFill(target, ids, imageFill.image)
    return
  }

  // Style-stack selective operations (fills, borders, shadows, inner shadows, effects).
  const isFills = mode === 'fills-append' || mode === 'fills-replace'
  const isBorders = mode === 'borders-append' || mode === 'borders-replace'
  const isShadows = mode === 'shadows-append' || mode === 'shadows-replace'
  const isInnerShadows = mode === 'inner-shadows-append' || mode === 'inner-shadows-replace'
  const isEffects = mode === 'effects'

  const allowedKeys = isFills
    ? ['fills']
    : isBorders
      ? ['strokes', 'strokeWeights']
      : ['effects', ...(isEffects ? ['sketchFade', 'spatial'] : [])]

  keepReferences(source, allowedKeys)
  const deps = importDesignDependencies(target, packet.document, [source])
  if (!managed) sanitizeDesignSystemForUnmanaged(target.designSystem, false)
  if (isFills || isBorders) copyReferencedRasterAssets(target, packet.document, [source], [], [])
  remapDesignDependencies(source, deps)

  if (isFills) {
    if (!source.fills.length && mode === 'fills-append') throw Error('剪贴板中没有填充')
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持填充')
      if (mode === 'fills-append') {
        if (n.fills.length + source.fills.length > MAX_STACK_ITEMS) {
          throw Error(`填充数量超过上限（${MAX_STACK_ITEMS}），请使用“粘贴并替换填充”`)
        }
        const offset = n.fills.length
        const appended: Paint[] = source.fills.map(item => ({ ...cloneValue(item), id: uid() }))
        n.fills = [...n.fills, ...appended]
        const shifted = shiftIndexedBindings(source.bindings, 'fills', offset)
        if (Object.keys(shifted).length) n.bindings = { ...n.bindings, ...shifted }
      } else {
        n.fills = source.fills.map(item => ({ ...cloneValue(item), id: uid() }))
        const nextFillBindings = {
          ...Object.fromEntries(Object.entries(n.bindings || {}).filter(([k]) => !k.startsWith('fills.'))),
          ...Object.fromEntries(Object.entries(source.bindings || {}).filter(([k]) => k.startsWith('fills.'))),
        }
        if (Object.keys(nextFillBindings).length) n.bindings = nextFillBindings
        else delete n.bindings
        if (source.styleRefs?.fills) {
          n.styleRefs = { ...n.styleRefs, fills: source.styleRefs.fills }
        } else if (n.styleRefs) {
          delete n.styleRefs.fills
          if (!Object.keys(n.styleRefs).length) delete n.styleRefs
        }
      }
      if (n.kind === 'text') clearWholeTextRunColor(n)
      if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
      if (n.styleRefs?.fills) {
        const linked = target.designSystem?.styles[n.styleRefs.fills]
        if (source.sketchLayerStyleOverridden || linked?.kind !== 'paint' ||
            !equalValue(n.fills, linked.value)) {
          n.sketchLayerStyleOverridden = true
          if (target.schemaVersion < 26) target.schemaVersion = 26
        }
      } else delete n.sketchLayerStyleOverridden
      promoteSchemaForNode(target, n, ['fills'])
    }
    return
  }

  if (isBorders) {
    if (!source.strokes.length && mode === 'borders-append') throw Error('剪贴板中没有边框')
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持边框')
      if (mode === 'borders-append') {
        if (n.strokes.length + source.strokes.length > MAX_STACK_ITEMS) {
          throw Error(`边框数量超过上限（${MAX_STACK_ITEMS}），请使用“粘贴并替换边框”`)
        }
        const offset = n.strokes.length
        const appended: Stroke[] = source.strokes.map(item => {
          const copied = {
            ...cloneValue(item),
            id: uid(),
            paint: { ...cloneValue(item.paint), id: uid() },
          }
          if (copied.sideWeights === undefined) delete copied.strokeSide
          return copied
        })
        n.strokes = [...n.strokes, ...appended]
        const shifted = shiftIndexedBindings(source.bindings, 'strokes', offset)
        if (Object.keys(shifted).length) n.bindings = { ...n.bindings, ...shifted }
      } else {
        n.strokes = source.strokes.map(item => ({
          ...cloneValue(item),
          id: uid(),
          paint: { ...cloneValue(item.paint), id: uid() },
        }))
        if (['rectangle', 'frame', 'section'].includes(n.kind) && !n.network) {
          if (source.strokeWeights) n.strokeWeights = [...source.strokeWeights]
          else delete n.strokeWeights
        }
        if (n.strokeWeights === undefined) {
          for (const stroke of n.strokes) if (stroke.sideWeights === undefined) delete stroke.strokeSide
        }
        const nextBorderBindings = {
          ...Object.fromEntries(Object.entries(n.bindings || {}).filter(([k]) => !k.startsWith('strokes.') && !k.startsWith('strokeWeights.'))),
          ...Object.fromEntries(Object.entries(source.bindings || {}).filter(([k]) => k.startsWith('strokes.') || k.startsWith('strokeWeights.'))),
        }
        if (Object.keys(nextBorderBindings).length) n.bindings = nextBorderBindings
        else delete n.bindings
        if (source.styleRefs?.strokes) {
          n.styleRefs = { ...n.styleRefs, strokes: source.styleRefs.strokes }
        } else if (n.styleRefs) {
          delete n.styleRefs.strokes
          if (!Object.keys(n.styleRefs).length) delete n.styleRefs
        }
      }
      sanitizePastedStrokeProfiles(n)
      if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
      promoteSchemaForNode(target, n, ['strokes', 'strokeWeights'])
    }
    return
  }

  if (isShadows || isInnerShadows) {
    const wantedKind: Effect['kind'] = isShadows ? 'shadow' : 'inner-shadow'
    const append = mode === 'shadows-append' || mode === 'inner-shadows-append'
    const incoming = source.effects
      .map((fx, index) => ({ fx, index }))
      .filter(entry => entry.fx.kind === wantedKind)
    if (!incoming.length && append) {
      throw Error(isShadows ? '剪贴板中没有阴影' : '剪贴板中没有内阴影')
    }
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持效果')
      const oldEffects = n.effects
      const oldMapping = new Map<number, number>()
      let keptIndex = 0
      oldEffects.forEach((fx, index) => {
        if (append || fx.kind !== wantedKind) oldMapping.set(index, keptIndex++)
      })
      const kept = append ? oldEffects : oldEffects.filter(fx => fx.kind !== wantedKind)
      if (kept.length + incoming.length > MAX_STACK_ITEMS) {
        throw Error(`效果数量超过上限（${MAX_STACK_ITEMS}），无法继续追加`)
      }
      const sourceMapping = new Map<number, number>()
      incoming.forEach((entry, slot) => sourceMapping.set(entry.index, kept.length + slot))
      n.effects = [...kept, ...incoming.map(entry => ({ ...cloneValue(entry.fx), id: uid() }))]
      mergeRemappedEffectBindings(n, oldMapping, source, sourceMapping)
      if (!append && n.styleRefs) {
        delete n.styleRefs.effects
        if (!Object.keys(n.styleRefs).length) delete n.styleRefs
      }
      if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
      promoteSchemaForNode(target, n, ['effects'])
    }
    return
  }

  if (isEffects) {
    const incoming = source.effects
      .map((fx, index) => ({ fx, index }))
      .filter(entry => entry.fx.kind !== 'shadow' && entry.fx.kind !== 'inner-shadow')
    const hasFade = source.sketchFade !== undefined
    const hasSpatial = source.spatial !== undefined
    if (!incoming.length && !hasFade && !hasSpatial) throw Error('剪贴板中没有效果（渐隐/模糊/玻璃/3D）')
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持效果')
      const oldMapping = new Map<number, number>()
      let keptIndex = 0
      n.effects.forEach((fx, index) => {
        if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') oldMapping.set(index, keptIndex++)
      })
      const preservedShadows = n.effects.filter(fx => fx.kind === 'shadow' || fx.kind === 'inner-shadow')
      if (preservedShadows.length + incoming.length > MAX_STACK_ITEMS) {
        throw Error(`效果数量超过上限（${MAX_STACK_ITEMS}），无法粘贴效果`)
      }
      const sourceMapping = new Map<number, number>()
      incoming.forEach((entry, slot) => sourceMapping.set(entry.index, preservedShadows.length + slot))
      n.effects = [...preservedShadows, ...incoming.map(entry => ({ ...cloneValue(entry.fx), id: uid() }))]
      mergeRemappedEffectBindings(n, oldMapping, source, sourceMapping)
      if (hasFade) n.sketchFade = cloneValue(source.sketchFade)
      else delete n.sketchFade
      if (hasSpatial && source.spatial) {
        const spatial = cloneValue(source.spatial)
        if (n.kind !== 'frame') { delete spatial.perspective; delete spatial.preserve3d }
        if (n.kind === 'section') delete spatial.pose
        if (spatial.pose || spatial.perspective || spatial.preserve3d) n.spatial = spatial
        else delete n.spatial
      } else {
        delete n.spatial
      }
      if (n.spatial) {
        const minSchema = n.spatial.preserve3d ? 25 : 24
        if (target.schemaVersion < minSchema) target.schemaVersion = minSchema
      }
      if (n.styleRefs) {
        delete n.styleRefs.effects
        if (!Object.keys(n.styleRefs).length) delete n.styleRefs
      }
      if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
      promoteSchemaForNode(target, n, ['effects', 'sketchFade', 'spatial'])
    }
  }
}
