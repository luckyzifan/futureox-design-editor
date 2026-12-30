import { isSketchHotspot } from './sketch-hotspot'
import { pruneAnimations } from './animation'
import { resourceLimits } from './resource-budget'
import { cloneValue } from './draft'
import { immutableDocument } from './immutable-document'
import { svgEmbeddedFonts } from './svg-font-embedding'
import { applySvgLayerIds } from './svg-layer-ids'
import { bytesToDataUrl, readBlobBytes } from './shared/encoding'
import { expandRepeats, repeatSourceId, hasRepeats } from './repeat-transforms'
import { prunePrototypeReferences } from './prototype'
import { roundSvgCoordinates, svgFileBytes } from './export-options'
import { exportFileName, filename, svgExportFileName } from './export-names'
import { AVIF_P3_UNSUPPORTED, detectPngColorSpaceTag } from './export-transcode'
import { epsFromSvg } from './export-eps'
import { renderToStaticMarkup } from 'react-dom/server'
import { Scene } from './Renderer'
import {compatibleRamps, type CompatibleRamps} from './svg-perceptual'
import { boundedVectorColors, hasExtendedSketchPreview } from './export-metadata'
import { sketchMaskScene } from './render-outline-mask'
import { svgTileExpressible } from './svg-image-tile'
import { xmlSafeText } from './svg-xml'
import { scene, unionBounds, boxPoints, apply, bounds as pointBounds, intersectBounds, inverse, multiply, translate, worldMatrix, type SceneEntry } from './geometry'
import { individualStrokeWeights } from './stroke-profile'
import { maskChild, container, isIdentityImageAdjust, node as createDesignNode, paint as createPaint, stroke as createStroke, defaultTextStyle, type DesignDocument, type DesignNode, type Bounds, type Matrix, type Paint } from './model'
import { materializeRasterReferences } from './raster-assets'
import type { ColorOutput } from './color'
import { KernelClient } from './kernel/client'
import { isActiveSiblingMask } from './mask-crop'
import { clippedSiblingBounds, figmaSliceIncludesPageBackground, isSketchFrameFillIncludedInExport, layerPresetTarget, orderedSketchMask, outwardDocumentEdge, pageShowsBackgroundInExports, pdfVectorIssues, readLayerExportOptions, rotatedFrameViewport, selectionViewport, sketchSiblingClip, sketchTrimsExport, sliceExportTarget, supportsLayerRasterRegion, unsupportedMaskBlend, vectorFadeIssue, withSketchMaskCoverage, type ExportTarget } from './export-metadata'
import { isolateSelectionWithAncestorClips, shouldClipSketchAncestors, sketchClippedSelectionBounds, sketchScaledRasterBounds, sketchSvgSelectionBounds } from './sketch-export-bounds'
// Keep the existing synchronous public exports; UI-only metadata callers can
// use the light module without pulling React's SVG serializer into startup.
export { pdfVectorIssues, sliceExportTarget, type ExportTarget } from './export-metadata'
export { filename, sanitizeWindowsReservedFilename } from './export-names'
import {
  kernelBounds,
  kernelExportLayout,
  ensureKernelLayoutEngine,
  pickingGeometryEpoch,
  kernelTextLayout,
  kernelExportPlan,
  kernelSpatialDocument,
  kernelSpatialRasterDocument,
  requiresSpatialRaster,
  targetRequiresSpatialRaster,
  kernelStrokeContours,
  kernelPdfVector,
} from './kernel/picking'

const exportSources = new WeakMap<DesignDocument, DesignDocument>()
const repeatExportDocs = new WeakMap<DesignDocument, DesignDocument>()

function sameDocumentEnvelope(a: DesignDocument, b: DesignDocument): boolean {
  const keys = Object.keys(a) as (keyof DesignDocument)[]
  return keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]))
}

/** Bind a shallow frozen panel snapshot back to its proven immutable Editor
 * document so WeakMap caches (spatial projection, wire JSON, parent topology)
 * remain intact without mutating or exposing the live Editor reference. */
export function bindExportSource(snapshot: DesignDocument, source: DesignDocument): void {
  if (
    snapshot !== source &&
    Object.isFrozen(snapshot) &&
    immutableDocument(source) &&
    sameDocumentEnvelope(snapshot, source)
  ) {
    exportSources.set(snapshot, source)
  }
}

function unwrapExportSource(doc: DesignDocument): DesignDocument {
  const source = exportSources.get(doc)
  return source && sameDocumentEnvelope(doc, source) ? source : doc
}

// Hotspots participate in hit testing, not in exported artwork. Keep the
// node graph intact for instance and prototype references. Hide hotspots
// only after layout so interaction metadata cannot change the artboard.
const visualExports = new WeakMap<DesignDocument, DesignDocument>()
export function visualExportDocument(doc: DesignDocument): DesignDocument {
  const immutable = immutableDocument(doc)
  const cached = immutable ? visualExports.get(doc) : undefined
  if (cached) return cached
  let nodes: DesignDocument['nodes'] | undefined
  for (const id of Object.keys(doc.nodes)) {
    const node = doc.nodes[id]
    if (!node.visible || node.kind !== 'rectangle' || !isSketchHotspot(doc, node)) continue
    nodes ??= { ...doc.nodes }
    nodes[id] = { ...node, visible: false }
  }
  const result = nodes ? { ...doc, nodes } : doc
  if (immutable) visualExports.set(doc, result)
  return result
}

function resolveExportLayout(doc: DesignDocument, pageId?: string): DesignDocument {
  const source = unwrapExportSource(doc)
  return visualExportDocument(kernelExportLayout(source, pageId))
}

function repeatExport(doc: DesignDocument, target: ExportTarget): {doc: DesignDocument; target: ExportTarget} {
  const expanded = expandRepeats(doc)
  if (expanded === doc) return {doc,target}
  if (target.kind === 'selection') {
    const selected = new Set(target.nodeIds)
    target = {...target,nodeIds:Object.keys(expanded.nodes).filter(id=>selected.has(repeatSourceId(expanded,id)))}
  } else if (target.kind === 'slice' && target.includedLayerIds !== undefined) {
    const included = new Set(target.includedLayerIds)
    target = { ...target, includedLayerIds: Object.keys(expanded.nodes).filter(id => included.has(repeatSourceId(expanded, id))) }
  }
  let stripped = repeatExportDocs.get(expanded)
  if (!stripped) {
    // The export is a disposable visual snapshot: re-running layout/components
    // after repetition would reposition appearances (especially auto-layout).
    const nodes = Object.fromEntries(Object.entries(expanded.nodes).map(([id,source])=>{
      const n={...source}
      delete n.component;delete n.componentSet;delete n.componentKey;delete n.instance;delete n.instanceOrigin
      delete n.layout;delete n.sizing;delete n.constraints;delete n.connector
      delete n.bindings;delete n.styleRefs;delete n.variableModes
      return [id,n]
    }))
    stripped = {...expanded,nodes}
    repeatExportDocs.set(expanded, stripped)
  }
  return {doc:stripped,target}
}

/** Use the same filter for a projected PNG whether exported as a selection
 * or as part of its page. A slice retains its existing sampling policy. */
function spatialPngProfile(authored: DesignDocument, projected: DesignDocument, pageId: string, target: ExportTarget) {
  if (authored === projected || authored.colorManagement || target.kind === 'slice' ||
      (authored.rasterProfile && authored.rasterProfile !== 'analytic')) return
  const roots = target.kind === 'selection' ? target.nodeIds : projected.pages.find(page => page.id === pageId)?.children ?? []
  const pending = [...roots]
  while (pending.length) {
    const id = pending.pop()!
    const node = projected.nodes[id]
    if (!node?.visible) continue
    const source = authored.nodes[id]
    if (node.vectorGeometry && source?.vectorGeometry !== node.vectorGeometry ||
        source?.spatial?.pose?.visible && source.transform.some((value, i) => value !== node.transform[i]))
      return 'figma' as const
    for (const child of node.children) pending.push(child)
  }
}
/** The vector writer admits one page only. Re-rooting a selection or the
 * current page leaves every other node in the copied map, and native
 * validation rejects that as an unreachable node. Drop those nodes from this
 * disposable snapshot, then drop metadata that named them. The authored
 * document, its history and its references are not modified. */
function closeVectorExportSnapshot(shifted: DesignDocument, repeatedVisual: boolean, pageId = shifted.pages[0]?.id) {
  const reachable = new Set<string>()
  const rootPage = shifted.pages.find((page) => page.id === pageId) ?? shifted.pages[0]
  const pending = [...rootPage.children]
  while (pending.length) {
    const id = pending.pop()!
    if (reachable.has(id)) continue
    reachable.add(id)
    pending.push(...shifted.nodes[id].children)
  }
  const previousNodes = shifted.nodes
  const dropped = Object.keys(previousNodes).some((id) => !reachable.has(id))
  if (repeatedVisual || dropped)
    shifted.nodes = Object.fromEntries(Object.entries(previousNodes).filter(([id]) => reachable.has(id)))
  if (repeatedVisual) {
    delete shifted.prototype
    delete shifted.reviews
    shifted.animations = []
    return
  }
  if (!dropped) return
  const pageIds = new Set(shifted.pages.map((page) => page.id))
  if (shifted.reviews?.some((review) => !pageIds.has(review.pageId) || (review.nodeId !== undefined && !reachable.has(review.nodeId))))
    shifted.reviews = shifted.reviews.filter((review) => pageIds.has(review.pageId) && (review.nodeId === undefined || reachable.has(review.nodeId)))
  if (shifted.prototype) {
    shifted.prototype = cloneValue(shifted.prototype)
    prunePrototypeReferences({ ...shifted, nodes: previousNodes }, shifted)
    if (!shifted.prototype.startNode && !shifted.prototype.flows?.length && Object.keys(shifted.prototype.interactions).length === 0)
      delete shifted.prototype
  }
  if (shifted.animations?.length) {
    const animations = cloneValue(shifted.animations)
    const holder = { ...shifted, animations }
    pruneAnimations(holder)
    shifted.animations = holder.animations
  }
  for (const [id, node] of Object.entries(shifted.nodes)) {
    const connector = node.connector
    if (!connector) continue
    const detach = (end: typeof connector.from) => (end.nodeId && !reachable.has(end.nodeId) ? { point: end.point } : end)
    const from = detach(connector.from)
    const to = detach(connector.to)
    if (from !== connector.from || to !== connector.to)
      shifted.nodes[id] = { ...node, connector: { ...connector, from, to } }
  }
  const next = { ...shifted.nodes }
  let rewritten = false
  for (const [id, node] of Object.entries(next)) {
    if (node.instance && !next[node.instance.componentId]?.component) {
      const copy = { ...node }
      delete copy.instance
      next[id] = copy
      rewritten = true
    }
  }
  for (const [id, node] of Object.entries(next)) {
    if (node.instanceOrigin && !next[node.instanceOrigin.owner]?.instance) {
      const copy = { ...node }
      delete copy.instanceOrigin
      next[id] = copy
      rewritten = true
    }
  }
  if (rewritten) shifted.nodes = next
}
/** A slice owns only the layers that intersect its explicit viewport. Page
 * siblings outside the slice must not be serialized or veto vector export.
 * Ancestors of an intersecting overflow child stay in the snapshot (with only
 * their relevant children) so world transforms, clipping, opacity and group
 * scoping survive instead of promoting a child with its local transform. */
function sliceVectorSnapshot(
  doc: DesignDocument,
  pageId: string,
  slice: Bounds,
  repeatedVisual: boolean,
  groupNodeId?: string,
  includedLayerIds?: readonly string[],
) {
  const page = doc.pages.find((candidate) => candidate.id === pageId)
  if (!page) throw new Error('导出页面不存在')
  const entries = scene(doc, pageId)
  const includedSet = includedLayerIds !== undefined ? new Set(includedLayerIds) : undefined
  const includedSubtree = new Set<string>()
  if (includedSet) {
    for (const entry of entries) {
      if (includedSet.has(entry.id) || entry.ancestors.some((id) => includedSet.has(id))) {
        includedSubtree.add(entry.id)
      }
    }
  }
  const inside = entries.filter((entry) => {
    const node = doc.nodes[entry.id]
    if (!node || node.kind === 'slice') return false
    if (groupNodeId && entry.id !== groupNodeId && !entry.ancestors.includes(groupNodeId)) return false
    if (includedSet && !includedSubtree.has(entry.id)) return false
    const margin = effectMargin(doc, node, entry.matrix) + strokeMargin(node, entry.matrix)
    const ink = margin > 0 ? grow(entry.hitBounds || entry.bounds, margin) : (entry.hitBounds || entry.bounds)
    return intersectBounds(ink, slice) !== null
  })
  const keep = new Set<string>()
  const ancestorShells = new Set<string>()
  const addAncestors = (entry: SceneEntry) => {
    for (const ancestor of entry.ancestors) {
      keep.add(ancestor)
      if (includedSet && !includedSubtree.has(ancestor)) ancestorShells.add(ancestor)
    }
  }
  for (const entry of inside) {
    keep.add(entry.id)
    addAncestors(entry)
  }
  // Masks and boolean operands are parts of a kept appearance even when their
  // own bounds do not intersect the viewport.
  const addSubtree = (id: string) => {
    const node = doc.nodes[id]
    if (!node) return
    ancestorShells.delete(id)
    if (keep.has(id)) return
    keep.add(id)
    for (const childId of node.children) addSubtree(childId)
  }
  const pending = [...keep]
  while (pending.length) {
    const id = pending.pop()
    if (id === undefined) continue
    const node = doc.nodes[id]
    if (!node) continue
    if (node.booleanOperation && (!includedSet || includedSubtree.has(id))) {
      for (const childId of node.children) addSubtree(childId)
    }
    if (maskChild(doc, node) && (!includedSet || includedSubtree.has(id))) {
      for (const childId of node.children) {
        if (doc.nodes[childId]?.mask && !keep.has(childId)) {
          addSubtree(childId)
        }
      }
    }
    // A kept container may supply a sibling mask for its kept children.
    if (includedSet) {
      for (let i = 0; i < node.children.length; i++) {
        const childId = node.children[i]
        if (!keep.has(childId)) continue
        const keptChild = doc.nodes[childId]
        if (!keptChild || keptChild.maskChain === 'break') continue
        for (let k = i - 1; k >= 0; k--) {
          const sibId = node.children[k]
          const sib = doc.nodes[sibId]
          if (!sib) continue
          if (sib.mask && !keep.has(sibId)) addSubtree(sibId)
          if (sib.maskChain === 'break') break
        }
      }
    } else {
      for (const childId of node.children) {
        if (keep.has(childId)) continue
        if (doc.nodes[childId]?.mask) addSubtree(childId)
      }
    }
  }
  const nodes = { ...doc.nodes }
  for (const id of keep) {
    const node = doc.nodes[id]
    if (!node) continue
    const children = node.children.filter((childId) => keep.has(childId))
    if (ancestorShells.has(id)) {
      // Excluded ancestor containers stay as transparent shells so container
      // opacity, blend, clip, and transforms still govern included descendants (#7345).
      nodes[id] = {
        ...node,
        children,
        fills: [],
        strokes: [],
        effects: [],
        sketchFade: undefined,
      }
    } else if (children.length !== node.children.length) {
      nodes[id] = { ...node, children }
    }
  }
  const roots = page.children.filter((id) => keep.has(id))
  const snapshot: DesignDocument = {
    ...doc,
    // Other pages are not part of this slice; keeping them would leave their
    // children pointing at nodes pruned below, failing document validation.
    pages: doc.pages.filter((candidate) => candidate.id === pageId)
      .map((candidate) => ({ ...candidate, children: roots })),
    nodes,
  }
  closeVectorExportSnapshot(snapshot, repeatedVisual, pageId)
  return snapshot
}
function projectExportAxes(doc: DesignDocument, pageId: string, transform: Matrix): DesignDocument {
  const matrix=inverse(transform),page=doc.pages.find(p=>p.id===pageId)
  if(!page)throw new Error('导出页面不存在')
  const nodes={...doc.nodes}
  for(const id of page.children)nodes[id]={...nodes[id],transform:multiply(matrix,nodes[id].transform)}
  return {...doc,nodes}
}

/** Nodes that actually take part in an export target. Spatial materials on
 * other pages, outside slice bounds, or outside a group-only slice must not
 * gate or alter this target's output (#3762 #3761). */
function exportSpatialScope(doc: DesignDocument, pageId: string, target: ExportTarget): string[] {
  if (target.kind === 'selection') return target.nodeIds
  if (!doc.pages.some(page => page.id === pageId)) return []
  const entries = scene(doc, pageId)
  if (target.kind === 'page') return entries.map(entry => entry.id)
  const bounds = target.transform
    ? pointBounds(boxPoints(target.bounds).map(point => apply(target.transform!, point)))
    : target.bounds
  const groupId = target.exportGroupContentsOnly && target.groupNodeId ? target.groupNodeId : undefined
  const includedSet = target.includedLayerIds !== undefined ? new Set(target.includedLayerIds) : undefined
  return entries
    .filter(entry =>
      (!groupId || entry.id === groupId || entry.ancestors.includes(groupId)) &&
      (!includedSet || includedSet.has(entry.id) || entry.ancestors.some(a => includedSet.has(a))) &&
      intersectBounds(entry.bounds, bounds))
    .map(entry => entry.id)
}
function exportAxes(doc: DesignDocument, pageId: string, target: ExportTarget) {
  if (target.kind === 'slice') return target
  if (target.kind !== 'selection' || target.nodeIds.length !== 1) return
  if (!target.localAxes && (target.boundsMode === 'layer-box' || target.bounds)) return
  const frame = doc.nodes[target.nodeIds[0]]
  if (frame?.kind !== 'frame') return
  const axes = rotatedFrameViewport(frame, worldMatrix(doc, frame.id))
  return axes && scene(doc, pageId).some(entry => entry.id === frame.id) ? axes : undefined
}

/** Parse alpha of a page background color string. Hidden Figma page
 * backgrounds carry alpha 0 and must stay transparent in vector exports. */
function pageBackgroundAlpha(value: string | undefined): number {
  const raw = value?.trim().toLowerCase()
  if (!raw || raw === 'none' || raw === 'transparent') return 0
  const hex = /^#([0-9a-f]{4}|[0-9a-f]{8})$/.exec(raw)
  if (hex) {
    const digits = hex[1]
    const alpha = digits.length === 4 ? parseInt(digits[3] + digits[3], 16) : parseInt(digits.slice(6, 8), 16)
    return alpha / 255
  }
  const colorFn = /^color\([^/)]+\/\s*([^)]+)\)$/.exec(raw)
  if (colorFn) {
    const token = colorFn[1].trim()
    const alpha = token.endsWith('%') ? Number(token.slice(0, -1)) / 100 : Number(token)
    return Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
  }
  const rgba = /^rgba?\(\s*([^)]+)\)$/.exec(raw)
  if (rgba) {
    const parts = rgba[1].replace('/', ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 4) {
      const token = parts[3]
      const alpha = token.endsWith('%') ? Number(token.slice(0, -1)) / 100 : Number(token)
      return Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
    }
  }
  return 1
}

/** Prepend a disposable opaque backdrop rectangle behind exported page roots
 * when an explicit background color is requested (e.g. slice background color
 * or non-transparent page export). Never mutates the authored document. */
export function withExportBackdrop(
  doc: DesignDocument,
  pageId: string,
  box: Bounds,
  color: string,
): { doc: DesignDocument; backdropId: string } {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return { doc, backdropId: '' }
  const backdrop = createDesignNode('rectangle', box.x, box.y, Math.max(1, box.width), Math.max(1, box.height))
  backdrop.name = '__export_backdrop__'
  backdrop.fills = [createPaint(color)]
  backdrop.strokes = []
  backdrop.effects = []
  return {
    backdropId: backdrop.id,
    doc: {
      ...doc,
      nodes: { ...doc.nodes, [backdrop.id]: backdrop },
      pages: doc.pages.map(p => p.id === pageId ? { ...p, children: [backdrop.id, ...p.children] } : p),
    },
  }
}

/** Return a disposable copy of the document with selected root frame fills
 * stripped so a filled frame can be exported with a transparent background. */
export function withTransparentSelectedFrames(
  doc: DesignDocument,
  nodeIds: readonly string[],
): DesignDocument {
  let changed = false
  const nodes = { ...doc.nodes }
  for (const id of nodeIds) {
    const current = nodes[id]
    if (current && current.kind === 'frame' && current.fills.some(fill => fill.visible)) {
      nodes[id] = { ...current, fills: [] }
      changed = true
    }
  }
  return changed ? { ...doc, nodes } : doc
}

function pageFrameIds(doc: DesignDocument, pageId: string): string[] {
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  const ids: string[] = []
  const seen = new Set<string>()
  const stack = [...page.children]
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const cur = doc.nodes[id]
    if (!cur) continue
    if (cur.kind === 'frame') ids.push(id)
    else if (cur.kind === 'section' || cur.kind === 'group') stack.push(...cur.children)
  }
  return ids
}

/** Strip authored frame fills that Sketch excludes from exports. Mirrors the
 * native PNG rule: a frame owns its descendants' export flags, so nested
 * frames are only checked when they themselves become export roots. */
function omitExportFrameFills(doc: DesignDocument, pageId: string, target: ExportTarget): DesignDocument {
  const ids: string[] = []
  if (target.kind === 'selection') {
    for (const id of target.nodeIds) {
      const node = doc.nodes[id]
      if (node?.kind === 'frame' && node.fills.length && !isSketchFrameFillIncludedInExport(doc, node)) ids.push(id)
    }
  } else {
    const page = doc.pages.find(item => item.id === pageId)
    if (!page) return doc
    const seen = new Set<string>()
    const stack = [...page.children]
    while (stack.length) {
      const id = stack.pop()!
      if (seen.has(id)) continue
      seen.add(id)
      const node = doc.nodes[id]
      if (!node) continue
      if (node.kind === 'frame') {
        if (node.fills.length && !isSketchFrameFillIncludedInExport(doc, node)) ids.push(id)
      } else if (node.kind === 'section' || node.kind === 'group') {
        stack.push(...node.children)
      }
    }
  }
  if (!ids.length) return doc
  const nodes = { ...doc.nodes }
  for (const id of ids) nodes[id] = { ...nodes[id], fills: [] }
  return { ...doc, nodes }
}

function effectExportMargin(effect: DesignNode['effects'][number], node?: DesignNode): number {
  if (!effect.visible) return 0
  if (
    effect.kind === 'background-blur' ||
    effect.kind === 'inner-shadow' ||
    effect.kind === 'glass' ||
    effect.kind === 'noise'
  ) {
    return 0
  }
  if (effect.kind === 'texture') {
    if (effect.texture?.clipToShape !== false && effect.texture) return 0
    return effect.texture ? effect.radius * 2 : Math.abs(effect.amount) * 2
  }
  if (effect.kind === 'zoom-blur') {
    const amount = effect.zoomBlur?.amount ?? effect.radius
    if (amount <= 0) return 0
    const near = Math.max(1e-6, Math.min(Math.pow(0.98, amount), Math.exp(-amount / 50)))
    const factor = Math.min(16, 1 / near - 1)
    let maxDist = 0
    if (node) {
      const cx = (effect.zoomBlur?.center?.[0] ?? 0.5) * node.width
      const cy = (effect.zoomBlur?.center?.[1] ?? 0.5) * node.height
      maxDist = Math.max(
        Math.hypot(0 - cx, 0 - cy),
        Math.hypot(node.width - cx, 0 - cy),
        Math.hypot(0 - cx, node.height - cy),
        Math.hypot(node.width - cx, node.height - cy),
      )
    }
    return Math.max(Math.min(2048, maxDist * factor), 3 * amount) + 2
  }
  if (effect.kind === 'gaussian-blur') {
    if (effect.gradientBlur?.sketch) {
      const strongest = effect.gradientBlur.sketch.stops.reduce((m, s) => Math.max(m, Math.max(0, Math.min(1, s.strength))), 0)
      return Math.min(2048, effect.radius * strongest * 3 + 2)
    }
    return effect.radius > 0 ? effect.radius * 3 + 2 : 0
  }
  if (effect.kind === 'blur') {
    if (effect.gradientBlur && !effect.gradientBlur.sketch) {
      const peak = Math.max(effect.gradientBlur.startCount, effect.gradientBlur.endCount, 1)
      return Math.min(2048, effect.radius * peak * 2)
    }
    return effect.radius * 2
  }
  if (effect.kind === 'motion-blur') {
    return effect.radius > 0 ? effect.radius * 3 + 2 : 0
  }
  return effect.radius * 2 + Math.abs(effect.spread) + Math.abs(effect.x) + Math.abs(effect.y)
}

/** Page presentation retains its explicit historical 40-unit margin. */
export function exportBounds(doc: DesignDocument, pageId: string, padding = 40) {
  return paintBounds(visualExportDocument(doc), pageId, padding, false)
}

/** For trimmed vector exports Sketch measures enabled geometry, including a
 * fill with zero alpha. Unpainted frames only contribute their clipping box. */
function paintBounds(doc: DesignDocument, pageId: string, padding: number, vectorTrim: boolean) {
  doc = sketchMaskScene(kernelSpatialDocument(expandRepeats(doc)))
  if (!Number.isFinite(padding) || padding < 0 || padding > 1e6)
    throw new Error('页面留白必须为 0–1000000')
  if (!doc.pages.some((p) => p.id === pageId)) throw new Error('导出页面不存在')
  const entries = scene(doc, pageId).filter(e=>doc.nodes[e.id].kind!=='slice')
  const byId = new Map(entries.map((e) => [e.id, e]))
  const masks = new Set(entries.map((e) => maskChild(doc, doc.nodes[e.id])?.id).filter(Boolean))
  const expand = (b: Bounds, margin: number) => ({
    x: b.x - margin,
    y: b.y - margin,
    width: b.width + margin * 2,
    height: b.height + margin * 2,
  })
  const intersect = (a: Bounds, b: Bounds): Bounds => {
    const x = Math.max(a.x, b.x),
      y = Math.max(a.y, b.y)
    return {
      x,
      y,
      width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
      height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
    }
  }
  const effectBounds = (id: string, b: Bounds) => {
    const n = doc.nodes[id],
      m = byId.get(id)!.matrix
    const scale = Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]))
    const margin = n.effects.reduce((v, f) => v + effectExportMargin(f, n), 0) * scale
    return margin > 0 ? expand(b, margin) : b
  }
  const visible: Bounds[] = []
  for (const e of entries) {
    const n = doc.nodes[e.id]
    if (
      (!vectorTrim && n.opacity <= 0 && !n.sketchFade?.enabled) ||
      masks.has(e.id) ||
      e.ancestors.some((id) => masks.has(id) || (!vectorTrim && doc.nodes[id].opacity <= 0 && !doc.nodes[id].sketchFade?.enabled))
    )
      continue
    if (n.kind === 'group' && !n.fills.some((p) => p.visible) && !n.strokes.some((s) => s.visible))
      continue
    let geometry = e.hitBounds || e.bounds
    if (vectorTrim) {
      const fill = kernelBounds(n, e.matrix) || e.bounds
      const parts: Bounds[] = []
      if (n.fills.some(p => p.visible)) parts.push(fill)
      if (n.strokes.some(s => s.visible && s.paint.visible)) {
        kernelStrokeContours(n).forEach((contours, i) => {
          const stroke = n.strokes[i]
          if (!stroke.visible || !stroke.paint.visible) return
          const points = contours.flatMap(contour => contour.map(p => apply(e.matrix, p)))
          if (!points.length) return
          const band = pointBounds(points)
          parts.push(stroke.align === 'inside' ? intersect(band, fill) : band)
        })
      }
      if (!parts.length) continue
      geometry = unionBounds(parts)
    } else if (n.kind === 'text') {
      const ink = kernelTextLayout(n).bounds
      if (ink) {
        const padding = Math.max(0, ((e.hitBounds?.width || e.bounds.width) - e.bounds.width) / 2)
        geometry = unionBounds([
          geometry,
          expand(pointBounds(boxPoints(ink).map((p) => apply(e.matrix, p))), padding),
        ])
      }
    }
    let b = effectBounds(e.id, geometry)
    for (const id of [...e.ancestors].reverse()) {
      const parent = doc.nodes[id],
        entry = byId.get(id)!
      const mask = maskChild(doc, parent),
        maskEntry = mask && byId.get(mask.id)
      if (mask && maskEntry)
        b =
          mask.opacity <= 0
            ? { ...b, width: 0, height: 0 }
            : intersect(b, effectBounds(mask.id, maskEntry.hitBounds || maskEntry.bounds))
      if (parent.clip) b = intersect(b, entry.bounds)
      if (b.width <= 0 || b.height <= 0) break
      b = effectBounds(id, b)
    }
    if (b.width > 0 && b.height > 0) visible.push(b)
  }
  const box = unionBounds(visible)
  if (vectorTrim) {
    const x = outwardDocumentEdge(box.x, 'floor'), y = outwardDocumentEdge(box.y, 'floor')
    return { x, y,
      width: outwardDocumentEdge(box.x + box.width, 'ceil') - x,
      height: outwardDocumentEdge(box.y + box.height, 'ceil') - y,
    }
  }
  return {
    x: box.x - padding,
    y: box.y - padding,
    width: Math.max(1, box.width + padding * 2),
    height: Math.max(1, box.height + padding * 2),
  }
}

type PageSceneIndex = {
  spatialDoc: DesignDocument
  entries: SceneEntry[]
  byId: Map<string, SceneEntry>
  bySourceId: Map<string, SceneEntry[]>
  strokeBounds: Map<string, Bounds>
}

const immutablePageScenes = new WeakMap<DesignDocument, { epoch: object; pages: Map<string, PageSceneIndex> }>()

function buildPageSceneIndex(doc: DesignDocument, pageId: string): PageSceneIndex {
  const spatialDoc = kernelSpatialDocument(expandRepeats(doc))
  const entries = scene(spatialDoc, pageId)
  const byId = new Map<string, SceneEntry>()
  const bySourceId = new Map<string, SceneEntry[]>()
  for (const entry of entries) {
    byId.set(entry.id, entry)
    const sourceId = repeatSourceId(spatialDoc, entry.id)
    const bucket = bySourceId.get(sourceId)
    if (bucket) bucket.push(entry)
    else bySourceId.set(sourceId, [entry])
  }
  return { spatialDoc, entries, byId, bySourceId, strokeBounds: new Map() }
}

function effectMargin(_doc: DesignDocument, node: DesignNode, matrix: Matrix): number {
  if (!node.effects.some(effect => effect.visible)) return 0
  const scale = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  return node.effects.reduce((value, effect) => value + effectExportMargin(effect, node), 0) * scale
}

function strokeMargin(node: DesignNode, matrix: Matrix): number {
  const scale = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  const margin = node.strokes
    .filter(s => s.visible && s.paint.visible)
    .reduce((best, s) => {
      const factor = s.align === 'inside' ? 0 : s.align === 'outside' ? 1 : 0.5
      if (factor === 0) return best
      const width = individualStrokeWeights(node, s)?.reduce((max, w) => Math.max(max, w), 0) ?? s.width
      return Math.max(best, width * factor)
    }, 0)
  return margin * scale
}

/** Selection/layer exports crop to the ink users can see: effects, outside
 * strokes and unclipped child overflow must widen the box exactly like the
 * full-page exporter already does. */
const grow = (bounds: Bounds, margin: number): Bounds => ({ x: bounds.x - margin, y: bounds.y - margin, width: bounds.width + margin * 2, height: bounds.height + margin * 2 })

function maskHasZeroCoverage(mask: DesignNode): boolean {
  if (mask.maskType === 'shape' || mask.sketchFade?.enabled || mask.opacity > 0) return false
  const hasFill = mask.fills.some(p => p.visible && p.opacity > 0)
  const hasStroke = mask.strokes.some(s => s.visible && s.width > 0 && s.paint.visible && s.paint.opacity > 0)
  const bareOutline = mask.maskType === 'outline' && !hasFill && !hasStroke && mask.children.length === 0
  return !bareOutline
}

function nodeInkBounds(
  doc: DesignDocument,
  node: DesignNode,
  matrix: Matrix,
  cache: Map<string, Bounds>,
  byId?: ReadonlyMap<string, SceneEntry>,
  entryBounds?: Bounds,
): Bounds {
  const cached = cache.get(node.id)
  if (cached) return cached
  const hasStrokeInk = node.strokes.some(s => s.visible && s.paint.visible &&
    (individualStrokeWeights(node, s)?.some(w => w > 0) ?? s.width > 0))
  const baseBounds = entryBounds ?? byId?.get(node.id)?.bounds
  const ownFallback = baseBounds
    ?? pointBounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map((point) => apply(matrix, point)))
  const isPlainGroup = node.kind === 'group' && !node.booleanOperation
  const childParts: Bounds[] = []
  let fallbackMask: Bounds | null = null
  if (node.clip === false) {
    let activeMask: Bounds | 'empty' | null = null
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      const childEntry = byId?.get(childId)
      if (isActiveSiblingMask(child)) {
        const childMatrix = childEntry?.matrix ?? multiply(matrix, child.transform)
        const maskBounds = child.visible
          ? nodeInkBounds(doc, child, childMatrix, cache, byId, childEntry?.bounds)
          : (kernelBounds(child, childMatrix) ?? pointBounds(boxPoints({ x: 0, y: 0, width: child.width, height: child.height }).map(point => apply(childMatrix, point))))
        if (maskHasZeroCoverage(child)) {
          activeMask = 'empty'
        } else {
          activeMask = maskBounds
          fallbackMask ??= maskBounds
        }
        if (child.maskType === 'shape' && child.visible && (child.opacity > 0 || !!child.sketchFade?.enabled)) {
          childParts.push(maskBounds)
        }
        continue
      }
      if (!child.visible) continue
      if (byId && !childEntry) continue
      if (child.maskChain === 'break') activeMask = null
      if (activeMask === 'empty') continue
      const childBounds = nodeInkBounds(
        doc,
        child,
        childEntry?.matrix ?? multiply(matrix, child.transform),
        cache,
        byId,
        childEntry?.bounds,
      )
      if (activeMask) {
        const clipped = intersectBounds(childBounds, activeMask)
        if (clipped) childParts.push(clipped)
      } else {
        childParts.push(childBounds)
      }
    }
  }
  let value = isPlainGroup
    ? (childParts.length ? unionBounds(childParts) : (fallbackMask ?? ownFallback))
    : ownFallback
  if (hasStrokeInk && !container(node)) {
    const paths = kernelStrokeContours(node)
    const points = paths.flatMap((segments, index) =>
      node.strokes[index].visible && node.strokes[index].paint.visible
        ? segments.flat().map((point) => apply(matrix, point)) : [])
    if (points.length) value = unionBounds([value, pointBounds(points)])
  } else if (hasStrokeInk) {
    value = grow(value, strokeMargin(node, matrix))
  }
  const effects = effectMargin(doc, node, matrix)
  if (effects > 0) value = grow(value, effects)
  if (!isPlainGroup && childParts.length) {
    value = unionBounds([value, ...childParts])
  }
  cache.set(node.id, value)
  return value
}

function entryStrokeExpandedBounds(
  doc: DesignDocument,
  entry: SceneEntry,
  cache?: Map<string, Bounds>,
  byId?: ReadonlyMap<string, SceneEntry>,
): Bounds {
  const cached = cache?.get(entry.id)
  if (cached) return cached
  const value = nodeInkBounds(doc, doc.nodes[entry.id], entry.matrix, new Map(), byId, entry.bounds)
  cache?.set(entry.id, value)
  return value
}

/** A Sketch section without any visible paint still has an authored box, but
 * its vector viewport shrinks to the visible content instead of keeping the
 * surrounding transparent block. Sections with fills, strokes or effects keep
 * their authored block. */
function unfilledSection(node: DesignNode): boolean {
  return node.kind === 'section' &&
    !node.mask &&
    !node.fills.some((fill) => fill.visible && fill.opacity > 0) &&
    !node.strokes.some((stroke) => stroke.visible && stroke.paint.visible && stroke.width > 0) &&
    !node.effects.some((effect) => effect.visible)
}

function unfilledSectionContentBounds(
  doc: DesignDocument,
  pageId: string,
  rootId: string,
): Bounds | undefined {
  const root = doc.nodes[rootId]
  if (!root || !unfilledSection(root)) return
  const entries = scene(doc, pageId)
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const cache = new Map<string, Bounds>()
  const visit = (node: DesignNode, entry: SceneEntry): Bounds | undefined => {
    if (!node.visible || (node.opacity <= 0 && !node.sketchFade?.enabled)) return
    if (unfilledSection(node)) {
      const parts: Bounds[] = []
      for (const childId of node.children) {
        const child = doc.nodes[childId]
        const childEntry = byId.get(childId)
        if (!child || !childEntry) continue
        const part = visit(child, childEntry)
        if (part) parts.push(part)
      }
      if (!parts.length) return
      const content = unionBounds(parts)
      if (node.clip) {
        const box = pointBounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height })
          .map((point) => apply(entry.matrix, point)))
        return intersectBounds(content, box) ?? undefined
      }
      return content
    }
    const value = nodeInkBounds(doc, node, entry.matrix, cache, byId, entry.bounds)
    return value.width > 0 && value.height > 0 ? value : undefined
  }
  const parts: Bounds[] = []
  for (const childId of root.children) {
    const child = doc.nodes[childId]
    const childEntry = byId.get(childId)
    if (!child || !childEntry) continue
    const part = visit(child, childEntry)
    if (part) parts.push(part)
  }
  if (!parts.length) return
  const content = unionBounds(parts)
  const box = pointBounds(boxPoints({ x: 0, y: 0, width: root.width, height: root.height })
    .map((point) => apply(root.transform, point)))
  const clipped = root.clip ? intersectBounds(content, box) : content
  if (!clipped) return
  return clipped.width > 0 && clipped.height > 0 ? clipped : undefined
}

function checkedExportRegion(box: Bounds): Bounds {
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0 ||
      Math.max(Math.abs(box.x), Math.abs(box.y), box.width, box.height) > 1e9) throw new Error('导出边界无效')
  return { ...box }
}

const EXPORT_SESSION_CACHE_LIMIT = 4

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, limit = EXPORT_SESSION_CACHE_LIMIT) {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > limit) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

function getBoundedCache<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const hit = cache.get(key)
  if (hit !== undefined) {
    cache.delete(key)
    cache.set(key, hit)
  }
  return hit
}

function ownedUint8Array(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes as Uint8Array<ArrayBuffer>
  }
  return new Uint8Array(bytes)
}

function targetBoundsWithCache(
  doc: DesignDocument,
  pageId: string,
  target: ExportTarget,
  sessionScenes?: WeakMap<DesignDocument, Map<string, PageSceneIndex>>,
): Bounds {
  doc = unwrapExportSource(doc)
  if (target.kind === 'page') return exportBounds(doc, pageId, target.padding ?? 40)
  if (target.kind === 'slice') return checkedExportRegion(target.bounds)
  const ids = new Set(target.nodeIds)
  if (!ids.size || ids.size > 1000) throw new Error('请选择当前页面的 1–1000 个可见图层')
  let index: PageSceneIndex | undefined
  if (sessionScenes) {
    let pages = sessionScenes.get(doc)
    if (!pages) {
      pages = new Map()
      sessionScenes.set(doc, pages)
    }
    index = getBoundedCache(pages, pageId)
    if (!index) {
      index = buildPageSceneIndex(doc, pageId)
      setBoundedCache(pages, pageId, index)
    }
  } else if (immutableDocument(doc)) {
    const epoch = pickingGeometryEpoch()
    let record = immutablePageScenes.get(doc)
    if (!record || record.epoch !== epoch) {
      record = { epoch, pages: new Map() }
      immutablePageScenes.set(doc, record)
    }
    index = getBoundedCache(record.pages, pageId)
    if (!index) {
      index = buildPageSceneIndex(doc, pageId)
      setBoundedCache(record.pages, pageId, index)
    }
  }
  if (index) {
    const { spatialDoc, byId, bySourceId, strokeBounds } = index
    for (const id of ids) {
      if (!bySourceId.get(id)?.length) throw new Error('请选择当前页面的 1–1000 个可见图层')
    }
    if (target.bounds) return checkedExportRegion(target.bounds)
    const matched = ids.size === 1
      ? bySourceId.get(target.nodeIds[0])!
      : [...ids].flatMap((id) => bySourceId.get(id)!)
    if (matched.length === 1) {
      const viewport = selectionViewport(spatialDoc.nodes[matched[0].id], matched[0], target.boundsMode)
      if (viewport) return viewport
    }
    return unionBounds(
      matched
        .filter((entry) => !entry.ancestors.some((id) => ids.has(repeatSourceId(spatialDoc, id))))
        .map((entry) => entryStrokeExpandedBounds(spatialDoc, entry, strokeBounds, byId)),
    )
  }
  const spatialDoc = kernelSpatialDocument(expandRepeats(doc))
  const allEntries = scene(spatialDoc, pageId)
  const byId = new Map(allEntries.map((entry) => [entry.id, entry]))
  const entries = allEntries.filter((entry) => ids.has(repeatSourceId(spatialDoc, entry.id)))
  if (new Set(entries.map((e) => repeatSourceId(spatialDoc, e.id))).size !== ids.size)
    throw new Error('请选择当前页面的 1–1000 个可见图层')
  if (target.bounds) return checkedExportRegion(target.bounds)
  if (entries.length === 1) {
    const viewport = selectionViewport(spatialDoc.nodes[entries[0].id], entries[0], target.boundsMode)
    if (viewport) return viewport
  }
  return unionBounds(
    entries
      .filter((entry) => !entry.ancestors.some((id) => ids.has(repeatSourceId(spatialDoc, id))))
      .map((entry) => entryStrokeExpandedBounds(spatialDoc, entry, undefined, byId)),
  )
}

export type ExportSceneCache = WeakMap<DesignDocument, Map<string, PageSceneIndex>>

/** Frames retain their authored viewport. Leaf strokes include native expanded
 * endpoints, so thin lines and arrowheads can be exported without cropping them.
 * Selection subtrees are isolated from unselected siblings/ancestor effects. */
export function targetBounds(doc: DesignDocument, pageId: string, target: ExportTarget, sessionScenes?: ExportSceneCache): Bounds {
  return targetBoundsWithCache(visualExportDocument(doc), pageId, target, sessionScenes)
}

/** Use the format-accurate region for both budget checks and rendering. */
export function rasterExportBounds(doc: DesignDocument, pageId: string, target: ExportTarget, format = 'png', sessionScenes?: ExportSceneCache, scale = 1): Bounds {
  doc = visualExportDocument(doc)
  const bounds = targetBoundsWithCache(doc, pageId, target, sessionScenes)
  if (target.kind === 'selection' && target.bounds) return bounds
  if (format === 'svg' || format === 'eps' || format === 'pdf-vector') {
    const { bounds: clipped, clipped: hasClip } = sketchClippedSelectionBounds(doc, pageId, target, bounds)
    return format === 'svg' ? sketchSvgSelectionBounds(doc, target, clipped, hasClip) : clipped
  }
  return sketchScaledRasterBounds(doc, pageId, target, bounds, scale)
}

/** Keep the selection isolated unless the layer preset opts into a page crop. */
export function layerExportTarget(doc: DesignDocument, pageId: string, layer: DesignNode, index: number, figmaMode = false): ExportTarget {
  if (layer.kind === 'slice') {
    const slice = sliceExportTarget(doc, layer.id)
    const options = readLayerExportOptions(doc, layer, index)
    if (figmaSliceIncludesPageBackground(doc, layer, figmaMode) && options.includePageBackground) {
      return { ...slice, includePageBackground: true }
    }
    return slice
  }
  const setting = layer.exportSettings?.[index]
  const baseTarget = setting
    ? layerPresetTarget(doc, layer, setting, figmaMode)
    : { kind: 'selection' as const, nodeIds: [layer.id] }
  if (!setting || !supportsLayerRasterRegion(setting.format)) return baseTarget
  const options = readLayerExportOptions(doc, layer, index)
  if (options.contentsOnly && !options.useAbsoluteBounds) return baseTarget
  const layout = resolveExportLayout(doc, pageId)
  const laidOut = layout.nodes[layer.id]
  const baseSelectionTarget: Extract<ExportTarget, { kind: 'selection' }> =
    baseTarget.kind === 'selection' ? baseTarget : { kind: 'selection', nodeIds: [layer.id] }
  const resolved: Extract<ExportTarget, { kind: 'selection' }> = options.useAbsoluteBounds && laidOut
    ? {
        kind: 'selection',
        nodeIds: [layer.id],
        bounds: pointBounds(boxPoints({ x: 0, y: 0, width: laidOut.width, height: laidOut.height })
          .map(point => apply(worldMatrix(layout, layer.id), point))),
      }
    : baseSelectionTarget
  if (options.contentsOnly) return resolved
  const axes = !options.useAbsoluteBounds ? exportAxes(layout, pageId, resolved) : undefined
  const measuredDoc = axes?.transform ? projectExportAxes(layout, pageId, axes.transform) : layout
  const formatForBounds = figmaMode && setting.format === 'pdf' ? 'pdf-vector' : setting.format
  const bounds = rasterExportBounds(measuredDoc, pageId, resolved, formatForBounds)
  return axes?.transform
    ? { kind: 'slice', bounds, transform: axes.transform }
    : { kind: 'slice', bounds }
}

function targetName(doc: DesignDocument, target: ExportTarget) {
  if (target.kind === 'page') return doc.name
  if (target.kind === 'slice')
    return `${doc.name}-slice-${target.bounds.x}-${target.bounds.y}-${target.bounds.width}x${target.bounds.height}`
  const ids = [...new Set(target.nodeIds)].sort()
  return ids.length === 1
    ? `${doc.name}-${doc.nodes[ids[0]].name || ids[0]}`
    : `${doc.name}-selection`
}
export function svgExportIssues(doc: DesignDocument, pageId: string) {
  return svgIssues(doc,pageId)
}

function isSvgNativeEffect(n: DesignNode, e: DesignNode['effects'][number]): boolean {
  if (n.mask || e.gradientBlur) return false
  return e.kind === 'shadow' || e.kind === 'inner-shadow' || e.kind === 'blur' || e.kind === 'gaussian-blur'
}

function svgIssues(doc:DesignDocument,pageId:string,ramps?:CompatibleRamps,sceneEntries?:readonly SceneEntry[]) {
  const covered = withSketchMaskCoverage(doc)
  const entries = sceneEntries && covered === doc ? sceneEntries : scene(covered, pageId)
  doc = covered
  const issues = new Set<string>()
  const p3=doc.colorManagement?.compositingSpace==='display-p3'
  if (doc.colorManagement && !p3) issues.add('线性光广色域/HDR 合成')
  if (doc.rasterProfile === 'figmaSoftware' && !doc.colorManagement)
    issues.add('软件渲染的精确像素取整')
  let hasFade = false, dependentBlend = false
  for (const { id } of entries) {
    const n = doc.nodes[id]
    if (vectorFadeIssue(n)) issues.add('Sketch Fade')
    if (p3 && !boundedVectorColors(n)) issues.add('线性光广色域/HDR 合成')
    if (hasExtendedSketchPreview(doc,n)) issues.add('扩展 sRGB 预览')
    // CSS Color 4 can preserve a P3 literal, but SVG does not specify an
    // encoded P3 blend space for backdrop-dependent operations.
    if (p3 && (!['normal','pass-through'].includes(n.blend) || unsupportedMaskBlend(doc,n)))
      issues.add('Display P3 混合效果')
    if (n.opacity <= 0 && !n.sketchFade?.enabled) continue
    if (n.sketchFade?.enabled) hasFade = true
    if (unsupportedMaskBlend(doc,n)) dependentBlend = true
    if (n.effects.some((e) => e.visible && !isSvgNativeEffect(n, e))) issues.add('滤镜效果')
    // SVG has no backdrop-additive blend for these kernel-only modes.
    const kernelOnlyBlend = (mode: string | undefined) =>
      mode === 'linear-burn' || mode === 'linear-dodge' || mode === 'plus-darker' || mode === 'plus-lighter'
    if ([n.blend, ...n.fills.filter(p => p.visible).map(p => p.blend),
      ...n.strokes.filter(s => s.visible).map(s => s.paint.blend)]
      .some(kernelOnlyBlend))
      issues.add('线性加深/减淡混合')
    // The filter graph only implements feBlend for inner shadows. A drop
    // shadow blend against the backdrop must rasterize instead of silently
    // exporting as normal.
    if (n.effects.some(e => e.visible && e.kind === 'shadow' && e.blend && e.blend !== 'normal'))
      issues.add('投影混合模式')
    if (n.effects.some(e => e.visible && e.kind !== 'shadow' && kernelOnlyBlend(e.blend)))
      issues.add('线性加深/减淡混合')
    // feComposite="out" retains (1 - alpha) of a translucent source inside the
    // silhouette. The kernel recovers a full geometric outline; SVG cannot.
    if (n.effects.some(e => e.visible && (e.kind === 'shadow' || e.kind === 'inner-shadow') &&
      (e.showShadowBehindNode === false || e.shadowKnockout)) &&
      (n.opacity < 0.999 || n.fills.some(p => p.visible && p.opacity < 0.999)))
      issues.add('半透明阴影挖空')
    const unsupported = (p:Paint, key:string) =>
      p.kind === 'angular' || p.kind === 'diamond' || p.kind === 'mesh' || p.kind === 'pattern' || p.kind === 'shader' ||
      // A tiled image paints as an exact SVG `<pattern>` when both cell
      // periods are authored; a native-size period or an image adjustment
      // has no lossless SVG filter form and still rasterises.
      (p.kind === 'image' && (!svgTileExpressible(p.tile) && !!p.tile && p.tile.mode !== 'none' ||
        (!!p.adjust && !isIdentityImageAdjust(p.adjust)))) ||
      ((p.kind === 'linear' || p.kind === 'radial') && p.colorInterpolation && p.colorInterpolation !== 'rgb' && !ramps?.has(key))
    let fill = 0, stroke = 0
    if (n.fills.some(p => p.visible && unsupported(p, `paint-${id}-${fill++}`)) ||
        n.strokes.some(s => s.visible && s.paint.visible && unsupported(s.paint, `stroke-${id}-${stroke++}`)))
      issues.add('扩展渐变或图片裁切')
    // Sketch Tints are an offscreen material, not a normal fill SVG can paint.
    if ((n.kind === 'group' && n.fills.some(p => p.visible && p.opacity > 0)) ||
        n.fills.some(p => p.id === 'sketch-instance-tint' && p.visible))
      issues.add('Sketch Tint')
    const mask = maskChild(doc, n)
    if (n.blend === 'pass-through' && (n.opacity < 1 || mask && !orderedSketchMask(mask)))
      issues.add('带透明度或蒙版的穿透组')
  }
  if (hasFade && dependentBlend) issues.add('蒙版混合效果')
  return [...issues]
}
/** Explicit visual exchange mode. SVG embeds a tagged PNG when its vector
 * vocabulary cannot express the document's compositing contract. */
export async function exportVisualSvg(doc: DesignDocument, pageId: string, scale = 2) {
  const issues = svgExportIssues(doc, pageId)
  // Projected 3D materials (blends, strokes, extrusions and shared depth) have
  // no lossless SVG vector form. Embed the exact CPU reference instead of
  // letting the strict vector writer silently flatten or reject them.
  const spatialRaster = requiresSpatialRaster(doc, exportSpatialScope(doc, pageId, { kind: 'page' }))
  if (!issues.length && !spatialRaster) return exportImage(doc, pageId, 'svg', 1)
  if (!issues.length) issues.push('投影 3D 材质')
  const asset = await exportImage(
    doc,
    pageId,
    'png',
    scale,
    doc.colorManagement ? { space: doc.colorManagement.documentSpace, toneMap: 'none' } : undefined,
  )
  const dataUrl = bytesToDataUrl(await readBlobBytes(asset.blob), 'image/png')
  const box = exportBounds(doc, pageId)
  const source = xmlSafeText(renderToStaticMarkup(
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={box.width}
      height={box.height}
      viewBox={`0 0 ${box.width} ${box.height}`}
      colorInterpolation="sRGB"
    >
      <title>{xmlSafeText(doc.name)}</title>
      <metadata>{`futureox-desgin: embedded raster for ${issues.join(', ')}`}</metadata>
      <image width={box.width} height={box.height} href={dataUrl} />
    </svg>,
  ))
  return { name: `${doc.name}-visual.svg`, blob: new Blob([source], { type: 'image/svg+xml' }) }
}
function pointAlongConnectorNetwork(n: DesignNode, tRaw: number): { x: number; y: number } {
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0.5))
  const net = n.network
  if (!net || !net.vertices.length || !net.edges.length) {
    return { x: n.width * 0.5, y: n.height * 0.5 }
  }
  const byId = new Map(net.vertices.map(v => [v.id, v]))
  const segments: Array<{ ax: number; ay: number; bx: number; by: number; len: number }> = []
  let total = 0
  for (const edge of net.edges) {
    const a = byId.get(edge.from)
    const b = byId.get(edge.to)
    if (!a || !b) continue
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    segments.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, len })
    total += len
  }
  if (!segments.length || total <= 1e-6) return { x: n.width * 0.5, y: n.height * 0.5 }
  let remaining = total * t
  for (const seg of segments) {
    if (remaining <= seg.len || seg === segments[segments.length - 1]) {
      const f = seg.len > 1e-6 ? Math.max(0, Math.min(1, remaining / seg.len)) : 0.5
      return { x: seg.ax + (seg.bx - seg.ax) * f, y: seg.ay + (seg.by - seg.ay) * f }
    }
    remaining -= seg.len
  }
  return { x: n.width * 0.5, y: n.height * 0.5 }
}

function expandConnectorLabelsForSvg(doc: DesignDocument): DesignDocument {
  const connectors = Object.values(doc.nodes).filter(n => {
    if (!n.connector) return false
    const trimmed = (n.text || '').trim()
    return trimmed.length > 0 && trimmed !== '双击编辑文字'
  })
  if (!connectors.length) return doc
  const nodes: Record<string, DesignNode> = { ...doc.nodes }
  for (const source of connectors) {
    const conn = source.connector!
    const bgId = `connector-label-svg:${source.id}:bg`
    const textId = `connector-label-svg:${source.id}:text`
    if (nodes[bgId] || nodes[textId]) continue
    const world = worldMatrix(doc, source.id)
    const det = world[0] * world[3] - world[1] * world[2]
    let flipX = 1
    let flipY = 1
    if (det < -1e-9) {
      const xNeg = world[0] < -1e-9 || (Math.abs(world[0]) <= 1e-9 && world[1] < 0)
      const yNeg = world[3] < -1e-9 || (Math.abs(world[3]) <= 1e-9 && world[2] < 0)
      if (xNeg && !yNeg) flipX = -1
      else if (yNeg && !xNeg) flipY = -1
      else flipX = -1
    }
    const anchor = pointAlongConnectorNetwork(source, conn.labelPosition ?? 0.5)
    const fontSize = Number.isFinite(source.fontSize) && source.fontSize >= 6 && source.fontSize <= 256 ? source.fontSize : 14
    const lines = source.text.split('\n')
    const maxChars = Math.max(1, ...lines.map(l => [...l].length))
    let textW = Math.ceil(Math.max(12, maxChars * fontSize * 0.62))
    let textH = Math.ceil(Math.max(fontSize * 1.2, lines.length * fontSize * 1.35))
    try {
      const probe = createDesignNode('text', 0, 0, Math.max(200, textW * 2), Math.max(40, textH * 2))
      probe.text = source.text
      probe.fontSize = fontSize
      probe.textStyle = { ...defaultTextStyle(), align: 'center', verticalAlign: 'center', wrap: false }
      const layout = kernelTextLayout(probe)
      if (layout && Number.isFinite(layout.width) && layout.width > 0 && Number.isFinite(layout.height) && layout.height > 0) {
        textW = Math.ceil(Math.max(12, layout.width))
        textH = Math.ceil(Math.max(fontSize * 1.2, layout.height))
      }
    } catch { /* fallback estimate */ }
    const pillW = textW + 16
    const pillH = textH + 8
    const showBg = conn.labelBackground ?? true
    const extraChildren: string[] = []
    if (showBg) {
      const bg = createDesignNode('rectangle', 0, 0, pillW, pillH)
      bg.id = bgId
      bg.name = `${source.name} label background`
      bg.transform = [flipX, 0, 0, flipY, anchor.x - flipX * pillW * 0.5, anchor.y - flipY * pillH * 0.5]
      bg.radii = [6, 6, 6, 6]
      bg.fills = [createPaint('#ffffff')]
      const borderColor = source.strokes.find(s => s.visible && s.paint.kind === 'solid' && s.paint.color)?.paint.color || '#d4d4d4'
      const border = createStroke(borderColor, 1)
      border.paint.opacity = 0.45
      bg.strokes = [border]
      nodes[bgId] = bg
      extraChildren.push(bgId)
    }
    const textNode = createDesignNode('text', 0, 0, textW, textH)
    textNode.id = textId
    textNode.name = `${source.name} label`
    textNode.transform = [flipX, 0, 0, flipY, anchor.x - flipX * textW * 0.5, anchor.y - flipY * textH * 0.5]
    textNode.text = source.text
    textNode.fontSize = fontSize
    textNode.textStyle = { ...defaultTextStyle(), align: 'center', verticalAlign: 'center', wrap: false }
    textNode.fills = [createPaint('#1e1e1e')]
    textNode.strokes = []
    nodes[textId] = textNode
    extraChildren.push(textId)
    const expandedSource: DesignNode = { ...source, children: [...source.children, ...extraChildren] }
    delete expandedSource.connector
    nodes[source.id] = expandedSource
  }
  return { ...doc, nodes }
}

function svgSourceFromAuthored(
  authoredInput: DesignDocument,
  pageId: string,
  target: ExportTarget = { kind: 'page' },
  scale = 1,
  precision?: number,
  textMode: 'outlines' | 'editable' = 'outlines',
  fontMode: 'references' | 'embed' = 'references',
  fontEmbeddingAllowed = false,
  fontByteLimit = 4 * 1024 * 1024,
  embeddedFonts?: DesignDocument['fonts'],
  sessionScenes?: WeakMap<DesignDocument, Map<string, PageSceneIndex>>,
  allowCompatibleRamps = false,
  includeIds = false,
  simplifyStroke = true,
) {
  const authored = materializeRasterReferences(authoredInput)
  if (fontMode === 'embed' && (textMode !== 'editable' || !fontEmbeddingAllowed)) throw new Error('Explicit editable font redistribution permission is required')
  if (targetRequiresSpatialRaster(authored, exportSpatialScope(authored, pageId, target)))
    throw new Error('3D 混色、挤出和投影描边请用 PNG 或保留视觉效果的 SVG 导出')
  // Slices always keep their explicit viewport in a Sketch SVG.
  const trim = target.kind === 'selection' && (
    target.trimTransparentPixels === true || (target.nodeIds.length === 1 &&
      !!authored.nodes[target.nodeIds[0]] && sketchTrimsExport(authored, authored.nodes[target.nodeIds[0]])))
  let doc: DesignDocument
  ;({ doc, target } = repeatExport(kernelSpatialDocument(authored), target))
  doc = expandConnectorLabelsForSvg(doc)
  const axes = exportAxes(doc, pageId, target)
  if (axes?.transform) doc = projectExportAxes(doc, pageId, axes.transform)
  let b = targetBoundsWithCache(doc, pageId, target, sessionScenes)
  if (target.kind === 'slice') {
    const groupNodeId = target.exportGroupContentsOnly && target.groupNodeId ? target.groupNodeId : undefined
    doc = sliceVectorSnapshot(doc, pageId, target.bounds, hasRepeats(authored), groupNodeId, target.includedLayerIds)
  }
  const clip = sketchSiblingClip(doc, target)
  if (clip === 'complex') throw new Error('SVG 暂不能保留此图层的 Sketch 蒙版，请导出 PNG')
  if (!Number.isFinite(scale) || scale < 0.001 || scale > 128) throw new Error('导出倍率必须在 0.001–128 之间')
  if (target.kind === 'selection') {
    const docBeforeIsolation = doc
    const selected = new Set(target.nodeIds)
    const clipAncestors = shouldClipSketchAncestors(doc, target)
    let hasClipAncestors = false
    let rootIds: string[]
    if (clipAncestors) {
      const clipped = sketchClippedSelectionBounds(doc, pageId, target, b)
      if (clipped.clipped) {
        b = clipped.bounds
        hasClipAncestors = true
      }
      const isolated = isolateSelectionWithAncestorClips(doc, pageId, selected)
      doc = isolated.doc
      rootIds = isolated.rootIds
      if (isolated.hasClipShells) hasClipAncestors = true
    } else {
      const roots = scene(doc, pageId).filter((entry) => selected.has(entry.id) && !entry.ancestors.some((id) => selected.has(id)))
      const page = doc.pages.find((page) => page.id === pageId)
      if (!page) throw new Error('页面不存在')
      // Render the resolved subtree without reapplying inherited opacity, clips or
      // instance overrides. Native selection PNG export uses this same isolation.
      doc = { ...doc, pages: [{ ...page, children: roots.map((entry) => entry.id) }], nodes: { ...doc.nodes } }
      for (const entry of roots) doc.nodes[entry.id] = { ...doc.nodes[entry.id], transform: [...entry.matrix] }
      rootIds = roots.map((entry) => entry.id)
    }
    // Subsequent spatial/path queries re-admit this as a complete document.
    // Prune unselected siblings and their dependencies, as for vector PDF.
    closeVectorExportSnapshot(doc, hasRepeats(authored), pageId)
    if (trim) {
      // The native vector viewport is expressed at logical 1x even when
      // the retained export preset uses 2x, a fixed width or a fixed height.
      b = paintBounds(doc, pageId, 0, true)
      scale = 1
    }
    if (clip) {
      b = clippedSiblingBounds(b, clip)
      scale = 1
    }
    // An omitted frame fill still contributes to Sketch's SVG viewport.
    for (const id of rootIds) {
      const n = doc.nodes[id]
      if (n.kind === 'frame' && (target.transparentBackground || !isSketchFrameFillIncludedInExport(doc, n)))
        doc.nodes[id] = { ...n, fills: [] }
    }
    if (!trim && !clip && !target.bounds && target.boundsMode !== 'layer-box' && target.nodeIds.length === 1) {
      const content = unfilledSectionContentBounds(doc, pageId, target.nodeIds[0])
      if (content) b = content
    }
    if (!trim && !clip) {
      b = sketchSvgSelectionBounds(docBeforeIsolation, target, b, hasClipAncestors)
    }
  } else if (target.kind === 'slice') {
    if (target.exportGroupContentsOnly && target.groupNodeId) {
      const groupEntry = scene(doc, pageId).find(entry => entry.id === target.groupNodeId)
      const page = doc.pages.find(p => p.id === pageId)
      if (page) {
        doc = {
          ...doc,
          pages: [{ ...page, children: groupEntry ? [groupEntry.id] : [] }],
          nodes: { ...doc.nodes },
        }
        if (groupEntry) doc.nodes[groupEntry.id] = { ...doc.nodes[groupEntry.id], transform: [...groupEntry.matrix] }
        closeVectorExportSnapshot(doc, hasRepeats(authored), pageId)
      }
    }
    if (!target.transparentBackground) {
      const pageBackground = target.includePageBackground
        ? doc.pages.find(p => p.id === pageId)?.background
        : undefined
      const backdropColor = target.backgroundColor
        ?? (pageBackground && pageBackgroundAlpha(pageBackground) > 0 ? pageBackground : undefined)
      if (backdropColor) {
        doc = withExportBackdrop(doc, pageId, b, backdropColor).doc
      }
    }
  }
  if (target.kind === 'page' && target.transparentBackground) {
    doc = withTransparentSelectedFrames(doc, pageFrameIds(doc, pageId))
  }
  // Honor Sketch "Include fill in export = false" across page and slice SVG
  // exports too, matching the Rust PNG export path.
  if (target.kind !== 'selection') {
    let omitChanged = false
    const nextNodes = { ...doc.nodes }
    // Descendant frames are visible content of the exported frame.
    for (const id of pageFrameIds(doc, pageId)) {
      const node = nextNodes[id]
      if (node.fills.length && !isSketchFrameFillIncludedInExport(doc, node)) {
        nextNodes[id] = { ...node, fills: [] }
        omitChanged = true
      }
    }
    if (omitChanged) doc = { ...doc, nodes: nextNodes }
  }
  const entries = scene(doc, pageId)
  if (entries.some((entry) => doc.nodes[entry.id].effects.some((e) => e.visible && ['motion-blur', 'zoom-blur'].includes(e.kind)))) throw new Error('运动模糊或缩放模糊需要保留视觉效果的 SVG 或位图导出')
  if (entries.some((entry) => doc.nodes[entry.id].effects.some((e) => e.visible && e.colorControls?.space === 'display-p3'))) throw new Error('Display-P3 编码域颜色调整需要保留视觉效果的 SVG 或位图导出')
  const localOrigin = target.kind === 'selection' || target.kind === 'slice' || trim || !!clip
  const translateOrigin = trim || !!clip || target.kind === 'slice' || target.kind === 'selection' && (b.x !== 0 || b.y !== 0)
  const dimension = (value: number) => target.kind === 'selection' ? Number(value.toPrecision(10)) : value
  const ramps=allowCompatibleRamps ? compatibleRamps(doc,doc.pages.find(page=>page.id===pageId)!.children) : undefined
  const issues=svgIssues(doc,pageId,ramps,entries)
  if (ramps && issues.length)throw new Error(`SVG 暂不能保留${issues.join('、')}`)
  // Kernel-only effects must fail closed before the renderer throws from deep
  // inside an SVG filter primitive or silently drops the blend.
  const blocking = issues.find(issue => issue === '线性加深/减淡混合' || issue === '投影混合模式')
  if (blocking) throw new Error(`SVG 暂不能保留${blocking}，请导出 PNG`)
  const svgTitle =
    target.kind === 'selection' && target.nodeIds.length === 1
      ? (authored.nodes[target.nodeIds[0]]?.name?.trim() || doc.name)
      : doc.name
  let source = xmlSafeText(renderToStaticMarkup(
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={dimension(b.width * scale)}
      height={dimension(b.height * scale)}
      viewBox={`${localOrigin ? 0 : b.x} ${localOrigin ? 0 : b.y} ${dimension(b.width)} ${dimension(b.height)}`}
      colorInterpolation="sRGB"
    >
      <title>{xmlSafeText(svgTitle)}</title>
      {ramps && <desc>Perceptual gradients use an sRGB vector approximation. The stop interpolation error is bounded by 0.5/255 per RGB component before rendering.</desc>}
      {fontMode === 'embed' && <defs>{svgEmbeddedFonts(embeddedFonts ?? doc.fonts, new Set(entries.filter((e) => doc.nodes[e.id].kind === 'text').flatMap((e) => ['default', doc.nodes[e.id].textStyle?.fontId || 'default', ...(doc.nodes[e.id].textStyle?.fallbacks || []), ...(doc.nodes[e.id].textRuns || []).map((r) => r.fontId || doc.nodes[e.id].textStyle?.fontId || 'default')])), fontByteLimit).map((font) => <style key={font.id} data-svg-font="1" data-font-id={font.id} data-font-family={font.family}>{font.css}</style>)}</defs>}
      {target.kind === 'slice' && <defs><clipPath id="futureox-slice-clip"><rect width={dimension(b.width)} height={dimension(b.height)} /></clipPath></defs>}
      {(() => {
        const transparentPageBackground = target.transparentBackground === true || !pageShowsBackgroundInExports(doc, pageId)
        const content = translateOrigin
          ? <g transform={`translate(${-b.x} ${-b.y})`}><Scene doc={doc} pageId={pageId} exporting textMode={textMode} simplifyStroke={simplifyStroke} exportViewport={b} svgRamps={ramps} transparentPageBackground={transparentPageBackground} markExportLayers={includeIds}/></g>
          : <Scene doc={doc} pageId={pageId} exporting textMode={textMode} simplifyStroke={simplifyStroke} exportViewport={b} svgRamps={ramps} transparentPageBackground={transparentPageBackground} markExportLayers={includeIds}/>
        return target.kind === 'slice' ? <g clipPath="url(#futureox-slice-clip)">{content}</g> : content
      })()}
    </svg>,
  ))
  if (includeIds) {
    const rootNodeId = target.kind === 'selection' && target.nodeIds.length === 1 ? target.nodeIds[0] : undefined
    source = applySvgLayerIds(source, id => doc.nodes[id]?.name, rootNodeId)
  }
  return { source: roundSvgCoordinates(source, precision), box: b, issues }
}

/** Opt-in, static vector approximation. Keep strict SVG and visual raster
 * exports on their original paths. No projection edits the input document. */
export function compatibleSketchSvg(doc:DesignDocument,pageId:string,target:ExportTarget,scale=1,compression:'none'|'gzip'='none',includeIds=false):ExportImageAsset {
  const authored=resolveExportLayout(doc,pageId)
  const {source}=svgSourceFromAuthored(authored,pageId,target,scale,undefined,'outlines','references',
    false,0,undefined,undefined,true,includeIds)
  return {name:svgExportFileName(targetName(authored,target)),blob:new Blob([new Uint8Array(svgFileBytes(source,compression))],{type:'image/svg+xml'})}
}

export function svgSource(
  doc: DesignDocument,
  pageId: string,
  target: ExportTarget = { kind: 'page' },
  scale = 1,
  precision?: number,
  textMode: 'outlines' | 'editable' = 'outlines',
  fontMode: 'references' | 'embed' = 'references',
  fontEmbeddingAllowed = false,
  fontByteLimit = 4 * 1024 * 1024,
  embeddedFonts?: DesignDocument['fonts'],
  includeIds = false,
  simplifyStroke = true,
) {
  if (fontMode === 'embed' && (textMode !== 'editable' || !fontEmbeddingAllowed)) throw new Error('Explicit editable font redistribution permission is required')
  const authored = resolveExportLayout(doc, pageId)
  return svgSourceFromAuthored(
    authored,
    pageId,
    target,
    scale,
    precision,
    textMode,
    fontMode,
    fontEmbeddingAllowed,
    fontByteLimit,
    embeddedFonts,
    undefined,
    false,
    includeIds,
    simplifyStroke,
  )
}

export type RasterExportAsset = {
  name: string
  blob: Blob
  backend: 'cpu'
  width: number
  height: number
  scale: number
}
type RasterExportFormat = 'png' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'tiff' | 'heic' | 'clipboard-png'

export type VectorPdfExportAsset = {
  name: string
  blob: Blob
  width: number
  height: number
  scale: number
  vector: true
  fallback?: boolean
}

export type ExportImageAsset = {
  name: string
  blob: Blob
  backend?: 'cpu'
  width?: number
  height?: number
  scale?: number
  vector?: boolean
  fallback?: boolean
}

export type FigmaPngTarget = 'browser' | 'mcp'
export type LayerExportRunOptions = {
  jpegQuality?: number
  svgIncludeId?: boolean
  svgOutlineText?: boolean
  svgSimplifyStroke?: boolean
  svgCompression?: 'none' | 'gzip'
  /** Raster fallback resolution for vector PDF; bounded to the UI presets. */
  pdfRasterScale?: number
}

export const MAX_RASTER_BATCH_PIXELS = resourceLimits().maxRasterBatchPixels

export type ExportSession = {
  exportImage: (
    pageId: string,
    format: 'svg' | 'eps' | 'png' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic',
    scale?: number,
    colorOutput?: import('./color').ColorOutput,
    target?: ExportTarget,
    qualityOrRunOptions?: number | LayerExportRunOptions,
    pngDepth?: 8 | 16,
  ) => Promise<ExportImageAsset>
  exportPdfVector: (
    pageId: string,
    target?: ExportTarget,
    colorOutput?: import('./color').ColorOutput,
    scale?: number,
    rasterFallbackScale?: number,
  ) => Promise<VectorPdfExportAsset>
  exportRasterBatch: (
    pageId: string,
    scales: number[],
    target?: ExportTarget,
    colorOutput?: import('./color').ColorOutput,
    format?: RasterExportFormat,
    pageRegion?: Bounds,
    figmaTarget?: FigmaPngTarget,
    pngDepth?: 8 | 16,
    quality?: number,
  ) => Promise<RasterExportAsset[]>
  dispose: () => void
}

let cachedAvifEncodeSupport: boolean | null = null

/** Probe whether the current runtime can natively encode `image/avif`. */
export function supportsAvifEncode(): boolean {
  if (cachedAvifEncodeSupport !== null) return cachedAvifEncodeSupport
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    cachedAvifEncodeSupport = false
    return false
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    cachedAvifEncodeSupport = canvas.toDataURL('image/avif').startsWith('data:image/avif')
  } catch {
    cachedAvifEncodeSupport = false
  }
  return cachedAvifEncodeSupport
}

/** Fail-closed AVIF encoder built on top of the exact CPU PNG reference bytes.
 * Never silently substitutes PNG bytes when the host lacks native AVIF encoding. */
export async function encodePngBytesToAvifBlob(pngBytes: Uint8Array): Promise<Blob> {
  if (detectPngColorSpaceTag(pngBytes) === 'display-p3') throw new Error(AVIF_P3_UNSUPPORTED)
  if (typeof createImageBitmap !== 'function') {
    throw new Error('当前运行环境不支持 AVIF 编码，请导出 PNG 或 WebP')
  }
  const pngBlob = new Blob([ownedUint8Array(pngBytes)], { type: 'image/png' })
  const bitmap = await createImageBitmap(pngBlob)
  try {
    let encoded: Blob | null = null
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('当前运行环境不支持 AVIF 编码，请导出 PNG 或 WebP')
      ctx.drawImage(bitmap, 0, 0)
      encoded = await canvas.convertToBlob({ type: 'image/avif', quality: 0.9 })
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('当前运行环境不支持 AVIF 编码，请导出 PNG 或 WebP')
      ctx.drawImage(bitmap, 0, 0)
      encoded = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/avif', 0.9))
    }
    if (!encoded || encoded.type !== 'image/avif' || encoded.size === 0) {
      throw new Error('当前运行环境不支持 AVIF 编码，请导出 PNG 或 WebP')
    }
    return encoded
  } finally {
    bitmap.close?.()
  }
}

function targetCacheKey(pageId: string, target: ExportTarget): string {
  const transparent = target.transparentBackground ? ':transparent=1' : ''
  if (target.kind === 'page') return `page:${pageId}:${target.padding ?? 40}${transparent}${target.includePageBackground ? ':bg=1' : ''}`
  if (target.kind === 'slice') {
    const b = target.bounds
    const t = target.transform ? target.transform.join(',') : ''
    const pbg = target.includePageBackground && !target.transparentBackground ? ':pbg=1' : ''
    const g = target.exportGroupContentsOnly && target.groupNodeId ? `:grp=${target.groupNodeId}` : ''
    const inc = target.includedLayerIds !== undefined ? `:inc=${target.includedLayerIds.join(',')}` : ''
    const bg = target.backgroundColor ? `:bg=${target.backgroundColor}` : ''
    return `slice:${pageId}:${b.x},${b.y},${b.width},${b.height}:${t}${pbg}${g}${inc}${bg}${transparent}`
  }
  const region = target.bounds ? `:${target.bounds.x},${target.bounds.y},${target.bounds.width},${target.bounds.height}` : ''
  const axesMode = target.localAxes ? ':axes=1' : ''
  const clipAnc = target.clipAncestors !== undefined ? `:clip=${target.clipAncestors ? 1 : 0}` : ''
  return `sel:${pageId}:${target.boundsMode ?? ''}:${target.nodeIds.join('\0')}${region}${axesMode}${clipAnc}${transparent}`
}

/** Shared export session for multi-task batches (such as All Assets).
 * Caches page-scoped layout while a target page is hot, lazily allocates a single
 * `KernelClient` only if raster rendering is needed, reuses the worker's resident
 * `load_document` snapshot across presets/layers, and deterministically disposes
 * the worker on abort or exit. */
export function createExportSession(inputDoc: DesignDocument, signal?: AbortSignal): ExportSession {
  let disposed = false
  const prepared = new Map<string, { source: DesignDocument; authored: DesignDocument; repeatedVisual: boolean }>()
  let kernel: KernelClient | undefined
  const materialCache = new Map<string, ReturnType<typeof kernelSpatialRasterDocument>>()
  let materialSource: DesignDocument | undefined
  const axisProjections = new WeakMap<DesignDocument, Map<string, DesignDocument>>()
  const sessionScenes = new WeakMap<DesignDocument, Map<string, PageSceneIndex>>()
  const rasterTargetCache = new Map<
    string,
    {
      pageId: string
      exportDoc: DesignDocument
      renderInput: DesignDocument
      resolvedTarget: ExportTarget
      sliceNodeIds: string[] | undefined
      materialView: ReturnType<typeof kernelSpatialRasterDocument> | undefined
      spatialProfile: 'figma' | undefined
      rawBounds: Bounds
      explicitSelectionBounds: boolean
    }
  >()

  const dispose = () => {
    if (disposed) return
    disposed = true
    signal?.removeEventListener('abort', dispose)
    kernel?.dispose()
    kernel = undefined
    materialSource = undefined
    materialCache.clear()
    rasterTargetCache.clear()
    prepared.clear()
  }
  signal?.addEventListener('abort', dispose, { once: true })

  const assertActive = () => {
    if (disposed || signal?.aborted) throw new Error('已取消导出')
  }

  const ensurePrepared = async (pageId?: string) => {
    assertActive()
    const key = pageId ?? ''
    const cached = getBoundedCache(prepared, key)
    if (cached) return cached
    await ensureKernelLayoutEngine()
    assertActive()
    const source = unwrapExportSource(inputDoc)
    const authored = resolveExportLayout(source, pageId)
    const next = { source, authored, repeatedVisual: hasRepeats(source) }
    setBoundedCache(prepared, key, next)
    return next
  }

  const ensureKernel = () => {
    assertActive()
    if (!kernel) kernel = new KernelClient({ cpuOnly: true })
    return kernel
  }

  const cachedProjectAxes = (baseDoc: DesignDocument, pageId: string, transform?: Matrix): DesignDocument => {
    if (!transform) return baseDoc
    const key = `${pageId}:${transform.join(',')}`
    let byKey = axisProjections.get(baseDoc)
    if (!byKey) {
      byKey = new Map()
      axisProjections.set(baseDoc, byKey)
    }
    let projected = getBoundedCache(byKey, key)
    if (!projected) {
      projected = projectExportAxes(baseDoc, pageId, transform)
      setBoundedCache(byKey, key, projected)
    }
    return projected
  }

  const runRasterBatch: ExportSession['exportRasterBatch'] = async (
    pageId,
    scales,
    target = { kind: 'page' },
    colorOutput,
    format = 'png',
    pageRegion,
    figmaTarget,
    pngDepth,
    quality,
  ) => {
    if (format !== 'png' && format !== 'avif' && colorOutput && colorOutput.space !== 'srgb' && colorOutput.space !== 'display-p3')
      throw new Error('JPEG、WebP、TIFF、HEIC 与 PDF 只标记 sRGB 或 Display P3；其他色彩空间请导出 PNG')
    if (format === 'avif' && colorOutput?.space === 'display-p3') throw new Error(AVIF_P3_UNSUPPORTED)
    assertActive()
    if (!scales.length || scales.length > 16 || new Set(scales).size !== scales.length)
      throw new Error('请选择 1–16 个不重复的导出倍率')
    if (pageRegion && target.kind !== 'page') throw new Error('页面区域必须从完整页面内容导出')
    const pagePng = format === 'png' && target.kind === 'page'
    if (pagePng && !pageRegion) {
      // Drop the previous page before solving the next one. Both maps can
      // retain whole derived documents even when the worker is reused.
      for (const key of prepared.keys()) if (key !== pageId) prepared.delete(key)
      for (const [key, plan] of rasterTargetCache) {
        if (plan.resolvedTarget.kind === 'page' && plan.pageId !== pageId) rasterTargetCache.delete(key)
      }
    }
    const { authored: preparedAuthored } = await ensurePrepared(pageId)
    const authored = target.transparentBackground
      ? target.kind === 'selection'
        ? withTransparentSelectedFrames(preparedAuthored, target.nodeIds)
        : target.kind === 'page'
          ? withTransparentSelectedFrames(preparedAuthored, pageFrameIds(preparedAuthored, pageId))
          : preparedAuthored
      : preparedAuthored
    const clipboardPng = format === 'clipboard-png'
    if (clipboardPng && (colorOutput?.space !== 'srgb' || colorOutput.toneMap !== 'clip'))
      throw new Error('Clipboard PNG requires explicit sRGB encoding')
    const isPng = format === 'png' || clipboardPng
    if (figmaTarget && (!isPng || authored.colorManagement))
      throw new Error('Figma reference targets require an unmanaged PNG export')
    const targetProfile = figmaTarget === 'browser' ? 'figmaBrowser' : figmaTarget === 'mcp' ? 'figmaMcp' : undefined
    const cacheKey = pageRegion ? undefined : `${isPng ? 1 : 0}:${targetCacheKey(pageId, target)}`
    let resolved = cacheKey ? getBoundedCache(rasterTargetCache, cacheKey) : undefined
    if (!resolved) {
      const selection = target.kind === 'selection' ? target.nodeIds : []
      const refineInsetStroke = isPng && target.kind === 'selection'
      let materialView: ReturnType<typeof kernelSpatialRasterDocument> | undefined
      // The same selection can belong to another page layout or a different
      // frame-fill projection. A material view embeds that entire snapshot.
      if (materialSource !== authored) {
        materialCache.clear()
        materialSource = undefined
      }
      if (requiresSpatialRaster(authored, selection)) {
        materialSource = authored
        const materialKey = `${refineInsetStroke ? 1 : 0}:${selection.join('\0')}`
        materialView = getBoundedCache(materialCache, materialKey)
        if (!materialView) {
          materialView = kernelSpatialRasterDocument(authored, selection, refineInsetStroke)
          setBoundedCache(materialCache, materialKey, materialView)
        }
      }
      const projected = materialView?.geometry ?? kernelSpatialDocument(authored)
      const spatialProfile = isPng ? spatialPngProfile(authored, projected, pageId, target) : undefined
      let { doc: exportDoc, target: resolvedTarget } = repeatExport(projected, target)
      const axes = exportAxes(exportDoc, pageId, resolvedTarget)
      exportDoc = cachedProjectAxes(exportDoc, pageId, axes?.transform)
      const renderInput = materialView
        ? cachedProjectAxes(materialView.document, pageId, axes?.transform)
        : exportDoc
      const explicitSelectionBounds = resolvedTarget.kind === 'selection' && !!resolvedTarget.bounds
      const rawBounds = pageRegion ?? targetBoundsWithCache(exportDoc, pageId, resolvedTarget, sessionScenes)
      const sliceBackdrop = resolvedTarget.kind === 'slice' && resolvedTarget.backgroundColor && !resolvedTarget.transparentBackground
        ? withExportBackdrop(renderInput, pageId, rawBounds, resolvedTarget.backgroundColor)
        : undefined
      let finalRenderInput = sliceBackdrop ? sliceBackdrop.doc : renderInput
      let finalResolvedTarget = resolvedTarget
      let resolvedSliceNodeIds: string[] | undefined
      if (resolvedTarget.kind === 'slice' && resolvedTarget.exportGroupContentsOnly && resolvedTarget.groupNodeId) {
        resolvedSliceNodeIds = sliceBackdrop
          ? [sliceBackdrop.backdropId, resolvedTarget.groupNodeId]
          : [resolvedTarget.groupNodeId]
        finalResolvedTarget = sliceBackdrop
          ? { ...resolvedTarget, groupNodeId: `${sliceBackdrop.backdropId}\0${resolvedTarget.groupNodeId}` }
          : resolvedTarget
      } else if (resolvedTarget.kind === 'slice' && resolvedTarget.includedLayerIds !== undefined) {
        const includedSet = new Set(resolvedTarget.includedLayerIds)
        const visibleRoots = includedSet.size > 0
          ? scene(finalRenderInput, pageId)
              .filter(entry => includedSet.has(entry.id) && !entry.ancestors.some(id => includedSet.has(id)))
              .map(entry => entry.id)
          : []
        if (visibleRoots.length > 0) {
          resolvedSliceNodeIds = sliceBackdrop ? [sliceBackdrop.backdropId, ...visibleRoots] : visibleRoots
        } else if (sliceBackdrop) {
          resolvedSliceNodeIds = [sliceBackdrop.backdropId]
        } else {
          const targetPage = finalRenderInput.pages.find(p => p.id === pageId)
          if (targetPage) {
            const emptySliceDoc: DesignDocument = {
              ...finalRenderInput,
              pages: [{ ...targetPage, children: [] }],
              nodes: { ...finalRenderInput.nodes },
            }
            closeVectorExportSnapshot(emptySliceDoc, hasRepeats(authored), pageId)
            finalRenderInput = emptySliceDoc
          }
          resolvedSliceNodeIds = undefined
        }
      }
      resolved = {
        pageId,
        exportDoc,
        renderInput: finalRenderInput,
        resolvedTarget: finalResolvedTarget,
        sliceNodeIds: resolvedSliceNodeIds,
        materialView,
        spatialProfile,
        rawBounds,
        explicitSelectionBounds,
      }
      if (cacheKey) setBoundedCache(rasterTargetCache, cacheKey, resolved)
    }
    const { exportDoc, renderInput, resolvedTarget, sliceNodeIds, materialView, spatialProfile, rawBounds, explicitSelectionBounds } = resolved
    const scaleBoxes = scales.map((scale) => {
      if (!Number.isFinite(scale) || scale < 0.001 || scale > 128)
        throw new Error('导出倍率必须在 0.001–128 之间')
      const scaleBox = pageRegion || explicitSelectionBounds
        ? rawBounds
        : sketchScaledRasterBounds(exportDoc, pageId, resolvedTarget, rawBounds, scale)
      return { box: scaleBox, plan: kernelExportPlan(scaleBox, scale) }
    })
    if (scaleBoxes.reduce((pixels, entry) => pixels + entry.plan.width * entry.plan.height, 0) > MAX_RASTER_BATCH_PIXELS)
      throw new Error(`批量导出总尺寸超过 ${MAX_RASTER_BATCH_PIXELS} 像素，请拆分批次`)
    // Read the authored policy before repeat or material projection can
    // remove the selected ID. Composite selections keep their full bounds.
    const layer = target.kind === 'selection' && target.nodeIds.length === 1 ? authored.nodes[target.nodeIds[0]] : undefined
    const trim = target.kind === 'slice' ? target.trimTransparentPixels
      : target.kind === 'selection' ? target.trimTransparentPixels === true || !!(layer && sketchTrimsExport(authored, layer))
        : false
    // Sketch calculates absolute size from the full frame when its visible
    // background is explicitly omitted. Trim that raster after scaling.
    const omittedFrameFill = layer?.kind === 'frame' && !isSketchFrameFillIncludedInExport(authored, layer)
      && layer.fills.some(paint => paint.visible)
    // A bitmap PDF derives its MediaBox from the retained pixel size and the
    // requested scale. Refitting a trimmed raster to a fixed-width preset
    // would keep the old scale and double the physical page, so the PDF path
    // keeps the authored scale and trims the raster without refitting.
    const fitTrimmed = omittedFrameFill || format === 'pdf' ? undefined : target.fitTrimmed
    const includePageBackground = pageShowsBackgroundInExports(authored, pageId) && !resolvedTarget.transparentBackground && (
      resolvedTarget.kind === 'slice'
        ? !!resolvedTarget.includePageBackground
        : resolvedTarget.kind === 'page' && !!resolvedTarget.includePageBackground
    )
    const requestedDepth = pngDepth ?? colorOutput?.bitDepth ?? (clipboardPng ? 8 : undefined)
    const wireColorOutput = colorOutput ? { space: colorOutput.space, toneMap: colorOutput.toneMap } : undefined
    const client = ensureKernel()
    const assets: RasterExportAsset[] = []
    for (const [index, scale] of scales.entries()) {
      assertActive()
      const { box: scaleBox, plan } = scaleBoxes[index]
      const isAvif = format === 'avif'
      const result = await client.render(
        renderInput,
        {
          pageId,
          ...plan,
          exportRegion: {
            bounds: scaleBox,
            scale,
            ...(trim ? { trimTransparentPixels: true, fitTrimmed } : {}),
            ...(includePageBackground ? { includePageBackground: true } : {}),
            ...(resolvedTarget.kind === 'selection' && resolvedTarget.clipAncestors !== undefined
              ? { clipAncestors: resolvedTarget.clipAncestors }
              : {}),
            nodeIds: !materialView && resolvedTarget.kind === 'selection' ? resolvedTarget.nodeIds : sliceNodeIds,
            ...(isPng && requestedDepth ? { bitDepth: requestedDepth } : {}),
          },
          transparent: !includePageBackground,
          grid: false,
          rasterProfile: targetProfile ?? spatialProfile,
          colorOutput: wireColorOutput,
          ...(pagePng ? { exportPngBlob: true as const } : {}),
          ...(isPng || isAvif ? {} : { exportFormat: format }),
          ...(format === 'jpeg' && typeof quality === 'number' && quality < 100
            ? { exportQuality: Math.max(1, Math.min(100, Math.round(quality))) }
            : {}),
        },
        true,
        'cpu',
      )
      assertActive()
      if (result.backend !== 'cpu') throw new Error('PNG 导出必须使用 CPU 内核')
      const extension = format === 'jpeg' ? 'jpg' : clipboardPng ? 'png' : format
      const blob = pagePng && result.pngBlob
        ? result.pngBlob
        : isAvif
          ? await encodePngBytesToAvifBlob(ownedUint8Array(result.bytes))
          : new Blob([ownedUint8Array(result.bytes)], { type: format === 'pdf' ? 'application/pdf' : `image/${clipboardPng ? 'png' : format}` })
      assets.push({
        name: exportFileName(targetName(exportDoc, resolvedTarget), extension, `${colorOutput ? `-${colorOutput.space}` : ''}@${scale}x`),
        blob,
        backend: 'cpu',
        width: result.exportSize?.width ?? plan.width,
        height: result.exportSize?.height ?? plan.height,
        scale,
      })
    }
    return assets
  }

  const runPdfVector = async (
    pageId: string,
    target: ExportTarget = { kind: 'page' },
    colorOutput?: ColorOutput,
    scale = 1,
    rasterFallbackScale?: number,
  ) => {
    if (!Number.isFinite(scale) || scale < 0.001 || scale > 128) throw new Error('导出倍率必须在 0.001–128 之间')
    const fallbackScale = scale * (rasterFallbackScale === 2 || rasterFallbackScale === 1.5 ? rasterFallbackScale : 1)
    if ((inputDoc.colorManagement?.documentSpace === 'display-p3' ||
        inputDoc.colorManagement?.compositingSpace === 'display-p3') &&
        colorOutput && colorOutput.space !== 'display-p3')
      throw new Error('矢量 PDF 保留文档的 Display P3 配置，请选择 Display P3 或导出位图 PDF')
    const { authored: preparedAuthored, repeatedVisual } = await ensurePrepared(pageId)
    const authored = target.transparentBackground
      ? target.kind === 'selection'
        ? withTransparentSelectedFrames(preparedAuthored, target.nodeIds)
        : target.kind === 'page'
          ? withTransparentSelectedFrames(preparedAuthored, pageFrameIds(preparedAuthored, pageId))
          : preparedAuthored
      : preparedAuthored
    const originalTarget = target
    const p3Document = authored.colorManagement?.documentSpace === 'display-p3' ||
      authored.colorManagement?.compositingSpace === 'display-p3'
    const output = colorOutput ?? (p3Document
      ? {space:'display-p3',toneMap:'none'} as const : undefined)
    if (requiresSpatialRaster(authored, target.kind === 'selection' ? target.nodeIds : [])) {
      const bitmap = (await runRasterBatch(pageId, [fallbackScale], originalTarget, output, 'pdf'))[0]
      return { ...bitmap, scale: fallbackScale, vector: true as const, fallback: true as const }
    }
    let doc: DesignDocument
    ;({ doc, target } = repeatExport(kernelSpatialDocument(authored), target))
    const axes = exportAxes(doc, pageId, target)
    doc = cachedProjectAxes(doc, pageId, axes?.transform)
    // Slices serialize only their intersecting subtree and are re-rooted at
    // their own origin, exactly like the SVG path.
    if (target.kind === 'slice') {
      const groupNodeId = target.exportGroupContentsOnly && target.groupNodeId ? target.groupNodeId : undefined
      doc = sliceVectorSnapshot(doc, pageId, target.bounds, repeatedVisual, groupNodeId, target.includedLayerIds)
    }
    doc = omitExportFrameFills(doc, pageId, target)
    const issueTarget = target.kind === 'slice' && (target.transform || target.includedLayerIds !== undefined)
      ? {
          ...target,
          ...(target.transform ? { transform: undefined } : {}),
          ...(target.includedLayerIds !== undefined ? { includedLayerIds: undefined } : {}),
        }
      : target
    const issues = pdfVectorIssues(doc, pageId, issueTarget)
    if (issues.includes('扩展 sRGB 预览'))
      throw new Error('矢量 PDF 无法保留扩展 sRGB 分量。请导出 Sketch 保留原始数值。')
    if (issues.includes('线性光广色域/HDR 合成'))
      throw new Error('矢量 PDF 无法保留广色域或 HDR 的蒙版合成，请选择输出编码并导出 PNG 或位图 PDF')
    if (issues.length) {
      const bitmap = (await runRasterBatch(pageId, [fallbackScale], originalTarget, output, 'pdf'))[0]
      return { ...bitmap, scale: fallbackScale, vector: true as const, fallback: true as const }
    }
    const viewport = targetBoundsWithCache(doc, pageId, target, sessionScenes)
    const clip = sketchSiblingClip(doc, target)
    const box = clip && clip !== 'complex' ? clippedSiblingBounds(viewport, clip) : viewport
    // PDF user space accepts fractional MediaBox sizes. Rounding changed a
    // 100.4×50.4 export to 100×50 and rejected 0.4pt hairlines outright.
    const width = box.width * scale, height = box.height * scale
    if (!(width >= 0.01 && height >= 0.01) || width > 14400 || height > 14400)
      throw new Error('矢量 PDF 单边尺寸必须在 0.01–14400 pt 之间')
    assertActive()
    // The MediaBox starts at (0,0) and RenderOptions.view is ignored, so the
    // exported roots are re-rooted at the target bounds' origin. Selections
    // are isolated from unselected siblings and ancestor effects exactly like
    // the native selection PNG/SVG export.
    const selected = target.kind === 'selection'
      ? new Set(target.nodeIds)
      : target.kind === 'slice' && target.exportGroupContentsOnly && target.groupNodeId
        ? new Set([target.groupNodeId])
        : undefined
    const page = doc.pages.find((p) => p.id === pageId)!
    const roots = selected
      ? scene(doc, pageId).filter(e => selected.has(e.id) && !e.ancestors.some(id => selected.has(id)))
      // Hidden Sketch shape masks still provide geometric coverage; chain breaks
      // terminate earlier page-level masks even when hidden.
      : page.children.filter(id => doc.nodes[id].visible || (doc.nodes[id].mask && doc.nodes[id].maskType === 'shape') || doc.nodes[id].maskChain === 'break')
        .map(id => ({id, matrix:doc.nodes[id].transform}))
    if (selected && !roots.length && target.kind === 'selection') throw new Error('请选择当前页面的可见图层')
    let shifted: DesignDocument = {
      ...doc,
      pages: [{ ...page, children: roots.map((entry) => entry.id) }],
      nodes: { ...doc.nodes },
    }
    for (const entry of roots)
      shifted.nodes[entry.id] = {
        ...shifted.nodes[entry.id],
        transform: multiply(translate(-box.x, -box.y), entry.matrix),
      }
    if (target.kind === 'slice' && target.backgroundColor && !target.transparentBackground) {
      shifted = withExportBackdrop(shifted, pageId, { x: 0, y: 0, width: box.width, height: box.height }, target.backgroundColor).doc
    }
    if (scale !== 1) {
      const scaled: Matrix = [scale, 0, 0, scale, 0, 0]
      for (const id of shifted.pages[0].children) {
        const root = shifted.nodes[id]
        if (root) shifted.nodes[id] = { ...root, transform: multiply(scaled, root.transform) }
      }
    }
    if (colorOutput?.space === 'display-p3' &&
        shifted.colorManagement?.documentSpace !== 'display-p3' &&
        shifted.colorManagement?.compositingSpace !== 'display-p3') {
      shifted = {
        ...shifted,
        schemaVersion: Math.max(3, shifted.schemaVersion) as DesignDocument['schemaVersion'],
        rasterProfile: shifted.rasterProfile && shifted.rasterProfile !== 'analytic' ? shifted.rasterProfile : 'figma',
        colorManagement: {
          ...(shifted.colorManagement ?? { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }),
          documentSpace: 'display-p3',
          compositingSpace: 'display-p3',
        },
      }
    }
    closeVectorExportSnapshot(shifted, repeatedVisual, pageId)
    const includeSlicePageBackground = target.kind === 'slice' && !target.transparentBackground &&
      !target.backgroundColor && !!target.includePageBackground
    const bytes = kernelPdfVector(shifted, pageId, width, height, !includeSlicePageBackground)
    return {
      name: `${filename(targetName(doc, target))}.pdf`,
      blob: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }),
      width,
      height,
      scale,
      vector: true as const,
    }
  }

  const runImage: ExportSession['exportImage'] = async (
    pageId,
    format,
    scale = format === 'png' ? 2 : 1,
    colorOutput,
    target = { kind: 'page' },
    qualityOrRunOptions,
    pngDepth,
  ) => {
    const runOptions = typeof qualityOrRunOptions === 'object' ? qualityOrRunOptions : undefined
    const quality = typeof qualityOrRunOptions === 'number' ? qualityOrRunOptions : runOptions?.jpegQuality
    if (!['png', 'svg', 'eps', 'jpeg', 'webp', 'avif', 'pdf', 'pdf-vector', 'tiff', 'heic'].includes(format))
      throw new Error(`不支持的导出格式 ${String(format)}`)
    if (format === 'pdf-vector') return runPdfVector(pageId, target, colorOutput, scale, runOptions?.pdfRasterScale)
    if (format !== 'svg' && format !== 'eps')
      return (await runRasterBatch(pageId, [scale], target, colorOutput, format, undefined, undefined, pngDepth, quality))[0]
    if (inputDoc.colorManagement?.compositingSpace === 'display-p3' && colorOutput && colorOutput.space !== 'display-p3')
      throw new Error(format === 'eps'
        ? '矢量 EPS 保留文档的 Display P3 配置，请选择 Display P3 或导出 PNG'
        : '矢量 SVG 保留文档的 Display P3 配置，请选择 Display P3 或导出 PNG')
    const { authored } = await ensurePrepared(pageId)
    const { source: rawSource, issues } = svgSourceFromAuthored(
      authored,
      pageId,
      target,
      scale,
      undefined,
      format === 'eps' || runOptions?.svgOutlineText !== false ? 'outlines' : 'editable',
      'references',
      false,
      4 * 1024 * 1024,
      undefined,
      sessionScenes,
      false,
      runOptions?.svgIncludeId === true,
      runOptions?.svgSimplifyStroke !== false,
    )
    if (issues.length)
      throw new Error(format === 'eps'
        ? `EPS 暂不能无损保留${issues.join('、')}，请导出 SVG、PNG 或 PDF；原设计已保留`
        : `SVG 暂不能无损保留${issues.join('、')}，请导出 PNG；原设计已保留`)
    if (format === 'eps') {
      const bytes = epsFromSvg(rawSource, targetName(authored, target))
      return { name: `${filename(targetName(authored, target))}.eps`, blob: new Blob([new Uint8Array(bytes)], { type: 'application/postscript' }) }
    }
    const bytes = svgFileBytes(rawSource, runOptions?.svgCompression === 'gzip' ? 'gzip' : 'none')
    return { name: svgExportFileName(targetName(authored, target)), blob: new Blob([new Uint8Array(bytes)], { type: 'image/svg+xml' }) }
  }

  return {
    exportImage: runImage,
    exportPdfVector: runPdfVector,
    exportRasterBatch: runRasterBatch,
    dispose,
  }
}

/** True-vector PDF: paths, axial/radial gradients, image fills and text
 * outlines become native PDF objects at design scale (one MediaBox point per
 * design unit). Content outside the vector writer's v1 scope falls back to
 * the established bitmap PDF export. */
export async function exportPdfVector(
  doc: DesignDocument,
  pageId: string,
  target: ExportTarget = { kind: 'page' },
  signal?: AbortSignal,
  colorOutput?: ColorOutput,
  scale = 1,
): Promise<VectorPdfExportAsset> {
  const session = createExportSession(doc, signal)
  try {
    return await session.exportPdfVector(pageId, target, colorOutput, scale)
  } finally {
    session.dispose()
  }
}

export async function exportImage(
  doc: DesignDocument,
  pageId: string,
  format: 'svg' | 'eps' | 'png' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic',
  scale = format === 'png' ? 2 : 1,
  colorOutput?: import('./color').ColorOutput,
  signal?: AbortSignal,
  target: ExportTarget = { kind: 'page' },
  qualityOrRunOptions?: number | LayerExportRunOptions,
  pngDepth?: 8 | 16,
): Promise<ExportImageAsset> {
  const session = createExportSession(doc, signal)
  try {
    return await session.exportImage(pageId, format, scale, colorOutput, target, qualityOrRunOptions, pngDepth)
  } finally {
    session.dispose()
  }
}

/** A batch shares one immutable snapshot and worker, and disposes it on every exit. */
export async function exportPngBatch(
  doc: DesignDocument,
  pageId: string,
  scales: number[],
  target: ExportTarget = { kind: 'page' },
  colorOutput?: import('./color').ColorOutput,
  signal?: AbortSignal,
) {
  return exportRasterBatch(doc, pageId, scales, target, colorOutput, signal, 'png')
}
export async function exportRasterBatch(
  doc: DesignDocument, pageId: string, scales: number[], target: ExportTarget = { kind: 'page' },
  colorOutput?: import('./color').ColorOutput, signal?: AbortSignal,
  format: RasterExportFormat = 'png',
  pageRegion?: Bounds,
  figmaTarget?: FigmaPngTarget,
  pngDepth?: 8 | 16,
  quality?: number,
) {
  const session = createExportSession(doc, signal)
  try {
    return await session.exportRasterBatch(pageId, scales, target, colorOutput, format, pageRegion, figmaTarget, pngDepth, quality)
  } finally {
    session.dispose()
  }
}
