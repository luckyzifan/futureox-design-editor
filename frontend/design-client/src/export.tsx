import { pruneAnimations } from './animation'
import { cloneValue } from './draft'
import { immutableDocument } from './immutable-document'
import { svgEmbeddedFonts } from './svg-font-embedding'
import { expandRepeats, repeatSourceId, hasRepeats } from './repeat-transforms'
import { prunePrototypeReferences } from './prototype'
import { roundSvgCoordinates } from './export-options'
import { renderToStaticMarkup } from 'react-dom/server'
import { Scene } from './Renderer'
import {compatibleRamps, type CompatibleRamps} from './svg-perceptual'
import { boundedVectorColors, hasExtendedSketchPreview } from './export-metadata'
import { sketchMaskScene } from './render-outline-mask'
import { scene, unionBounds, boxPoints, apply, bounds as pointBounds, inverse, multiply, translate, type SceneEntry } from './geometry'
import { individualStrokeWeights } from './stroke-profile'
import { maskChild, container, node as createDesignNode, paint as createPaint, type DesignDocument, type Bounds, type Paint } from './model'
import { KernelClient } from './kernel/client'
import { clippedSiblingBounds, isSketchFrameFillIncludedInExport, orderedSketchMask, outwardDocumentEdge, pdfVectorIssues, sketchGroupPngBounds, sketchSiblingClip, sketchTrimsExport, unsupportedMaskBlend, vectorFadeIssue, withSketchMaskCoverage, type ExportTarget } from './export-metadata'
// Keep the existing synchronous public exports; UI-only metadata callers can
// use the light module without pulling React's SVG serializer into startup.
export { pdfVectorIssues, sliceExportTarget, type ExportTarget } from './export-metadata'
import {
  kernelBounds,
  kernelLayout,
  initializePicking,
  pickingGeometryEpoch,
  kernelTextLayout,
  kernelExportPlan,
  kernelSpatialDocument,
  kernelSpatialRasterDocument,
  requiresSpatialRaster,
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

function resolveExportLayout(doc: DesignDocument): DesignDocument {
  const source = unwrapExportSource(doc)
  return kernelLayout(source, immutableDocument(source) ? source : undefined)
}

function repeatExport(doc: DesignDocument, target: ExportTarget): {doc: DesignDocument; target: ExportTarget} {
  const expanded = expandRepeats(doc)
  if (expanded === doc) return {doc,target}
  if (target.kind === 'selection') {
    const selected = new Set(target.nodeIds)
    target = {...target,nodeIds:Object.keys(expanded.nodes).filter(id=>selected.has(repeatSourceId(expanded,id)))}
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
function closeVectorExportSnapshot(shifted: DesignDocument, repeatedVisual: boolean) {
  const reachable = new Set<string>()
  const pending = [...shifted.pages[0].children]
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
function projectSlice(doc: DesignDocument, pageId: string, target: ExportTarget): DesignDocument {
  if(target.kind!=='slice'||!target.transform)return doc
  const matrix=inverse(target.transform),page=doc.pages.find(p=>p.id===pageId)
  if(!page)throw new Error('切片页面不存在')
  const nodes={...doc.nodes}
  for(const id of page.children)nodes[id]={...nodes[id],transform:multiply(matrix,nodes[id].transform)}
  return {...doc,nodes}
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

/** Page presentation retains its explicit historical 40-unit margin. */
export function exportBounds(doc: DesignDocument, pageId: string, padding = 40) {
  return paintBounds(doc, pageId, padding, false)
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
    const margin =
      n.effects
        .filter((f) => f.visible)
        .reduce(
          (v, f) =>
            v +
            f.radius * 2 +
            Math.abs(f.spread) +
            Math.abs(f.x) +
            Math.abs(f.y) +
            (f.glass
              ? Math.max(f.glass.depth, f.glass.bevelSize ?? 1) * (1 + 2 * (f.glass.refraction + f.glass.dispersion * 0.125))
              : f.texture
                ? f.radius * 2
                : f.kind === 'glass' || f.kind === 'texture'
                  ? Math.abs(f.amount) * 2
                  : 0),
          0,
        ) * Math.hypot(m[0], m[1], m[2], m[3])
    return expand(b, margin)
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
  bySourceId: Map<string, SceneEntry[]>
  strokeBounds: Map<string, Bounds>
}

const immutablePageScenes = new WeakMap<DesignDocument, { epoch: object; pages: Map<string, PageSceneIndex> }>()

function buildPageSceneIndex(doc: DesignDocument, pageId: string): PageSceneIndex {
  const spatialDoc = kernelSpatialDocument(expandRepeats(doc))
  const entries = scene(spatialDoc, pageId)
  const bySourceId = new Map<string, SceneEntry[]>()
  for (const entry of entries) {
    const sourceId = repeatSourceId(spatialDoc, entry.id)
    const bucket = bySourceId.get(sourceId)
    if (bucket) bucket.push(entry)
    else bySourceId.set(sourceId, [entry])
  }
  return { spatialDoc, entries, bySourceId, strokeBounds: new Map() }
}

function entryStrokeExpandedBounds(doc: DesignDocument, entry: SceneEntry, cache?: Map<string, Bounds>): Bounds {
  const cached = cache?.get(entry.id)
  if (cached) return cached
  const n = doc.nodes[entry.id]
  let value: Bounds
  const hasStrokeInk = n.strokes.some(s => s.visible && s.paint.visible &&
    (individualStrokeWeights(n, s)?.some(w => w > 0) ?? s.width > 0))
  if (container(n) || !hasStrokeInk) {
    value = entry.bounds
  } else {
    const paths = kernelStrokeContours(n)
    const points = paths.flatMap((cs, i) =>
      n.strokes[i].visible && n.strokes[i].paint.visible ? cs.flat().map((p) => apply(entry.matrix, p)) : [],
    )
    value = points.length ? unionBounds([entry.bounds, pointBounds(points)]) : entry.bounds
  }
  cache?.set(entry.id, value)
  return value
}

function targetBoundsWithCache(
  doc: DesignDocument,
  pageId: string,
  target: ExportTarget,
  sessionScenes?: WeakMap<DesignDocument, Map<string, PageSceneIndex>>,
): Bounds {
  doc = unwrapExportSource(doc)
  if (target.kind === 'page') return exportBounds(doc, pageId, target.padding ?? 40)
  if (target.kind === 'slice') {
    const b = target.bounds
    if (![b.x, b.y, b.width, b.height].every(Number.isFinite) || b.width <= 0 || b.height <= 0 ||
      Math.max(Math.abs(b.x), Math.abs(b.y), b.width, b.height) > 1e9) throw new Error('切片边界无效')
    return { ...b }
  }
  const ids = new Set(target.nodeIds)
  if (!ids.size || ids.size > 1000) throw new Error('请选择当前页面的 1–1000 个可见图层')
  let index: PageSceneIndex | undefined
  if (sessionScenes) {
    let pages = sessionScenes.get(doc)
    if (!pages) {
      pages = new Map()
      sessionScenes.set(doc, pages)
    }
    index = pages.get(pageId)
    if (!index) {
      index = buildPageSceneIndex(doc, pageId)
      pages.set(pageId, index)
    }
  } else if (immutableDocument(doc)) {
    const epoch = pickingGeometryEpoch()
    let record = immutablePageScenes.get(doc)
    if (!record || record.epoch !== epoch) {
      record = { epoch, pages: new Map() }
      immutablePageScenes.set(doc, record)
    }
    index = record.pages.get(pageId)
    if (!index) {
      index = buildPageSceneIndex(doc, pageId)
      record.pages.set(pageId, index)
    }
  }
  if (index) {
    const { spatialDoc, bySourceId, strokeBounds } = index
    for (const id of ids) {
      if (!bySourceId.get(id)?.length) throw new Error('请选择当前页面的 1–1000 个可见图层')
    }
    const matched = ids.size === 1
      ? bySourceId.get(target.nodeIds[0])!
      : [...ids].flatMap((id) => bySourceId.get(id)!)
    return unionBounds(
      matched
        .filter((entry) => !entry.ancestors.some((id) => ids.has(repeatSourceId(spatialDoc, id))))
        .map((entry) => entryStrokeExpandedBounds(spatialDoc, entry, strokeBounds)),
    )
  }
  const spatialDoc = kernelSpatialDocument(expandRepeats(doc))
  const entries = scene(spatialDoc, pageId).filter((entry) => ids.has(repeatSourceId(spatialDoc, entry.id)))
  if (new Set(entries.map((e) => repeatSourceId(spatialDoc, e.id))).size !== ids.size)
    throw new Error('请选择当前页面的 1–1000 个可见图层')
  return unionBounds(
    entries
      .filter((entry) => !entry.ancestors.some((id) => ids.has(repeatSourceId(spatialDoc, id))))
      .map((entry) => entryStrokeExpandedBounds(spatialDoc, entry)),
  )
}

/** Frames retain their authored viewport. Leaf strokes include native expanded
 * endpoints, so thin lines and arrowheads can be exported without cropping them.
 * Selection subtrees are isolated from unselected siblings/ancestor effects. */
export function targetBounds(doc: DesignDocument, pageId: string, target: ExportTarget): Bounds {
  return targetBoundsWithCache(doc, pageId, target)
}

/** Use the PNG region for both budget checks and rendering. */
export function rasterExportBounds(doc: DesignDocument, pageId: string, target: ExportTarget, format = 'png'): Bounds {
  const bounds = targetBounds(doc, pageId, target)
  return format === 'png' ? sketchGroupPngBounds(doc, target, bounds) : bounds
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
const WINDOWS_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?=\.|$)/i

export function sanitizeWindowsReservedFilename(name: string) {
  return WINDOWS_RESERVED_NAME_RE.test(name) ? name.replace(WINDOWS_RESERVED_NAME_RE, '$1_') : name
}

export function filename(name: string) {
  const cleaned = Array.from(name, (character) => (character.charCodeAt(0) < 32 ? '_' : character))
    .join('')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 180)
  return sanitizeWindowsReservedFilename(cleaned || 'design').slice(0, 180)
}
export function svgExportIssues(doc: DesignDocument, pageId: string) {
  return svgIssues(doc,pageId)
}

function svgIssues(doc:DesignDocument,pageId:string,ramps?:CompatibleRamps) {
  doc = withSketchMaskCoverage(doc)
  const issues = new Set<string>()
  const p3=doc.colorManagement?.compositingSpace==='display-p3'
  if (doc.colorManagement && !p3) issues.add('线性光广色域/HDR 合成')
  if (doc.rasterProfile === 'figmaSoftware' && !doc.colorManagement)
    issues.add('软件渲染的精确像素取整')
  let hasFade = false, dependentBlend = false
  for (const { id } of scene(doc, pageId)) {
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
    if (n.effects.some((e) => e.visible)) issues.add('滤镜效果')
    const unsupported = (p:Paint, key:string) =>
      p.kind === 'angular' || p.kind === 'diamond' || p.kind === 'mesh' || (p.kind === 'image' && p.transform) ||
      ((p.kind === 'linear' || p.kind === 'radial') && p.colorInterpolation && p.colorInterpolation !== 'rgb' && !ramps?.has(key))
    let fill = 0, stroke = 0
    if (n.fills.some(p=>unsupported(p, p.visible ? `paint-${id}-${fill++}` : '')) ||
        n.strokes.some(s=>unsupported(s.paint, s.visible ? `stroke-${id}-${stroke++}` : '')))
      issues.add('扩展渐变或图片裁切')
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
  if (!issues.length) return exportImage(doc, pageId, 'svg', 1)
  const asset = await exportImage(
    doc,
    pageId,
    'png',
    scale,
    doc.colorManagement ? { space: doc.colorManagement.documentSpace, toneMap: 'none' } : undefined,
  )
  const bytes = new Uint8Array(await asset.blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  const box = exportBounds(doc, pageId)
  const source = renderToStaticMarkup(
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={box.width}
      height={box.height}
      viewBox={`0 0 ${box.width} ${box.height}`}
      colorInterpolation="sRGB"
    >
      <title>{doc.name}</title>
      <metadata>{`futureox-desgin: embedded raster for ${issues.join(', ')}`}</metadata>
      <image width={box.width} height={box.height} href={`data:image/png;base64,${btoa(binary)}`} />
    </svg>,
  )
  return { name: `${doc.name}-visual.svg`, blob: new Blob([source], { type: 'image/svg+xml' }) }
}
function svgSourceFromAuthored(
  authored: DesignDocument,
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
) {
  if (fontMode === 'embed' && (textMode !== 'editable' || !fontEmbeddingAllowed)) throw new Error('Explicit editable font redistribution permission is required')
  if (requiresSpatialRaster(authored, target.kind === 'selection' ? target.nodeIds : []))
    throw new Error('3D 混色和投影描边请用 PNG 或保留视觉效果的 SVG 导出')
  // Slices always keep their explicit viewport in a Sketch SVG.
  const trim = target.kind === 'selection' && target.nodeIds.length === 1 &&
    !!authored.nodes[target.nodeIds[0]] && sketchTrimsExport(authored, authored.nodes[target.nodeIds[0]])
  let doc: DesignDocument
  ;({ doc, target } = repeatExport(kernelSpatialDocument(authored), target))
  doc = projectSlice(doc, pageId, target)
  let b = targetBoundsWithCache(doc, pageId, target, sessionScenes)
  const clip = sketchSiblingClip(doc, target)
  if (clip === 'complex') throw new Error('SVG 暂不能保留此图层的 Sketch 蒙版，请导出 PNG')
  if (!Number.isFinite(scale) || scale < 0.001 || scale > 128) throw new Error('导出倍率必须在 0.001–128 之间')
  if (target.kind === 'selection') {
    const selected = new Set(target.nodeIds)
    const roots = scene(doc, pageId).filter((entry) => selected.has(entry.id) && !entry.ancestors.some((id) => selected.has(id)))
    const page = doc.pages.find((page) => page.id === pageId)!
    // Render the resolved subtree without reapplying inherited opacity, clips or
    // instance overrides. Native selection PNG export uses this same isolation.
    doc = { ...doc, pages: [{ ...page, children: roots.map((entry) => entry.id) }], nodes: { ...doc.nodes } }
    for (const entry of roots) doc.nodes[entry.id] = { ...doc.nodes[entry.id], transform: [...entry.matrix] }
    // Subsequent spatial/path queries re-admit this as a complete document.
    // Prune unselected siblings and their dependencies, as for vector PDF.
    closeVectorExportSnapshot(doc, hasRepeats(authored))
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
    for (const { id } of roots) {
      const n = doc.nodes[id]
      if (n.kind === 'frame' && !isSketchFrameFillIncludedInExport(doc, n))
        doc.nodes[id] = { ...n, fills: [] }
    }
  } else if (target.kind === 'slice') {
    if (target.exportGroupContentsOnly && target.groupNodeId) {
      const groupEntry = scene(doc, pageId).find(entry => entry.id === target.groupNodeId)
      const page = doc.pages.find(p => p.id === pageId)!
      if (groupEntry) {
        doc = { ...doc, pages: [{ ...page, children: [groupEntry.id] }], nodes: { ...doc.nodes } }
        doc.nodes[groupEntry.id] = { ...doc.nodes[groupEntry.id], transform: [...groupEntry.matrix] }
        closeVectorExportSnapshot(doc, hasRepeats(authored))
      }
    }
    if (target.backgroundColor) {
      doc = withExportBackdrop(doc, pageId, b, target.backgroundColor).doc
    }
  }
  if (scene(doc, pageId).some((entry) => doc.nodes[entry.id].effects.some((e) => e.visible && ['motion-blur', 'zoom-blur'].includes(e.kind)))) throw new Error('运动模糊或缩放模糊需要保留视觉效果的 SVG 或位图导出')
  if (scene(doc, pageId).some((entry) => doc.nodes[entry.id].effects.some((e) => e.visible && e.colorControls?.space === 'display-p3'))) throw new Error('Display-P3 编码域颜色调整需要保留视觉效果的 SVG 或位图导出')
  const localOrigin = trim || !!clip
  const ramps=allowCompatibleRamps ? compatibleRamps(doc,doc.pages.find(page=>page.id===pageId)!.children) : undefined
  const issues=svgIssues(doc,pageId,ramps)
  if (ramps && issues.length)throw new Error(`SVG 暂不能保留${issues.join('、')}`)
  const source = renderToStaticMarkup(
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={b.width * scale}
      height={b.height * scale}
      viewBox={`${localOrigin ? 0 : b.x} ${localOrigin ? 0 : b.y} ${b.width} ${b.height}`}
      colorInterpolation="sRGB"
    >
      <title>{doc.name}</title>
      {ramps && <desc>Perceptual gradients use an sRGB vector approximation. The stop interpolation error is bounded by 0.5/255 per RGB component before rendering.</desc>}
      {fontMode === 'embed' && <defs>{svgEmbeddedFonts(embeddedFonts ?? doc.fonts, new Set(scene(doc, pageId).filter((e) => doc.nodes[e.id].kind === 'text').flatMap((e) => ['default', doc.nodes[e.id].textStyle?.fontId || 'default', ...(doc.nodes[e.id].textStyle?.fallbacks || []), ...(doc.nodes[e.id].textRuns || []).map((r) => r.fontId || doc.nodes[e.id].textStyle?.fontId || 'default')])), fontByteLimit).map((font) => <style key={font.id} data-svg-font="1" data-font-id={font.id} data-font-family={font.family}>{font.css}</style>)}</defs>}
      {localOrigin ? <g transform={`translate(${-b.x} ${-b.y})`}><Scene doc={doc} pageId={pageId} exporting textMode={textMode} exportViewport={b} svgRamps={ramps}/></g>
        : <Scene doc={doc} pageId={pageId} exporting textMode={textMode} exportViewport={b} svgRamps={ramps}/>}
    </svg>,
  )
  return { source: roundSvgCoordinates(source, precision), box: b, issues }
}

/** Opt-in, static vector approximation. Keep strict SVG and visual raster
 * exports on their original paths. No projection edits the input document. */
export function compatibleSketchSvg(doc:DesignDocument,pageId:string,target:ExportTarget,scale=1):ExportImageAsset {
  const authored=resolveExportLayout(doc)
  const {source}=svgSourceFromAuthored(authored,pageId,target,scale,undefined,'outlines','references',
    false,0,undefined,undefined,true)
  return {name:filename(targetName(authored,target))+'.svg',blob:new Blob([source],{type:'image/svg+xml'})}
}

export function svgSource(doc: DesignDocument, pageId: string, target: ExportTarget = {kind:'page'}, scale = 1, precision?: number, textMode: 'outlines' | 'editable' = 'outlines', fontMode: 'references' | 'embed' = 'references', fontEmbeddingAllowed = false, fontByteLimit = 4 * 1024 * 1024, embeddedFonts?: DesignDocument['fonts']) {
  if (fontMode === 'embed' && (textMode !== 'editable' || !fontEmbeddingAllowed)) throw new Error('Explicit editable font redistribution permission is required')
  const authored = resolveExportLayout(doc)
  return svgSourceFromAuthored(authored, pageId, target, scale, precision, textMode, fontMode, fontEmbeddingAllowed, fontByteLimit, embeddedFonts)
}

export type RasterExportAsset = {
  name: string
  blob: Blob
  backend: 'cpu'
  width: number
  height: number
  scale: number
}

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

export type ExportSession = {
  exportImage: (
    pageId: string,
    format: 'svg' | 'png' | 'jpeg' | 'webp' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic',
    scale?: number,
    colorOutput?: import('./color').ColorOutput,
    target?: ExportTarget,
  ) => Promise<ExportImageAsset>
  exportPdfVector: (
    pageId: string,
    target?: ExportTarget,
  ) => Promise<VectorPdfExportAsset>
  exportRasterBatch: (
    pageId: string,
    scales: number[],
    target?: ExportTarget,
    colorOutput?: import('./color').ColorOutput,
    format?: 'png' | 'jpeg' | 'webp' | 'pdf' | 'tiff' | 'heic',
    pageRegion?: Bounds,
    figmaTarget?: FigmaPngTarget,
  ) => Promise<RasterExportAsset[]>
  dispose: () => void
}

function targetCacheKey(pageId: string, target: ExportTarget): string {
  if (target.kind === 'page') return `page:${pageId}:${target.padding ?? 40}`
  if (target.kind === 'slice') {
    const b = target.bounds
    const t = target.transform ? target.transform.join(',') : ''
    const g = target.exportGroupContentsOnly && target.groupNodeId ? `:grp=${target.groupNodeId}` : ''
    const bg = target.backgroundColor ? `:bg=${target.backgroundColor}` : ''
    return `slice:${pageId}:${b.x},${b.y},${b.width},${b.height}:${t}${g}${bg}`
  }
  return `sel:${pageId}:${target.nodeIds.join('\0')}`
}

/** Shared export session for multi-task batches (such as All Assets).
 * Runs `initializePicking()` + `kernelLayout()` at most once for the immutable
 * document snapshot, lazily allocates a single `KernelClient` only if raster
 * rendering is needed, reuses the worker's resident `load_document` snapshot
 * across presets/layers, and deterministically disposes the worker on abort or exit. */
export function createExportSession(inputDoc: DesignDocument, signal?: AbortSignal): ExportSession {
  let disposed = false
  let prepared: { source: DesignDocument; authored: DesignDocument; repeatedVisual: boolean } | undefined
  let kernel: KernelClient | undefined
  const materialCache = new Map<string, ReturnType<typeof kernelSpatialRasterDocument>>()
  const sliceProjections = new WeakMap<DesignDocument, Map<string, DesignDocument>>()
  const sessionScenes = new WeakMap<DesignDocument, Map<string, PageSceneIndex>>()
  const rasterTargetCache = new Map<
    string,
    {
      exportDoc: DesignDocument
      renderInput: DesignDocument
      resolvedTarget: ExportTarget
      materialView: ReturnType<typeof kernelSpatialRasterDocument> | undefined
      spatialProfile: 'figma' | undefined
      box: Bounds
    }
  >()

  const dispose = () => {
    if (disposed) return
    disposed = true
    signal?.removeEventListener('abort', dispose)
    kernel?.dispose()
    kernel = undefined
    materialCache.clear()
    rasterTargetCache.clear()
  }
  signal?.addEventListener('abort', dispose, { once: true })

  const assertActive = () => {
    if (disposed || signal?.aborted) throw new Error('已取消导出')
  }

  const ensurePrepared = async () => {
    assertActive()
    if (prepared) return prepared
    await initializePicking()
    assertActive()
    const source = unwrapExportSource(inputDoc)
    const authored = resolveExportLayout(source)
    prepared = { source, authored, repeatedVisual: hasRepeats(source) }
    return prepared
  }

  const ensureKernel = () => {
    assertActive()
    if (!kernel) kernel = new KernelClient()
    return kernel
  }

  const cachedProjectSlice = (baseDoc: DesignDocument, pageId: string, target: ExportTarget): DesignDocument => {
    if (target.kind !== 'slice' || !target.transform) return baseDoc
    const key = `${pageId}:${target.transform.join(',')}`
    let byKey = sliceProjections.get(baseDoc)
    if (!byKey) {
      byKey = new Map()
      sliceProjections.set(baseDoc, byKey)
    }
    let projected = byKey.get(key)
    if (!projected) {
      projected = projectSlice(baseDoc, pageId, target)
      byKey.set(key, projected)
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
  ) => {
    if (format !== 'png' && colorOutput && colorOutput.space !== 'srgb' && colorOutput.space !== 'display-p3')
      throw new Error('JPEG、WebP、TIFF、HEIC 与 PDF 只标记 sRGB 或 Display P3；其他色彩空间请导出 PNG')
    assertActive()
    if (!scales.length || scales.length > 16 || new Set(scales).size !== scales.length)
      throw new Error('请选择 1–16 个不重复的导出倍率')
    if (pageRegion && target.kind !== 'page') throw new Error('页面区域必须从完整页面内容导出')
    const { authored } = await ensurePrepared()
    const isPng = format === 'png'
    if (figmaTarget && (!isPng || authored.colorManagement))
      throw new Error('Figma reference targets require an unmanaged PNG export')
    const targetProfile = figmaTarget === 'browser' ? 'figmaBrowser' : figmaTarget === 'mcp' ? 'figmaMcp' : undefined
    const cacheKey = pageRegion ? undefined : `${isPng ? 1 : 0}:${targetCacheKey(pageId, target)}`
    let resolved = cacheKey ? rasterTargetCache.get(cacheKey) : undefined
    if (!resolved) {
      const selection = target.kind === 'selection' ? target.nodeIds : []
      const refineInsetStroke = isPng && target.kind === 'selection'
      let materialView: ReturnType<typeof kernelSpatialRasterDocument> | undefined
      if (requiresSpatialRaster(authored, selection)) {
        const materialKey = `${refineInsetStroke ? 1 : 0}:${selection.join('\0')}`
        materialView = materialCache.get(materialKey)
        if (!materialView) {
          materialView = kernelSpatialRasterDocument(authored, selection, refineInsetStroke)
          materialCache.set(materialKey, materialView)
        }
      }
      const projected = materialView?.geometry ?? kernelSpatialDocument(authored)
      const spatialProfile = isPng ? spatialPngProfile(authored, projected, pageId, target) : undefined
      let { doc: exportDoc, target: resolvedTarget } = repeatExport(projected, target)
      exportDoc = cachedProjectSlice(exportDoc, pageId, resolvedTarget)
      const renderInput = materialView
        ? cachedProjectSlice(materialView.document, pageId, resolvedTarget)
        : exportDoc
      const rawBounds = pageRegion ?? targetBoundsWithCache(exportDoc, pageId, resolvedTarget, sessionScenes)
      const box = pageRegion ? rawBounds : (isPng ? sketchGroupPngBounds(exportDoc, resolvedTarget, rawBounds) : rawBounds)
      const sliceBackdrop = resolvedTarget.kind === 'slice' && resolvedTarget.backgroundColor
        ? withExportBackdrop(renderInput, pageId, box, resolvedTarget.backgroundColor)
        : undefined
      resolved = {
        exportDoc,
        renderInput: sliceBackdrop ? sliceBackdrop.doc : renderInput,
        resolvedTarget: sliceBackdrop && resolvedTarget.kind === 'slice' && resolvedTarget.exportGroupContentsOnly && resolvedTarget.groupNodeId
          ? { ...resolvedTarget, groupNodeId: `${sliceBackdrop.backdropId}\0${resolvedTarget.groupNodeId}` }
          : resolvedTarget,
        materialView,
        spatialProfile,
        box,
      }
      if (cacheKey) rasterTargetCache.set(cacheKey, resolved)
    }
    const { exportDoc, renderInput, resolvedTarget, materialView, spatialProfile, box } = resolved
    const sliceNodeIds = !materialView && resolvedTarget.kind === 'slice' && resolvedTarget.exportGroupContentsOnly && resolvedTarget.groupNodeId
      ? resolvedTarget.groupNodeId.split('\0').filter(Boolean)
      : undefined
    const plans = scales.map((scale) => {
      if (!Number.isFinite(scale) || scale < 0.001 || scale > 128)
        throw new Error('导出倍率必须在 0.001–128 之间')
      return kernelExportPlan(box, scale)
    })
    if (plans.reduce((pixels, plan) => pixels + plan.width * plan.height, 0) > 64e6)
      throw new Error('批量导出总尺寸超过 6400 万像素，请拆分批次')
    // Read the authored policy before repeat or material projection can
    // remove the selected ID. Composite selections keep their full bounds.
    const layer = target.kind === 'selection' && target.nodeIds.length === 1 ? authored.nodes[target.nodeIds[0]] : undefined
    const trim = target.kind === 'slice' ? target.trimTransparentPixels : layer && sketchTrimsExport(authored, layer)
    // Sketch calculates absolute size from the full frame when its visible
    // background is explicitly omitted. Trim that raster after scaling.
    const omittedFrameFill = layer?.kind === 'frame' && !isSketchFrameFillIncludedInExport(authored, layer)
      && layer.fills.some(paint => paint.visible)
    const fitTrimmed = omittedFrameFill ? undefined : target.fitTrimmed
    const client = ensureKernel()
    const assets: RasterExportAsset[] = []
    for (const [index, scale] of scales.entries()) {
      assertActive()
      const plan = plans[index]
      const result = await client.render(
        renderInput,
        {
          pageId,
          ...plan,
          exportRegion: {
            bounds: box,
            scale,
            ...(trim ? { trimTransparentPixels: true, fitTrimmed } : {}),
            nodeIds: !materialView && resolvedTarget.kind === 'selection' ? resolvedTarget.nodeIds : sliceNodeIds,
          },
          transparent: true,
          grid: false,
          rasterProfile: targetProfile ?? spatialProfile,
          colorOutput,
          ...(isPng ? {} : { exportFormat: format }),
        },
        true,
        'cpu',
      )
      assertActive()
      if (result.backend !== 'cpu') throw new Error('PNG 导出必须使用 CPU 内核')
      assets.push({
        name: `${filename(targetName(exportDoc, resolvedTarget))}${colorOutput ? `-${colorOutput.space}` : ''}@${scale}x.${format === 'jpeg' ? 'jpg' : format}`,
        blob: new Blob([new Uint8Array(result.bytes)], { type: format === 'pdf' ? 'application/pdf' : `image/${format}` }),
        backend: 'cpu',
        width: result.exportSize?.width ?? plan.width,
        height: result.exportSize?.height ?? plan.height,
        scale,
      })
    }
    return assets
  }

  const runPdfVector: ExportSession['exportPdfVector'] = async (
    pageId,
    target = { kind: 'page' },
  ) => {
    const { authored, repeatedVisual } = await ensurePrepared()
    const originalTarget = target
    const output = authored.colorManagement?.compositingSpace === 'display-p3'
      ? {space:'display-p3',toneMap:'none'} as const : undefined
    if (requiresSpatialRaster(authored, target.kind === 'selection' ? target.nodeIds : [])) {
      const bitmap = (await runRasterBatch(pageId, [1], originalTarget, output, 'pdf'))[0]
      return { ...bitmap, scale: 1, vector: true, fallback: true }
    }
    let doc: DesignDocument
    ;({ doc, target } = repeatExport(kernelSpatialDocument(authored), target))
    doc = cachedProjectSlice(doc, pageId, target)
    const issues = pdfVectorIssues(doc, pageId, target)
    if (issues.includes('扩展 sRGB 预览'))
      throw new Error('矢量 PDF 无法保留扩展 sRGB 分量。请导出 Sketch 保留原始数值。')
    if (issues.includes('线性光广色域/HDR 合成'))
      throw new Error('矢量 PDF 无法保留广色域或 HDR 的蒙版合成，请选择输出编码并导出 PNG 或位图 PDF')
    if (issues.length) {
      const bitmap = (await runRasterBatch(pageId, [1], originalTarget, output, 'pdf'))[0]
      return { ...bitmap, scale: 1, vector: true, fallback: true }
    }
    const viewport = targetBoundsWithCache(doc, pageId, target, sessionScenes)
    const clip = sketchSiblingClip(doc, target)
    const box = clip && clip !== 'complex' ? clippedSiblingBounds(viewport, clip) : viewport
    const width = Math.round(box.width),
      height = Math.round(box.height)
    if (width < 1 || height < 1 || width > 14400 || height > 14400)
      throw new Error('矢量 PDF 单边尺寸必须在 1–14400 pt 之间')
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
      // Hidden ordered masks are still geometric/alpha coverage. Retain
      // them in order when shifting the whole page to the PDF origin.
      : page.children.filter(id => doc.nodes[id].visible || orderedSketchMask(doc.nodes[id]))
        .map(id => ({id, matrix:doc.nodes[id].transform}))
    if (selected && !roots.length) throw new Error('请选择当前页面的可见图层')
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
    if (target.kind === 'slice' && target.backgroundColor) {
      shifted = withExportBackdrop(shifted, pageId, { x: 0, y: 0, width: box.width, height: box.height }, target.backgroundColor).doc
    }
    closeVectorExportSnapshot(shifted, repeatedVisual)
    const bytes = kernelPdfVector(shifted, pageId, width, height, true)
    return {
      name: `${filename(targetName(doc, target))}.pdf`,
      blob: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }),
      width,
      height,
      scale: 1,
      vector: true,
    }
  }

  const runImage: ExportSession['exportImage'] = async (
    pageId,
    format,
    scale = format === 'png' ? 2 : 1,
    colorOutput,
    target = { kind: 'page' },
  ) => {
    if (!['png', 'svg', 'jpeg', 'webp', 'pdf', 'pdf-vector', 'tiff', 'heic'].includes(format))
      throw new Error(`不支持的导出格式 ${String(format)}`)
    if (format === 'pdf-vector') {
      if (inputDoc.colorManagement?.compositingSpace === 'display-p3' && colorOutput && colorOutput.space !== 'display-p3')
        throw new Error('矢量 PDF 保留文档的 Display P3 配置，请选择 Display P3 或导出位图 PDF')
      return runPdfVector(pageId, target)
    }
    if (format !== 'svg')
      return (await runRasterBatch(pageId, [scale], target, colorOutput, format))[0]
    if (inputDoc.colorManagement?.compositingSpace === 'display-p3' && colorOutput && colorOutput.space !== 'display-p3')
      throw new Error('矢量 SVG 保留文档的 Display P3 配置，请选择 Display P3 或导出 PNG')
    const { authored } = await ensurePrepared()
    const { source, issues } = svgSourceFromAuthored(
      authored,
      pageId,
      target,
      scale,
      undefined,
      'outlines',
      'references',
      false,
      4 * 1024 * 1024,
      undefined,
      sessionScenes,
    )
    if (issues.length)
      throw new Error(`SVG 暂不能无损保留${issues.join('、')}，请导出 PNG；原设计已保留`)
    return { name: `${filename(targetName(authored, target))}.svg`, blob: new Blob([source], { type: 'image/svg+xml' }) }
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
): Promise<VectorPdfExportAsset> {
  const session = createExportSession(doc, signal)
  try {
    return await session.exportPdfVector(pageId, target)
  } finally {
    session.dispose()
  }
}

export async function exportImage(
  doc: DesignDocument,
  pageId: string,
  format: 'svg' | 'png' | 'jpeg' | 'webp' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic',
  scale = format === 'png' ? 2 : 1,
  colorOutput?: import('./color').ColorOutput,
  signal?: AbortSignal,
  target: ExportTarget = { kind: 'page' },
): Promise<ExportImageAsset> {
  const session = createExportSession(doc, signal)
  try {
    return await session.exportImage(pageId, format, scale, colorOutput, target)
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
  format: 'png' | 'jpeg' | 'webp' | 'pdf' | 'tiff' | 'heic' = 'png',
  pageRegion?: Bounds,
  figmaTarget?: FigmaPngTarget,
) {
  const session = createExportSession(doc, signal)
  try {
    return await session.exportRasterBatch(pageId, scales, target, colorOutput, format, pageRegion, figmaTarget)
  } finally {
    session.dispose()
  }
}
