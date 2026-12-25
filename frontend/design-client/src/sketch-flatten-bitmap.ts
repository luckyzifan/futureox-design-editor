import { pageOfNode } from './canvas-navigation'
import { remapPasteReplacePrototypeTarget } from './clipboard-semantics'
import { cloneValue } from './draft'
import { editableNetwork } from './editable-network'
import type { Editor } from './engine'
import { apply, bounds, inverse, multiply, worldMatrix } from './geometry'
import { rotatedFrameViewport, sketchTrimsExport } from './export-metadata'
import { interfacePreference } from './interface-preference'
import { activateDocumentFonts, kernelTextLayout } from './kernel/picking'
import { container, node, paint, type DesignDocument, type DesignNode, type Matrix, type Network, type Point } from './model'
import { pathNetwork } from './path-network'
import { sketchLayerPreference } from './sketch-layer-preference'
import { isSketchHotspot } from './sketch-hotspot'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { bytesToDataUrl, readBlobBytes } from './shared/encoding'
import { strokeHasInk } from './stroke-ink'
import { deleteStyleRefFields, unbindNodePropertiesWhere } from './node-bindings'
import { clearPrimitiveVectorProperties } from './vector-geometry-bindings'

function hasLockedAncestorOrSelf(editor: Editor): boolean {
  const { doc, selection } = editor.state
  const parents = editor.parentMap(doc)
  for (const selected of selection) {
    let id: string | undefined = selected
    while (id && doc.nodes[id]) {
      if (doc.nodes[id].locked) return true
      id = parents.get(id)
    }
  }
  return false
}

/** Flatten removes the whole selected subtree, so a nested lock or component
 * master must reject the operation before any raster work or history write. */
function subtreeHasProtectedLayer(doc: DesignDocument, id: string): boolean {
  const stack = [id]
  const seen = new Set<string>()
  while (stack.length) {
    const currentId = stack.pop()!
    if (seen.has(currentId)) continue
    seen.add(currentId)
    const current = doc.nodes[currentId]
    if (!current) continue
    if (current.locked || current.component || current.componentSet) return true
    for (const child of current.children) stack.push(child)
  }
  return false
}

function activeSketchMask(node: DesignNode): boolean {
  return node.mask && (node.maskType === 'shape' || node.visible || !!node.sketchFade?.enabled)
}

/** A replacement bitmap can preserve an incoming mask only when the selected
 * siblings occupy one chain state. Mixed mask starts/breaks or removing a mask
 * that still clips unselected siblings would silently change the page. */
function flattenMaskChainPlan(doc: DesignDocument, siblings: readonly string[], ordered: readonly string[]): { breakChain: boolean } | null {
  if (!ordered.length) return null
  const selected = new Set(ordered)
  const slot = siblings.indexOf(ordered[0])
  if (slot < 0 || ordered.some(id => !siblings.includes(id))) return null
  let openBefore = false
  for (let index = 0; index < slot; index++) {
    const sibling = doc.nodes[siblings[index]]
    if (!sibling) continue
    if (sibling.maskChain === 'break') openBefore = false
    if (activeSketchMask(sibling)) openBefore = true
  }
  const first = doc.nodes[ordered[0]]
  if (!first) return null
  const lastSlot = siblings.indexOf(ordered[ordered.length - 1])
  for (let index = slot + 1; index < lastSlot; index++) {
    const siblingId = siblings[index]
    if (selected.has(siblingId)) continue
    const sibling = doc.nodes[siblingId]
    if (sibling && (activeSketchMask(sibling) || sibling.maskChain === 'break')) return null
  }
  const breaks = ordered.filter(id => doc.nodes[id]?.maskChain === 'break')
  if (breaks.some(id => id !== ordered[0])) return null
  for (const id of ordered) {
    const layer = doc.nodes[id]
    if (!layer?.mask) continue
    const at = siblings.indexOf(id)
    for (let index = at + 1; index < siblings.length; index++) {
      if (!selected.has(siblings[index])) return null
    }
  }
  return { breakChain: first.mask ? openBefore : breaks.length > 0 }
}

/** Sketch Layer > Flatten Selection to Bitmap: rasterizes 1..64 unlocked,
 * visible sibling layers on the active page into a single bitmap image layer. */
export function canFlattenSelectionToBitmap(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || hasLockedAncestorOrSelf(editor)) return false
  const ids = editor.topSelection()
  if (!ids.length || ids.length > 64) return false
  const { doc, page } = editor.state
  const parents = editor.parentMap(doc)
  const parentId = parents.get(ids[0])
  if (!parentId || ids.some(id => parents.get(id) !== parentId)) return false
  const parent = doc.nodes[parentId]
  if (parent && (parent.locked || parent.booleanOperation || parent.component || parent.componentSet || parent.instance || parent.instanceOrigin)) return false
  const siblings = doc.nodes[parentId]?.children ?? doc.pages.find(item => item.id === page)?.children
  if (!siblings) return false
  const ordered = [...ids].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b))
  if (!flattenMaskChainPlan(doc, siblings, ordered)) return false
  return ids.every(id => {
    const layer = doc.nodes[id]
    return !!layer && layer.visible && layer.kind !== 'slice' &&
      !layer.component && !layer.componentSet && !layer.instanceOrigin &&
      !isSketchHotspot(doc, layer) &&
      !subtreeHasProtectedLayer(doc, id) &&
      pageOfNode(doc, id, parents) === page
  })
}

async function blobToPngDataUrl(blob: Blob): Promise<string> {
  if (blob.size > 24 * 1024 * 1024) throw new Error('位图尺寸超过上限，请使用导出功能')
  return bytesToDataUrl(await readBlobBytes(blob), 'image/png')
}

/** Exporting normally trims transparent margins when that Sketch layer option
 * is set. Flatten maps the whole returned raster onto one box, so trimming
 * here would stretch the retained pixels into the old bounds. */
function withoutSketchExportTrim(doc: DesignDocument, id: string): DesignDocument {
  const layer = doc.nodes[id]
  if (!layer) return doc
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  const entry = metadata?.[id]
  const hasNodeTrim = layer.bindings?.sketchTrimTransparentPixels === 'true'
  const hasMetadataTrim = entry?.bindings?.sketchTrimTransparentPixels === 'true'
  if (!hasNodeTrim && !hasMetadataTrim) return doc
  const nodes = { ...doc.nodes }
  if (hasNodeTrim) {
    const bindings = { ...layer.bindings }
    delete bindings.sketchTrimTransparentPixels
    const next = { ...layer }
    if (Object.keys(bindings).length) next.bindings = bindings
    else delete next.bindings
    nodes[id] = next
  }
  let designSystem = doc.designSystem
  if (hasMetadataTrim && designSystem && metadata && entry) {
    const bindings = { ...entry.bindings }
    delete bindings.sketchTrimTransparentPixels
    const nextEntry = { ...entry }
    if (Object.keys(bindings).length) nextEntry.bindings = bindings
    else delete nextEntry.bindings
    const nodeMetadata = { ...metadata }
    if (Object.keys(nextEntry).length) nodeMetadata[id] = nextEntry
    else delete nodeMetadata[id]
    designSystem = {
      ...designSystem,
      sketchContainers: { ...designSystem.sketchContainers, nodeMetadata },
    }
  }
  return { ...doc, nodes, ...(designSystem ? { designSystem } : {}) }
}

const FLATTEN_MESSAGES = {
  en: { bitmap: 'Bitmap', sketchLabel: 'Flatten Selection to Bitmap', figmaLabel: 'Rasterize Selection' },
  'zh-CN': { bitmap: '位图', sketchLabel: '拼合选中图像', figmaLabel: '光栅化所选内容' },
} as const

function projectExportAxesForFlatten(doc: DesignDocument, pageId: string, transform: Matrix): DesignDocument {
  const matrix = inverse(transform)
  const targetPage = doc.pages.find(item => item.id === pageId)
  if (!targetPage) return doc
  const nodes = { ...doc.nodes }
  for (const id of targetPage.children) {
    const root = nodes[id]
    if (root) nodes[id] = { ...root, transform: multiply(matrix, root.transform) }
  }
  return { ...doc, nodes }
}

function prepareSingleFlattenExportDoc(doc: DesignDocument, single: DesignNode): DesignDocument {
  let next = sketchTrimsExport(doc, single) ? withoutSketchExportTrim(doc, single.id) : doc
  if (single.blend && single.blend !== 'normal' && single.blend !== 'pass-through') {
    const current = next.nodes[single.id]
    if (current) {
      next = {
        ...next,
        nodes: { ...next.nodes, [single.id]: { ...current, blend: 'normal' } },
      }
    }
  }
  return next
}

function adaptFlattenedKeyframe(
  kf: NonNullable<DesignDocument['animations']>[number]['tracks'][number]['keyframes'][number],
  single: DesignNode,
  bitmap: DesignNode,
) {
  kf.value.kind = 'rectangle'
  delete kf.value.arc
  delete kf.value.cornerRadius
  delete kf.value.network
  delete kf.value.vectorGeometry
  delete kf.value.layoutGap
  kf.value.fills = cloneValue(bitmap.fills)
  kf.value.strokes = []
  kf.value.effects = []
  kf.value.radii = [0, 0, 0, 0]
  kf.value.smoothing = 0
  if (single.width > 0 && bitmap.width !== single.width) {
    kf.value.width = Math.max(0.01, kf.value.width * (bitmap.width / single.width))
  }
  if (single.height > 0 && bitmap.height !== single.height) {
    kf.value.height = Math.max(0.01, kf.value.height * (bitmap.height / single.height))
  }
}

function migrateSingleFlattenedNodeReferences(
  draft: DesignDocument,
  before: DesignDocument,
  single: DesignNode,
  bitmap: DesignNode,
  worldPlacement: Matrix,
  parents: ReadonlyMap<string, string>,
) {
  const oldId = single.id
  const newId = bitmap.id
  if (draft.prototype?.interactions[oldId]) {
    draft.prototype.interactions[newId] = cloneValue(draft.prototype.interactions[oldId])
    delete draft.prototype.interactions[oldId]
  }
  remapPasteReplacePrototypeTarget(draft, oldId, newId)
  for (const clip of draft.animations ?? []) {
    if (clip.tracks.some(track => track.nodeId === newId)) continue
    for (const track of clip.tracks) {
      if (track.nodeId !== oldId) continue
      track.nodeId = newId
      for (const kf of track.keyframes) adaptFlattenedKeyframe(kf, single, bitmap)
      for (const kf of track.authoredKeyframes ?? []) adaptFlattenedKeyframe(kf, single, bitmap)
      if (track.properties) {
        delete track.properties.fills
        delete track.properties.strokes
        delete track.properties.effects
        delete track.properties.radii
        if (!Object.keys(track.properties).length) delete track.properties
      }
    }
  }
  for (const candidate of Object.values(draft.nodes)) {
    if (candidate.id === oldId || candidate.id === newId) continue
    if (candidate.connector) {
      if (candidate.connector.from.nodeId === oldId) candidate.connector.from.nodeId = newId
      if (candidate.connector.to.nodeId === oldId) candidate.connector.to.nodeId = newId
    }
    for (const fill of candidate.fills) {
      if (fill.kind === 'pattern' && fill.sourceNodeId === oldId) fill.sourceNodeId = newId
    }
    for (const stroke of candidate.strokes) {
      if (stroke.paint.kind === 'pattern' && stroke.paint.sourceNodeId === oldId) stroke.paint.sourceNodeId = newId
    }
  }
  if (draft.reviews?.length) {
    const singleWorld = worldMatrix(before, oldId, parents)
    const invBitmapWorld = inverse(worldPlacement)
    for (const review of draft.reviews) {
      if (review.nodeId !== oldId) continue
      review.nodeId = newId
      const mapped = apply(invBitmapWorld, apply(singleWorld, review.position))
      if (Number.isFinite(mapped.x) && Number.isFinite(mapped.y)) {
        review.position = mapped
      }
    }
  }
}

export async function flattenSelectionToBitmap(editor: Editor): Promise<boolean> {
  if (!canFlattenSelectionToBitmap(editor)) return false
  const uiMode = interfacePreference.getSnapshot().uiMode
  const scale = uiMode === 'sketch' ? sketchLayerPreference.getSnapshot().flattenBitmapScale : 1
  const before = editor.state.doc
  const epoch = editor.sessionGeneration
  const version = editor.state.version
  const page = editor.state.page
  const selectionKey = editor.state.selection.join('\n')
  const parents = editor.parentMap(before)
  const ids = editor.topSelection()
  const parentId = parents.get(ids[0])!
  const siblings = before.nodes[parentId]?.children ?? before.pages.find(item => item.id === page)?.children
  if (!siblings) return false
  const ordered = [...ids].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b))
  const maskPlan = flattenMaskChainPlan(before, siblings, ordered)
  if (!maskPlan) return false
  const current = () =>
    editor.state.doc === before &&
    interfacePreference.getSnapshot().uiMode === uiMode &&
    editor.sessionGeneration === epoch &&
    editor.state.version === version &&
    editor.state.page === page &&
    editor.state.selection.join('\n') === selectionKey &&
    !editor.state.busy &&
    !editor.interactionActive

  const { exportImage, rasterExportBounds } = await import('./export')
  if (!current()) return false
  const single = ordered.length === 1 ? before.nodes[ordered[0]] : undefined
  // A rotated/flipped frame exports in its own axes via exportAxes/projectExportAxes;
  // omit target.bounds so exportImage projects the frame instead of clipping world (0,0).
  const axes = single?.kind === 'frame'
    ? rotatedFrameViewport(single, worldMatrix(before, single.id, parents))
    : undefined
  const target = { kind: 'selection' as const, nodeIds: ordered }
  const colorOutput = before.colorManagement
    ? { space: before.colorManagement.documentSpace, toneMap: 'none' as const }
    : undefined
  const rasterDoc = single ? prepareSingleFlattenExportDoc(before, single) : before
  const measuredDoc = axes ? projectExportAxesForFlatten(rasterDoc, page, axes.transform) : rasterDoc
  const box = rasterExportBounds(measuredDoc, page, target, 'png', undefined, scale)
  const asset = await exportImage(rasterDoc, page, 'png', scale, colorOutput, undefined, target)
  const image = await blobToPngDataUrl(asset.blob)
  if (!current()) return false

  const locale = interfacePreference.getSnapshot().locale
  const messages = FLATTEN_MESSAGES[locale]
  const bitmap = node('rectangle', 0, 0, Math.max(1, box.width), Math.max(1, box.height))
  bitmap.name = single ? single.name : messages.bitmap
  bitmap.fills = [{ ...paint('#ffffff'), kind: 'image', image, fit: 'stretch' }]
  bitmap.strokes = []
  if (single) {
    if (single.sizing) {
      const nextSizing = cloneValue(single.sizing)
      if (nextSizing.width === 'hug') { nextSizing.width = 'fixed'; delete nextSizing.widthRatio }
      if (nextSizing.height === 'hug') { nextSizing.height = 'fixed'; delete nextSizing.heightRatio }
      bitmap.sizing = nextSizing
    }
    if (single.constraints) bitmap.constraints = cloneValue(single.constraints)
    if (single.blend && single.blend !== 'pass-through') bitmap.blend = single.blend
    if (single.exportSettings?.length) bitmap.exportSettings = cloneValue(single.exportSettings)
  }
  const parentMatrix: Matrix = parentId === page
    ? [1, 0, 0, 1, 0, 0]
    : worldMatrix(before, parentId, parents)
  const worldPlacement: Matrix = axes
    ? multiply(axes.transform, [1, 0, 0, 1, box.x, box.y])
    : [1, 0, 0, 1, box.x, box.y]
  bitmap.transform = multiply(inverse(parentMatrix), worldPlacement)

  const changeLabel = uiMode === 'sketch' ? messages.sketchLabel : messages.figmaLabel
  const result = editor.change(changeLabel, draft => {
    const list = draft.nodes[parentId]?.children ?? draft.pages.find(item => item.id === page)?.children
    if (!list) return
    const slot = Math.min(...ordered.map(id => list.indexOf(id)).filter(index => index >= 0))
    const removedIds: string[] = []
    const collectSubtree = (id: string) => {
      const targetNode = draft.nodes[id]
      if (!targetNode) return
      for (const child of targetNode.children) collectSubtree(child)
      removedIds.push(id)
    }
    draft.nodes[bitmap.id] = bitmap
    if (uiMode === 'sketch') setSketchNodeBinding(draft, draft.nodes[bitmap.id], 'sketchSourceBitmap', 'true')
    if (maskPlan.breakChain) draft.nodes[bitmap.id].maskChain = 'break'
    const safeSlot = Number.isFinite(slot) ? slot : list.length
    list.splice(safeSlot, 0, bitmap.id)
    if (single) {
      migrateSingleFlattenedNodeReferences(draft, before, single, draft.nodes[bitmap.id], worldPlacement, parents)
    }
    for (const id of ordered) {
      const at = list.indexOf(id)
      if (at >= 0) list.splice(at, 1)
      collectSubtree(id)
    }
    for (const id of removedIds) {
      delete draft.nodes[id]
      const metadata = draft.designSystem?.sketchContainers?.nodeMetadata as
        Record<string, unknown> | undefined
      if (metadata && id in metadata) delete metadata[id]
    }
  }, [bitmap.id])
  return result.status === 'committed'
}

function rebaseNetwork(network: Network): { network: Network; offset: Point; width: number; height: number } | null {
  const points: Point[] = [
    ...network.vertices,
    ...network.edges.flatMap(edge => [edge.c1, edge.c2].filter((point): point is Point => point !== undefined)),
  ]
  if (!points.length) return null
  const box = bounds(points)
  const shift = (point: Point): Point => ({ x: point.x - box.x, y: point.y - box.y })
  return {
    offset: { x: box.x, y: box.y },
    width: Math.max(0.01, box.width),
    height: Math.max(0.01, box.height),
    network: {
      ...network,
      vertices: network.vertices.map(vertex => ({ ...vertex, ...shift(vertex) })),
      edges: network.edges.map(edge => ({
        ...edge,
        ...(edge.c1 ? { c1: shift(edge.c1) } : {}),
        ...(edge.c2 ? { c2: shift(edge.c2) } : {}),
      })),
    },
  }
}

function canOutlineSingleInSketch(doc: DesignDocument, layer: DesignNode | undefined): boolean {
  if (!layer || layer.kind === 'slice' || layer.instanceOrigin || isSketchHotspot(doc, layer)) return false
  if (container(layer)) {
    if (layer.component || layer.componentSet || layer.instance) return false
    return layer.strokes.some(stroke => strokeHasInk(layer, stroke))
  }
  if (layer.strokes.some(stroke => strokeHasInk(layer, stroke)) && layer.kind !== 'text') return true
  if (layer.kind === 'text') return layer.text.trim().length > 0
  return layer.kind !== 'vector'
}

/** Sketch Layer/Text > Convert to Outlines (⌥⌘O): outlines stroked paths via the
 * geometry kernel, converts text layers to glyph Bezier vectors, and converts
 * primitive shapes to editable Bezier networks. */
export function canSketchConvertToOutlines(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || hasLockedAncestorOrSelf(editor)) return false
  const ids = editor.topSelection()
  if (!ids.length) return false
  const { doc } = editor.state
  const parents = editor.parentMap(doc)
  if (ids.some(id => !parents.get(id))) return false
  const layers = ids.map(id => doc.nodes[id])
  if (layers.some(layer => layer.kind === 'text') && layers.some(container)) return false
  return layers.every(layer => canOutlineSingleInSketch(doc, layer))
}

export type OutlinePlan = { network: Network; width: number; height: number; transform: Matrix; fillColor?: string }

function clearOutlineSource(target: DesignNode) {
  target.text = ''
  delete target.textStyle
  delete target.textRuns
  delete target.textPath
  delete target.board
  delete target.sketchTextStyleOverridden
  if (target.sizing) {
    if (target.sizing.width === 'hug') target.sizing.width = 'fixed'
    if (target.sizing.height === 'hug') target.sizing.height = 'fixed'
    if (target.sizing.minWidth > 0.01) target.sizing.minWidth = 0.01
    if (target.sizing.minHeight > 0.01) target.sizing.minHeight = 0.01
    if (target.sizing.maxWidth < 1e7) target.sizing.maxWidth = 1e7
    if (target.sizing.maxHeight < 1e7) target.sizing.maxHeight = 1e7
  }
  deleteStyleRefFields(target, ['textStyle'])
  unbindNodePropertiesWhere(target, field =>
    field === 'text' ||
    field === 'fontSize' ||
    field === 'width' ||
    field === 'height' ||
    field.startsWith('textStyle.') ||
    field.startsWith('textRuns.') ||
    field.startsWith('sizing.'))
  delete target.vectorGeometry
  clearPrimitiveVectorProperties(target)
}

function applyOutlinePlan(target: DesignNode, plan: OutlinePlan) {
  clearOutlineSource(target)
  target.kind = 'vector'
  target.network = plan.network
  target.width = plan.width
  target.height = plan.height
  target.transform = plan.transform
  if (plan.fillColor !== undefined) {
    target.fills = [paint(plan.fillColor)]
    deleteStyleRefFields(target, ['fills'])
    unbindNodePropertiesWhere(target, field => field.startsWith('fills.'))
  }
}

function textOutlinePlans(layer: DesignNode): OutlinePlan[] {
  if (!layer.text.trim().length) return []
  const layout = kernelTextLayout(layer)
  const spans = layout.spans.filter(span => span.path.trim())
  if (!spans.length) return []
  if (spans.length > 1 && spans.some(span => span.color != null)) {
    // Match the kernel's rich-text span order and coordinate space. Rebase each
    // span to a tight local bounding box so every color vector gets accurate bounds.
    const plans: OutlinePlan[] = []
    for (const span of spans) {
      const rebased = rebaseNetwork(pathNetwork(span.path))
      if (!rebased) continue
      plans.push({
        network: rebased.network,
        width: rebased.width,
        height: rebased.height,
        transform: [1, 0, 0, 1, rebased.offset.x, rebased.offset.y],
        fillColor: span.color ?? undefined,
      })
    }
    return plans
  }
  const rebased = rebaseNetwork(pathNetwork(spans.map(span => span.path).join(' ')))
  return rebased ? [{
    network: rebased.network,
    width: rebased.width,
    height: rebased.height,
    transform: multiply(layer.transform, [1, 0, 0, 1, rebased.offset.x, rebased.offset.y]),
    fillColor: spans[0].color ?? undefined,
  }] : []
}

function outlineGroupChildren(source: DesignNode, plans: OutlinePlan[]): DesignNode[] {
  return plans.map((plan, index) => {
    const child = node('vector')
    child.name = `${source.name} ${index + 1}`
    child.fills = cloneValue(source.fills)
    child.strokes = cloneValue(source.strokes)
    if (source.styleRefs?.fills) child.styleRefs = { fills: source.styleRefs.fills }
    if (source.styleRefs?.strokes) (child.styleRefs ??= {}).strokes = source.styleRefs.strokes
    applyOutlinePlan(child, plan)
    return child
  })
}

export function planTextOutlines(doc: DesignDocument, layers: readonly DesignNode[]): Map<string, OutlinePlan[]> {
  const textLayers = layers.filter(layer => layer.kind === 'text')
  if (!textLayers.length) return new Map()
  activateDocumentFonts(doc)
  const plans = new Map<string, OutlinePlan[]>()
  for (const layer of textLayers) {
    const next = textOutlinePlans(layer)
    if (next.length) plans.set(layer.id, next)
  }
  return plans
}

/** Apply outline plans in place inside the caller's atomic change. */
export function applyTextOutlines(draft: DesignDocument, plansById: ReadonlyMap<string, OutlinePlan[]>): void {
  const groups = new Map<string, DesignNode[]>()
  const groupBounds = new Map<string, { minX: number; minY: number; width: number; height: number }>()
  for (const [id, plans] of plansById) {
    if (plans.length > 1) {
      const source = draft.nodes[id]
      if (!source) continue
      const minX = Math.min(...plans.map(plan => plan.transform[4]))
      const minY = Math.min(...plans.map(plan => plan.transform[5]))
      const maxX = Math.max(...plans.map(plan => plan.transform[4] + plan.width))
      const maxY = Math.max(...plans.map(plan => plan.transform[5] + plan.height))
      const width = Math.max(0.01, maxX - minX), height = Math.max(0.01, maxY - minY)
      const shifted = plans.map(plan => ({
        ...plan,
        transform: [plan.transform[0], plan.transform[1], plan.transform[2], plan.transform[3],
          plan.transform[4] - minX, plan.transform[5] - minY] as Matrix,
      }))
      groups.set(id, outlineGroupChildren(source, shifted))
      groupBounds.set(id, { minX, minY, width, height })
    }
  }
  for (const [id, plans] of plansById) {
    const target = draft.nodes[id]
    if (!target) continue
    const children = groups.get(id)
    if (!children) {
      applyOutlinePlan(target, plans[0])
      continue
    }
    clearOutlineSource(target)
    target.kind = 'group'
    target.fills = []
    target.strokes = []
    const box = groupBounds.get(id)!
    target.width = box.width
    target.height = box.height
    target.transform = multiply(target.transform, [1, 0, 0, 1, box.minX, box.minY])
    deleteStyleRefFields(target, ['fills', 'strokes'])
    unbindNodePropertiesWhere(target, field =>
      field.startsWith('fills.') || field.startsWith('strokes.') || field.startsWith('strokeWeights.'))
    target.children = children.map(child => child.id)
    for (const child of children) draft.nodes[child.id] = child
  }
}

export async function sketchConvertToOutlines(editor: Editor): Promise<void> {
  if (!canSketchConvertToOutlines(editor)) return
  const { doc } = editor.state
  const ids = editor.topSelection()
  const layers = ids.map(id => doc.nodes[id]).filter(Boolean)
  if (layers.some(layer => layer.strokes.some(stroke => strokeHasInk(layer, stroke)))) {
    await editor.geometry('outline', { convertPrimitives: true })
    return
  }
  const converted = planTextOutlines(doc, layers)
  for (const layer of layers) {
    if (layer.kind !== 'text' && layer.kind !== 'vector') {
      converted.set(layer.id, [{
        network: editableNetwork(layer),
        width: layer.width,
        height: layer.height,
        transform: [...layer.transform] as Matrix,
      }])
    }
  }
  if (!converted.size) return
  editor.change('转换为轮廓', draft => {
    applyTextOutlines(draft, converted)
  }, ids, ids)
}
