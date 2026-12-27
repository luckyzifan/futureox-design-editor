import type { CurveCommand, DesignDocument, DesignNode, Matrix, VectorGeometry } from '../model'
import { identity } from '../model'
import { cloneValue } from '../draft'
import { equalValue } from '../document-patch'
import { allParents, worldMatrix, type ParentMap } from '../geometry'
import { duplicateGraph, type Duplication, type GraphCopy } from '../duplicate-graph'
import { remapDuplicatedSliceIncludedLayerIds } from '../slice-export-layers'
import { kernelLayoutReady, kernelScaleGeometry } from '../kernel/picking'
import { unbindNodeProperties } from '../node-bindings'
import { apply, bounds, boxPoints, inverse, multiply, translate, unionBounds } from './affine'
import { assertFreshSelection, assertStructuralParent, indexSelection, SelectionCommandError } from './selection-command'

/** Local command state, never request JSON, identity authority or a replay token. */
export interface DuplicationRepeat {
  roots: readonly string[]
  reference: ReadonlyMap<string, Matrix>
  referenceSizes?: ReadonlyMap<string, { width: number; height: number }>
}
export type DuplicationIntent = { kind: 'default' } | { kind: 'world-offset'; x: number; y: number }
/** Desktop Figma puts a duplicated top-level frame to the right of the source.
 * Help text states that direction and which objects, not the gap:
 * copy/paste (top-level frames), FD4B (top-level frames and sections), and
 * Frames (a frame duplicated inside a section grows that section). The native
 * Figma comparison in #2539 measures 40px from the right edge of the row.
 * Ordinary objects, nested frames, groups, mixed selections, and Sketch layout
 * keep the +10,+10 step. */
export const FIGMA_TOP_LEVEL_FRAME_DUPLICATE_GAP = 40
/** Native Sketch places a duplicated top-level graphic to the right of its
 * source with this gap, keeping its vertical position (#5163). */
export const SKETCH_TOP_LEVEL_GRAPHIC_DUPLICATE_GAP = 50
export function duplicationCanvas(uiMode: string | undefined): 'figma' | 'ordinary' {
  return uiMode === 'sketch' ? 'ordinary' : 'figma'
}
/** Native Sketch copy names reuse the source name with a localized copy suffix:
 * "Panel" -> "Panel Copy", then "Panel Copy 2" on a repeated copy. */
export function sketchCopyName(name: string, suffix: string) {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`^(.*)${escape(suffix)}(?: (\\d+))?$`).exec(name)
  const stem = match ? match[1] : name
  const number = match?.[2] ? Number(match[2]) : 0
  const next = match ? (Number.isSafeInteger(number) && number > 0 ? number + 1 : 2) : 1
  return (next === 1 ? `${stem}${suffix}` : `${stem}${suffix} ${next}`).slice(0, 200)
}
/** Sketch generated default names (Frame, Group, Rectangle, Oval, Graphic and
 * their localized forms) increment from sibling numbers in the immediate parent
 * container (Dublin 2026.1). Custom names keep the backup suffix (#5163). */
const SKETCH_DEFAULT_NAME_STEMS: ReadonlySet<string> = new Set([
  '切片', 'Slice', '画板', '画框', 'Artboard', 'Frame', '图形', 'Graphic', '分区', 'Section',
  '编组', 'Group', '矩形', 'Rectangle', '椭圆', 'Oval', 'Ellipse', '多边形', 'Polygon',
  '星形', 'Star', '直线', 'Line', '矢量', 'Vector', '文字', 'Text',
])
function parseSketchDefaultName(name: string) {
  const match = /^(.+?)(?: ([1-9]\d*))?$/.exec(name)
  if (!match || !SKETCH_DEFAULT_NAME_STEMS.has(match[1])) return
  return { stem: match[1], number: match[2] ? Number(match[2]) : 1 }
}
export function sketchDefaultCopyName(name: string, siblingNames: readonly string[] = []) {
  const parsed = parseSketchDefaultName(name)
  if (!parsed) return
  let maximum = parsed.number
  for (const sibling of siblingNames) {
    const value = parseSketchDefaultName(sibling)
    if (value?.stem === parsed.stem) maximum = Math.max(maximum, value.number)
  }
  const next = maximum + 1
  return Number.isSafeInteger(next) ? `${parsed.stem} ${next}`.slice(0, 200) : undefined
}
export function sketchGraphicCopyName(name: string, suffix: string, siblingNames: readonly string[] = []) {
  return sketchDefaultCopyName(name, siblingNames) ?? sketchCopyName(name, suffix)
}
/** An ordinary non-container, non-component layer. */
function isOrdinaryLayer(node: DesignNode | undefined): boolean {
  if (!node) return false
  if (node.kind === 'frame' || node.kind === 'section' || node.kind === 'group' || node.kind === 'slice') return false
  return !node.instance && !node.component && !node.componentSet && !node.instanceOrigin
}
/** A nested ordinary layer duplicates on its source coordinates in Sketch.
 * Frames, sections, groups, symbols and instances keep the +10,+10 default. */
export function sketchNestedOrdinary(doc: DesignDocument, id: string, parents: ParentMap) {
  const parentId = parents.get(id)
  if (!parentId || !doc.nodes[parentId]) return false
  return isOrdinaryLayer(doc.nodes[id])
}
/** A page-root ordinary layer duplicates in place on its first ⌘D in both
 * Sketch 2026.4.2 and Figma 126.13.5 (#2791). */
export function topLevelOrdinary(doc: DesignDocument, id: string, index: { parents: ParentMap; pageId: string }) {
  return index.parents.get(id) === index.pageId && isOrdinaryLayer(doc.nodes[id])
}
/** A page-root, authored Graphic container (Sketch's graphic-flagged single
 * graphic). Components and instances keep their own duplicate behavior. */
export function topLevelSketchGraphic(doc: DesignDocument, id: string, index: { parents: ParentMap; pageId: string }) {
  const node = doc.nodes[id]
  if (!node || node.kind !== 'frame' || node.graphic !== true || node.instance || node.component || node.componentSet || node.instanceOrigin) return false
  return index.parents.get(id) === index.pageId
}
export interface DuplicationPlan {
  content: GraphCopy
  transforms: Map<string, Matrix>
  sizeRatios?: Map<string, { sx: number; sy: number }>
  pageId: string
  /** Apply Figma sibling numbering and section growth after the default duplicate. */
  figmaDefault: boolean
  /** Sketch keeps a nested ordinary layer on its source coordinates and names
   * the copy with the native suffix. */
  sketchCopies: boolean
  /** Sketch places multi-select sibling copies together as a contiguous batch
   * above the originals (preserving relative order), while Figma interleaves. */
  batchSiblingCopies: boolean
  copySuffix: string
  renameCopies: boolean
  /** Sketch top-level graphic roots that use the generated numeric name sequence. */
  sketchGraphicRoots?: ReadonlySet<string>
}
const reject = (code: string, message: string): never => { throw new SelectionCommandError(code, message) }
/** Explicit MCP axes retain their established world-space meaning, including
 * the missing axis default of 24. No offsets means the shared editor intent. */
export function duplicationIntent(offsetX?: number, offsetY?: number): DuplicationIntent {
  return offsetX === undefined && offsetY === undefined ? { kind: 'default' }
    : { kind: 'world-offset', x: offsetX ?? 24, y: offsetY ?? 24 }
}
function finite(matrix: Matrix) { return matrix.every(Number.isFinite) }
export function supportedRepeatDelta(current: Matrix, reference: Matrix): Matrix | null {
  if (!finite(current) || !finite(reference)) return null
  if (current.every((v, i) => v === reference[i])) return identity()
  if (current.slice(0, 4).every((v, i) => v === reference[i]))
    return translate(current[4] - reference[4], current[5] - reference[5])
  let delta: Matrix
  try { delta = multiply(current, inverse(reference)) } catch { return null }
  const [a, b, c, d] = delta
  const x = a * a + b * b, y = c * c + d * d, dot = a * c + b * d, det = a * d - b * c
  const tolerance = 1e-8 * Math.max(1, x, y)
  // Repeat supports similarity transforms (translation, rotation, scale and
  // mirror) because their columns stay orthogonal. Skew/singular edits reject.
  return finite(delta) && x > 0 && y > 0 && Math.abs(dot) <= tolerance &&
    Math.abs(det) > 1e-12 * Math.sqrt(x * y) ? delta : null
}
const REPEAT_GEOMETRY_FIELDS = new Set([
  'transform', 'width', 'height', 'sizing', 'vectorGeometry', 'network', 'textStyle', 'textRuns', 'fontSize',
  'radii', 'cornerRadius', 'cornerStyle', 'cornerStyles', 'autoCorners', 'smoothing', 'fills', 'strokes',
  'strokeWeights', 'effects', 'layout', 'pathOffset', 'vectorBrush', 'spatial', 'textPath', 'arc', 'points',
  'innerRadius', 'guides', 'constraints',
])
const SECTION_REPEAT_FIELDS = new Set(['width', 'height', 'transform', 'guides'])
function changedNodeKeys(previous: DesignNode, next: DesignNode): string[] {
  const left = previous as unknown as Record<string, unknown>, right = next as unknown as Record<string, unknown>
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]), changed: string[] = []
  for (const key of keys) if (!equalValue(left[key], right[key])) changed.push(key)
  return changed
}
function rigidRotationDelta(delta: Matrix): boolean {
  const [a, b, c, d] = delta, epsilon = 1e-8
  return Math.abs(a * a + b * b - 1) < epsilon && Math.abs(c * c + d * d - 1) < epsilon &&
    Math.abs(a * c + b * d) < epsilon && Math.abs(a * d - b * c - 1) < epsilon
}
function sectionExpansionNode(previous: DesignNode, next: DesignNode): boolean {
  const changed = changedNodeKeys(previous, next)
  if (changed.some(key => key !== 'transform' && key !== 'constraints')) return false
  if (changed.includes('transform')) {
    const before = previous.transform, after = next.transform
    if (!before.slice(0, 4).every((value, index) => value === after[index])) return false
  }
  if (changed.includes('constraints')) {
    const before = previous.constraints, after = next.constraints
    if (!before || !after || before.horizontal !== after.horizontal || before.vertical !== after.vertical) return false
  }
  return true
}
export function repeatMatches(repeat: DuplicationRepeat | null | undefined, ids: readonly string[]): repeat is DuplicationRepeat {
  return !!repeat && ids.length === repeat.roots.length && ids.every(id => repeat.reference.has(id))
}
/** Borrow immutable UI roots. A mutable automation draft needs only a shallow
 * source graph plus the containers/behavior arrays changed by duplicateGraph;
 * do not clone image/font resources or introduce another whole-doc layout. */
export function copyForDuplication(doc: DesignDocument, roots: string[], mutable: boolean, parents: ParentMap): GraphCopy {
  const nodes: Record<string, DesignNode> = {}, stack = [...roots]
  while (stack.length) {
    const id = stack.pop()!, n = doc.nodes[id]
    if (nodes[id]) continue
    nodes[id] = cloneValue(n)
    for (const child of n.children) stack.push(child)
  }
  if (!mutable) return { nodes, roots, document: doc, parents }
  const source = { ...doc, nodes: { ...doc.nodes }, pages: doc.pages.map(p => ({ ...p, children: [...p.children] })) }
  // Parent child-lists are the only existing node fields this primitive edits.
  for (const parent of new Set(roots.map(id => parents.get(id)!))) {
    const n = source.nodes[parent]
    if (n) source.nodes[parent] = { ...n, children: [...n.children] }
  }
  if (doc.prototype) source.prototype = { ...doc.prototype, interactions: { ...doc.prototype.interactions } }
  if (doc.animations) source.animations = doc.animations.map(clip => ({ ...clip, tracks: [...clip.tracks] }))
  if (doc.reviews) source.reviews = [...doc.reviews]
  return { nodes, roots, document: source, parents }
}
export function prepareDuplication(doc: DesignDocument, selected: readonly string[], intent: DuplicationIntent,
  state: { fresh: boolean; singleStep: boolean; mutable: boolean; repeat?: DuplicationRepeat | null; destination?: string; canvas?: 'figma' | 'ordinary'; copySuffix?: string; renameCopies?: boolean; sketchOffset?: boolean }): DuplicationPlan {
  const index = indexSelection(doc, selected)
  for (const id of index.ids) {
    assertStructuralParent(doc, index.parents.get(id)!, index.parents)
    if (doc.nodes[id].instanceOrigin) reject('instance_structure', 'Duplicate the complete instance, not a generated internal node')
  }
  assertFreshSelection(doc, index, state)
  if (state.destination && doc.nodes[state.destination]) {
    const destination = indexSelection(doc, [state.destination], false, index.parents)
    assertStructuralParent(doc, state.destination, index.parents)
    assertFreshSelection(doc, destination, state)
  }
  const repeat = intent.kind === 'default' && repeatMatches(state.repeat, index.ids) ? state.repeat : null
  if (repeat && !state.singleStep) reject('unsupported_duplicate_repeat_batch', 'Implicit duplicate repeat requires one normalized operation, not a multi-operation batch')
  // Bounds run only when every root is a page-level frame/section or a direct
  // child of a non-flow section. A group, shape, nested frame, or mixed
  // selection stops at the first miss and keeps translate(10, 10).
  const rightDuplicate = state.canvas === 'figma' && intent.kind === 'default' && !repeat
    && index.ids.every(id => figmaRightDuplicate(doc, id, index))
  const inPlaceTopLevel = intent.kind === 'default' && !repeat
    && index.ids.every(id => topLevelOrdinary(doc, id, index))
  const figmaDefault = state.canvas === 'figma' && intent.kind === 'default'
  // The Sketch offset preference changes only where a copy lands; it still
  // takes the backup name (#5383). An explicit world offset keeps the source name.
  const sketchCopies = state.canvas === 'ordinary' && (intent.kind === 'default' || state.sketchOffset === true)
  const copySuffix = state.copySuffix ?? '备份'
  const frameShift = rightDuplicate ? figmaDuplicateShift(doc, index) : null
  const sketchGraphicRoots = new Set(sketchCopies
    ? index.ids.filter(id => topLevelSketchGraphic(doc, id, index)) : [])
  const graphicShift = sketchCopies && !repeat && index.ids.length === 1 && sketchGraphicRoots.has(index.ids[0])
    ? sketchGraphicDuplicateShift(doc, index.ids[0], index) : null
  const transforms = new Map<string, Matrix>()
  const sizeRatios = new Map<string, { sx: number; sy: number }>()
  for (const id of index.ids) {
    const delta = intent.kind === 'world-offset' ? translate(intent.x, intent.y) : repeat
      ? supportedRepeatDelta(worldMatrix(doc, id, index.parents), repeat.reference.get(id)!)
      : frameShift !== null ? translate(frameShift, 0)
      : graphicShift !== null ? translate(graphicShift, 0)
      : inPlaceTopLevel || (sketchCopies && sketchNestedOrdinary(doc, id, index.parents)) ? identity()
      : translate(10, 10)
    if (!delta || !finite(delta)) throw new SelectionCommandError('unsupported_duplicate_transform', 'Duplicate repeat supports finite translation, rotation, scale and mirror transforms')
    transforms.set(id, delta)
    if (repeat) {
      const refSize = repeat.referenceSizes?.get(id)
      const current = doc.nodes[id]
      if (refSize && current && refSize.width > 0 && refSize.height > 0 && current.width > 0 && current.height > 0) {
        const sx = current.width / refSize.width
        const sy = current.height / refSize.height
        if (Number.isFinite(sx) && Number.isFinite(sy) && sx > 0 && sy > 0 && (Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9)) {
          sizeRatios.set(id, { sx, sy })
        }
      }
    }
  }
  return { content: copyForDuplication(doc, index.ids, state.mutable, index.parents), transforms,
    ...(sizeRatios.size ? { sizeRatios } : {}), pageId: index.pageId,
    figmaDefault, sketchCopies, batchSiblingCopies: state.canvas === 'ordinary', copySuffix, renameCopies: state.renameCopies !== false,
    ...(sketchGraphicRoots.size ? { sketchGraphicRoots } : {}) }
}
function sketchGraphicDuplicateShift(doc: DesignDocument, id: string, index: { parents: ParentMap; pageId: string }) {
  const n = doc.nodes[id], matrix = worldMatrix(doc, id, index.parents)
  const box = bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(matrix, point)))
  return box.width + SKETCH_TOP_LEVEL_GRAPHIC_DUPLICATE_GAP
}
function figmaDuplicateShift(doc: DesignDocument, index: { ids: string[]; parents: ParentMap; pageId: string }) {
  const box = unionBounds(index.ids.map(id => {
    const n = doc.nodes[id], matrix = worldMatrix(doc, id, index.parents)
    return bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(matrix, point)))
  }))
  const onRow = (node: DesignNode) => {
    const [scaleX, skewY, skewX, scaleY, , y] = node.transform
    return (node.kind === 'frame' || node.kind === 'section') && node.visible && skewY === 0 && skewX === 0 && scaleX > 0 && scaleY > 0 && y === box.y
  }
  let rowWidth = box.width
  // An aligned page row can contain unselected frames to the right.
  if (index.ids.every(id => index.parents.get(id) === index.pageId && onRow(doc.nodes[id]))) {
    const page = doc.pages.find(page => page.id === index.pageId)!
    for (const id of page.children) {
      const frame = doc.nodes[id]
      if (onRow(frame)) rowWidth = Math.max(rowWidth, frame.transform[4] + frame.width * frame.transform[0] - box.x)
    }
  }
  return rowWidth + FIGMA_TOP_LEVEL_FRAME_DUPLICATE_GAP
}
function activeFlow(node: DesignNode | undefined) {
  return !!node?.layout && node.layout.mode !== 'none'
}
/** Page children, and direct children of a section that is not auto-layout. */
function figmaRightDuplicate(doc: DesignDocument, id: string, index: { parents: ParentMap; pageId: string }) {
  const node = doc.nodes[id]
  if (!node || (node.kind !== 'frame' && node.kind !== 'section')) return false
  const parentId = index.parents.get(id)
  if (!parentId || activeFlow(doc.nodes[parentId])) return false
  return parentId === index.pageId || doc.nodes[parentId]?.kind === 'section'
}
function localBox(node: DesignNode) {
  return bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(node.transform, point)))
}
const COORDINATE_LIMIT = 1e7

function scaleVectorGeometry(geometry: VectorGeometry, sx: number, sy: number): VectorGeometry {
  if (kernelLayoutReady()) return kernelScaleGeometry(geometry, sx, sy)
  const clampCoord = (value: number, factor: number) => {
    const scaled = value * factor
    if (Number.isFinite(scaled) && Math.abs(scaled) <= COORDINATE_LIMIT) return scaled
    return Math.max(-COORDINATE_LIMIT, Math.min(COORDINATE_LIMIT, scaled))
  }
  const scaleCmd = (command: CurveCommand): CurveCommand => {
    if (command === 'close') return 'close'
    if ('move' in command) return { move: [clampCoord(command.move[0], sx), clampCoord(command.move[1], sy)] }
    if ('line' in command) return { line: [clampCoord(command.line[0], sx), clampCoord(command.line[1], sy)] }
    if ('quad' in command) {
      const [x1, y1, x2, y2] = command.quad
      return { quad: [clampCoord(x1, sx), clampCoord(y1, sy), clampCoord(x2, sx), clampCoord(y2, sy)] }
    }
    const [x1, y1, x2, y2, x3, y3] = command.cubic
    return {
      cubic: [
        clampCoord(x1, sx), clampCoord(y1, sy),
        clampCoord(x2, sx), clampCoord(y2, sy),
        clampCoord(x3, sx), clampCoord(y3, sy),
      ],
    }
  }
  const scaleFactor = (value: number, factor: number) => {
    const scaled = value * factor
    if (Number.isFinite(scaled) && scaled > 0) return scaled
    return scaled === 0 || Number.isNaN(scaled) ? Number.MIN_VALUE : Number.MAX_VALUE
  }
  return {
    ...geometry,
    fill: geometry.fill.map(scaleCmd),
    ...(geometry.stroke ? { stroke: geometry.stroke.map(scaleCmd) } : {}),
    ...(geometry.cornerSource
      ? {
          cornerSource: {
            ...cloneValue(geometry.cornerSource),
            scale: [
              scaleFactor(geometry.cornerSource.scale[0], sx),
              scaleFactor(geometry.cornerSource.scale[1], sy),
            ],
          },
        }
      : {}),
  }
}

/** Grow a section to the listed direct children. No padding. Existing siblings
 * keep their world position when the section origin has to move. */
function expandSection(doc: DesignDocument, sectionId: string, childIds: readonly string[]): boolean {
  const section = doc.nodes[sectionId]
  if (!section || section.kind !== 'section' || !childIds.length) return false
  let minX = 0, minY = 0, maxX = section.width, maxY = section.height
  for (const id of childIds) {
    const child = doc.nodes[id]
    if (!child) continue
    const box = localBox(child)
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
    maxX = Math.max(maxX, box.x + box.width)
    maxY = Math.max(maxY, box.y + box.height)
  }
  if (minX === 0 && minY === 0 && maxX === section.width && maxY === section.height) return false
  if (minX !== 0 || minY !== 0) {
    section.transform = multiply(section.transform, translate(minX, minY))
    for (const id of section.children) {
      const child = doc.nodes[id]
      if (!child) continue
      child.transform[4] -= minX
      child.transform[5] -= minY
    }
    if (section.guides) section.guides = section.guides.map(guide => ({
      ...guide, position: guide.position - (guide.axis === 'x' ? minX : minY),
    }))
  }
  const nextWidth = maxX - minX
  const nextHeight = maxY - minY
  const unbind: string[] = []
  if (nextWidth !== section.width) unbind.push('width')
  if (nextHeight !== section.height) unbind.push('height')
  section.width = nextWidth
  section.height = nextHeight
  if (unbind.length) unbindNodeProperties(section, unbind)
  for (const id of section.children) {
    const child = doc.nodes[id]
    if (child?.constraints) child.constraints = { ...child.constraints, referenceWidth: section.width, referenceHeight: section.height }
  }
  return true
}
function fittingSection(doc: DesignDocument, id: string | undefined) {
  const section = id ? doc.nodes[id] : undefined
  return !!section && section.kind === 'section' && !activeFlow(section)
}
/** After a Figma duplicate, keep each ancestor section around the new frame
 * or section. Deeper sections grow before their parents see the new box. */
function accommodateFigmaDuplicateSections(doc: DesignDocument, created: Duplication, sourceParents: ParentMap) {
  const pending = new Map<string, string[]>()
  const queued = new Set<string>()
  const enqueue = (sectionId: string | undefined, childId: string) => {
    if (!fittingSection(doc, sectionId) || !sectionId) return
    const list = pending.get(sectionId)
    if (list) { if (!list.includes(childId)) list.push(childId) }
    else pending.set(sectionId, [childId])
    queued.add(sectionId)
  }
  const depth = (id: string) => {
    let count = 0, at: string | undefined = id
    const seen = new Set<string>()
    while (at && !seen.has(at)) { seen.add(at); count += 1; at = sourceParents.get(at) }
    return count
  }
  created.roots.forEach((root, index) => {
    const node = doc.nodes[root]
    if (!node || (node.kind !== 'frame' && node.kind !== 'section')) return
    enqueue(sourceParents.get(created.sourceRoots[index]), root)
  })
  while (queued.size) {
    let next = '', best = -1
    for (const id of queued) {
      const value = depth(id)
      if (value > best) { best = value; next = id }
    }
    queued.delete(next)
    if (expandSection(doc, next, pending.get(next)!)) enqueue(sourceParents.get(next), next)
  }
}
export function applyDuplication(doc: DesignDocument, plan: DuplicationPlan, behindSource = false, omitInteractions = false): Duplication {
  // duplicateGraph owns the copied nodes and subsequent scaling mutates them.
  // Read source dimensions once before the mutation, for every repeat entry.
  const sourceSizes = new Map(plan.content.roots.map(id => {
    const node = plan.content.nodes[id]
    return [id, { width: node.width, height: node.height }] as const
  }))
  const created = duplicateGraph(doc, plan.content, { transforms: plan.transforms, behindSource, batchSiblingCopies: plan.batchSiblingCopies, numberFigmaCopies: plan.figmaDefault && plan.renameCopies, omitInteractions, ownedNodes: true })
  remapDuplicatedSliceIncludedLayerIds(doc, created.ids)
  created.referenceSizes = new Map(created.roots.flatMap((id, index) => {
    const size = sourceSizes.get(created.sourceRoots[index])
    return size ? [[id, size] as const] : []
  }))
  if (plan.sizeRatios?.size) {
    created.roots.forEach((id, index) => {
      const sourceId = created.sourceRoots[index]
      const ratio = plan.sizeRatios?.get(sourceId)
      const copy = doc.nodes[id]
      if (!ratio || !copy) return
      const nextW = Math.max(0.01, Math.min(1e7, copy.width * ratio.sx))
      const nextH = Math.max(0.01, Math.min(1e7, copy.height * ratio.sy))
      const actualSx = copy.width > 0 ? nextW / copy.width : 1
      const actualSy = copy.height > 0 ? nextH / copy.height : 1
      const unbind: string[] = []
      if (nextW !== copy.width) unbind.push('width')
      if (nextH !== copy.height) unbind.push('height')
      copy.width = nextW
      copy.height = nextH
      if (unbind.length) unbindNodeProperties(copy, unbind)
      if (copy.network) {
        const pt = (p: { x: number; y: number }) => ({ x: p.x * actualSx, y: p.y * actualSy })
        copy.network = {
          ...copy.network,
          vertices: copy.network.vertices.map(v => ({ ...v, ...pt(v) })),
          edges: copy.network.edges.map(e => ({ ...e, ...(e.c1 ? { c1: pt(e.c1) } : {}), ...(e.c2 ? { c2: pt(e.c2) } : {}) })),
        }
      }
      if (copy.vectorGeometry) {
        copy.vectorGeometry = scaleVectorGeometry(copy.vectorGeometry, actualSx, actualSy)
      }
    })
  }
  if (plan.figmaDefault) accommodateFigmaDuplicateSections(doc, created, allParents(plan.content.document))
  if (plan.sketchCopies) {
    const parents = plan.renameCopies ? allParents(doc) : undefined
    created.roots.forEach((id, index) => {
      const copy = doc.nodes[id], source = doc.nodes[created.sourceRoots[index]]
      if (!copy || !source || !plan.renameCopies || !parents) return
      const parentId = parents.get(id)
      const siblings = parentId
        ? (doc.nodes[parentId]?.children ?? doc.pages.find(page => page.id === parentId)?.children ?? [])
          .map(siblingId => doc.nodes[siblingId]?.name).filter((value): value is string => value !== undefined)
        : []
      copy.name = sketchGraphicCopyName(source.name, plan.copySuffix, siblings)
    })
  }
  return created
}
/** Continue a repeat across root resize/scale/mirror and ancestor Section
 * expansion while retaining the prior step. Pure move/rotation edits still
 * advance the step, and topology/behavior or unrelated edits clear it. */
export function continueDuplication(before: DesignDocument, after: DesignDocument, repeat: DuplicationRepeat): DuplicationRepeat | null {
  const roots = new Set(repeat.roots)
  if (Object.keys(before).length !== Object.keys(after).length || Object.keys(before.nodes).length !== Object.keys(after.nodes).length) return null
  for (const key of Object.keys(before) as (keyof DesignDocument)[]) if (key !== 'nodes' && before[key] !== after[key] && !equalValue(before[key], after[key])) return null
  const beforeParents = allParents(before), afterParents = allParents(after)
  for (const [id, previous] of Object.entries(before.nodes)) {
    const next = after.nodes[id]
    if (!next) return null
    if (beforeParents.get(id) !== afterParents.get(id)) return null
    if (next === previous) continue
  }
  const currentSteps = new Map<string, Matrix>()
  for (const id of repeat.roots) {
    const reference = repeat.reference.get(id)
    if (!reference || !before.nodes[id]) return null
    const step = supportedRepeatDelta(worldMatrix(before, id, beforeParents), reference)
    if (!step) return null
    currentSteps.set(id, step)
  }
  const ancestorSections = new Set<string>()
  for (const id of repeat.roots) {
    for (let at = beforeParents.get(id); at && before.nodes[at]; at = beforeParents.get(at))
      if (before.nodes[at].kind === 'section') ancestorSections.add(at)
  }
  const underAny = (parents: ParentMap, id: string, owners: ReadonlySet<string>): boolean => {
    for (let at = parents.get(id); at && before.nodes[at]; at = parents.get(at)) if (owners.has(at)) return true
    return false
  }
  const referenceSizes = new Map<string, { width: number; height: number }>()
  for (const id of repeat.roots) {
    const existingSize = repeat.referenceSizes?.get(id)
    const prev = before.nodes[id]
    if (existingSize) referenceSizes.set(id, { ...existingSize })
    else if (prev) referenceSizes.set(id, { width: prev.width, height: prev.height })
  }
  let preserveAll = false, rootGeometryChanged = false, descendantChanged = false
  for (const [id, previous] of Object.entries(before.nodes)) {
    const next = after.nodes[id]
    if (!next || next === previous) continue
    const changed = changedNodeKeys(previous, next)
    if (roots.has(id)) {
      if (changed.some(key => !REPEAT_GEOMETRY_FIELDS.has(key))) return null
      const sizeChanged = changed.some(key => key !== 'transform')
      const beforeWorld = worldMatrix(before, id, beforeParents)
      const afterWorld = worldMatrix(after, id, afterParents)
      const worldChanged = !afterWorld.every((value, index) => value === beforeWorld[index])
      if (worldChanged) {
        const editDelta = supportedRepeatDelta(afterWorld, beforeWorld)
        if (!editDelta || !supportedRepeatDelta(afterWorld, repeat.reference.get(id)!)) return null
        if (!rigidRotationDelta(editDelta)) rootGeometryChanged = true
      }
      if (sizeChanged) rootGeometryChanged = true
      continue
    }
    if (ancestorSections.has(id)) {
      if (changed.some(key => !SECTION_REPEAT_FIELDS.has(key))) return null
      preserveAll = true
      continue
    }
    const sectionExpansion = underAny(beforeParents, id, ancestorSections)
    if (sectionExpansion) {
      if (!sectionExpansionNode(previous, next)) return null
      preserveAll = true
      continue
    }
    if (underAny(beforeParents, id, roots)) {
      if (changed.some(key => !REPEAT_GEOMETRY_FIELDS.has(key))) return null
      if (changed.includes('transform')) {
        const before = previous.transform, after = next.transform
        if (!before.slice(0, 4).every((value, index) => value === after[index])) return null
      }
      descendantChanged = true
      continue
    }
    return null
  }
  if (descendantChanged && !rootGeometryChanged) return null
  const reference = new Map<string, Matrix>()
  for (const id of repeat.roots) {
    const existing = repeat.reference.get(id)
    const step = currentSteps.get(id)
    if (!existing || !step) return null
    const beforeWorld = worldMatrix(before, id, beforeParents)
    const afterWorld = worldMatrix(after, id, afterParents)
    const worldChanged = !afterWorld.every((value, index) => value === beforeWorld[index])
    if (preserveAll && worldChanged) {
      let inverseStep: Matrix
      try { inverseStep = inverse(step) } catch { return null }
      const rebased = multiply(inverseStep, afterWorld)
      if (!finite(rebased)) return null
      reference.set(id, rebased)
    } else reference.set(id, existing)
  }
  return { roots: [...repeat.roots], reference, referenceSizes }
}
