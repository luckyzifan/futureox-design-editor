import { relatedPoseNodeIds } from './interaction-document-source'
import type { PoseActionToken } from './pose-action-correlation'
import type { InteractionPreviewFailure } from './interaction-preview-recovery'
import { effectsAreKnown } from './render-dependency'
import type { Bounds, DesignDocument, Matrix } from '../model'
import { scene, multiply, inverse, unionBounds, type SceneEntry } from '../geometry'
import type { CanvasCamera } from '../canvas-camera'
import type { RefObject } from 'react'
import type { CanvasSceneBorrow } from '../canvas-scene-snapshots'
import { documentTransitionNodeIds } from '../document-patch'
import { TranslationPreviewPlan } from './translation-preview'
import { MAX_LIVE_SELECTION } from './interaction-limit'

/** Render-only slice of one page-root parent. Indices are into that parent's
 * authored child list. The moving slice is unclipped so a later pointer sample
 * can translate it; the compositor keeps the parent's clip fixed. */
export type SiblingInterval = {
  parent: string
  start: number
  end: number
  paintParent: boolean
  clipChildren: boolean
}
/** Render-only 3-layer painter-order split (`below` / `moving` / `above`) for a
 * single moving node at any clean ancestor depth (or on large pages). */
export type NestedSplit = {
  target: string
  part: 'below' | 'moving' | 'above'
  excludeAbove?: string[]
}
export type InteractionLayer = {
  document: DesignDocument
  roots: string[]
  bounds: Bounds
  moving?: string
  /** World clip that stays with the parent while `moving` translates. */
  clip?: Bounds
  interval?: SiblingInterval
  nestedSplit?: NestedSplit
}
export type InteractionPlan = { document: DesignDocument; pageId: string; ids: string[]; layers: InteractionLayer[]; viewport?: Bounds; parentLinear?: Map<string, number[]>; origin?: Map<string, { parent?: string; matrix: Matrix }>; movingBounds?: Bounds; aboveBackdropExclusions?: Bounds[] }
export type InteractionPoseFeedback = { x: number; y: number; matrix?: Matrix; rotationFromStart?: Matrix; screenMatrix?: Matrix }
export type InteractionInput = { sequence:number; at:number; guides?:readonly import('./gpu/canvas-overlay').CanvasGuide[] }
export type GpuMoveControl = {
  /** Release coordinates are flushed; this is only a preview priority hint. */
  releaseInput?(gesture?:'move'|'rotate'):void
  setReleasingForCommit?(releasing: boolean): void
  prioritizeClippedRelease?(): void
  isActive(): boolean
  /** The committed translation of an isolated board at this exact camera. */
  boardCommit?(document: DesignDocument, pageId: string, camera: import('./clipped-board-drag').BoardViewport): boolean
  /** Private complete-layer authority; structural eligibility alone is not
   * enough to suspend an ordinary viewport repair. */
  blocksCanvasRefinement?(document:DesignDocument,ids:string[],view:CanvasCamera):boolean
  apply(document: DesignDocument, patches: Record<string, Partial<DesignDocument['nodes'][string]>>, trace?: PoseActionToken,
    guides?: InteractionInput['guides'], rotationFromStart?: Matrix): InteractionPoseFeedback | null
  /** Guides are drawn with the sampled pixels, outside the content backbuffer. */
  guidesInSurface?(): boolean
  covers(document: DesignDocument, ids: string[], view: CanvasCamera): boolean
  feedbackPending?(): boolean
  inputSequence?(): number
  previewFailure?(): number
  applyHistoryDocument?(document: DesignDocument): void
  end(document: DesignDocument): void
}
export type InteractionProps = {
  readinessRevision?:number
  figmaBoardPreview?: boolean
  /** Set by the compositor when a certified clipped board hands off to native rendering. */
  clippedBoardHandoff?: boolean
  /** The retained board still owns presentation while an exact release source warms. */
  retainedBoardStandby?: boolean
  /** Optional selection warming yields to the current camera's visible work. */
  navigating?:boolean
  /** Canvas gesture semantics; affine edits must not be rebound to a translation-only owner. */
  gestureKind?: string
  document: DesignDocument; selection: string[]; active: boolean; epoch: number; control: RefObject<GpuMoveControl | null>; onReady: () => void
  /** Optional Canvas-only published geometry. Other callers remain uncached. */
  onPreviewFailed?: (failure: InteractionPreviewFailure) => void
  onPosePresented?: (pose: { sequence: number; offset: InteractionPoseFeedback; latencyMs: number; document: DesignDocument; epoch: number; control?:GpuMoveControl }) => void
  scene?: CanvasSceneBorrow
}

/** Only backdrop reads outside an isolated root propagate damage between
 * boards. Internal background blurs move with their containing board. */
export function pageBackdropPadding(document:DesignDocument,entries:readonly ReturnType<typeof scene>[number][]):number {
  return entries.reduce((sum,entry)=>{
    if(entry.ancestors.some(id=>document.nodes[id]?.blend!=='pass-through'))return sum
    const scale=Math.max(Math.hypot(entry.matrix[0],entry.matrix[1]),Math.hypot(entry.matrix[2],entry.matrix[3]))
    return sum+document.nodes[entry.id].effects.filter(effect=>effect.visible&&['background-blur','glass'].includes(effect.kind))
      .reduce((n,effect)=>{
        // Match the kernel's conservative material support, including glass
        // distortion with zero frost. Radius alone misses refracted neighbours.
        const g=effect.glass
        const bevel=g?Math.max(g.depth,g.bevelSize??1)*(1+(Math.abs(g.refraction)+Math.abs(g.dispersion)*.125)*2):0
        const material=g?(effect.sketchBackdrop?Math.max(bevel,Math.abs(g.refraction)*58.17+Math.abs(g.dispersion)*8):bevel)
          :effect.kind==='glass'?Math.abs(effect.amount)*2:0
        return n+(effect.radius*3+material)*scale
      },0)
  },0)
}

type InteractionPlanOptions = { neutralPageGroup?: boolean; scene?: CanvasSceneBorrow; epoch?: number }

/** One derived structure per renderer, valid only while Canvas still lends the
 * exact immutable publication. Do not retain scene entries or cache mutable
 * standalone callers. Camera changes only clip the stationary intervals. */
export class InteractionLayerPlanner {
  private cached?: { document: DesignDocument; pageId: string; ids: string[];
    borrow: CanvasSceneBorrow; epoch: number; neutral: boolean; plan: InteractionPlan | null }

  clear() { this.cached = undefined }

  plan(document: DesignDocument, pageId: string, ids: readonly string[], viewport?: Bounds, options?: InteractionPlanOptions) {
    const entries = options?.epoch === undefined ? undefined : options.scene?.entriesFor(document, pageId, options.epoch)
    if (!entries) {
      this.clear()
      return planInteractionLayers(document, pageId, ids, viewport, options)
    }
    const cached = this.cached, neutral = !!options?.neutralPageGroup
    if (!cached || cached.document !== document || cached.pageId !== pageId || cached.borrow !== options!.scene ||
        cached.epoch !== options!.epoch || cached.neutral !== neutral || cached.ids.length !== ids.length ||
        cached.ids.some((id, index) => id !== ids[index])) {
      this.cached = { document, pageId, ids: [...ids], borrow: options!.scene!, epoch: options!.epoch!, neutral,
        plan: interactionLayers(document, pageId, ids, options, entries) }
    }
    return clipInteractionLayers(this.cached!.plan, viewport)
  }
}

export function clipInteractionLayers(plan: InteractionPlan | null, viewport?: Bounds): InteractionPlan | null {
  if (!plan) return null
  const layers: InteractionLayer[] = []
  for (const layer of plan.layers) {
    let bounds = layer.bounds
    // Moving content stays whole; only stationary backdrop is viewport bound.
    if (viewport && !layer.moving) {
      const x = Math.max(bounds.x, viewport.x), y = Math.max(bounds.y, viewport.y)
      const right = Math.min(bounds.x + bounds.width, viewport.x + viewport.width)
      const bottom = Math.min(bounds.y + bounds.height, viewport.y + viewport.height)
      if (right <= x || bottom <= y) continue
      bounds = { x, y, width: right - x, height: bottom - y }
    }
    layers.push({ ...layer, bounds })
  }
  return { ...plan, layers, viewport }
}

/** Normal page roots are isolated by the existing kernel compositor. Their
 * children (including internal blur/masks/CSG/layout) therefore remain intact
 * when the entire root is placed elsewhere. Root backdrop reads/pass-through
 * and page masks need dependency rendering and cannot be flattened this way.
 * Stationary intervals preserve ordering for overlapping and multiple roots. */
export function planInteractionLayers(document: DesignDocument, pageId: string, ids: readonly string[], viewport?: Bounds,
  options?: InteractionPlanOptions): InteractionPlan | null {
  const entries = options?.epoch === undefined ? undefined : options.scene?.entriesFor(document, pageId, options.epoch)
  return clipInteractionLayers(interactionLayers(document, pageId, ids, options, entries), viewport)
}

function interactionLayers(document: DesignDocument, pageId: string, ids: readonly string[],
  options: InteractionPlanOptions | undefined, entries: readonly SceneEntry[] | undefined) {
  return buildInteractionLayers(document, pageId, ids, options, entries)
    ?? buildSiblingIntervalLayers(document, pageId, ids, entries)
    ?? buildNestedSplitLayers(document, pageId, ids, entries)
}

function buildInteractionLayers(document: DesignDocument, pageId: string, ids: readonly string[],
  options?: InteractionPlanOptions, publishedEntries?: readonly SceneEntry[]): InteractionPlan | null {
  const page = document.pages.find(page => page.id === pageId)
  if (!page || !ids.length || ids.length > MAX_LIVE_SELECTION || new Set(ids).size !== ids.length) return null
  const selectedIds = new Set(ids), ancestors = new Set<string>(), pageRoots = new Set(page.children)
  const parents = new Map<string, string>()
  // Root selections need no parent table. Nested published selections borrow
  // their existing ancestor chains instead of enumerating every page's nodes.
  if (ids.some(id => !pageRoots.has(id))) {
    if (publishedEntries) {
      for (const entry of publishedEntries) if (selectedIds.has(entry.id)) {
        let child = entry.id
        for (let i = entry.ancestors.length - 1; i >= 0; i--) {
          parents.set(child, entry.ancestors[i]); child = entry.ancestors[i]
        }
      }
    } else for (const n of Object.values(document.nodes)) for (const id of n.children) parents.set(id, n.id)
  }
  for (const id of ids) {
    if (!document.nodes[id]?.visible) return null
    let at=id
    while (!pageRoots.has(at)) {
      const parent=parents.get(at), n=parent ? document.nodes[parent] : undefined
      // A sole, empty normal page group has no outside painter inside its
      // isolation. Split its children into the same independently captured
      // intervals as page roots, only after every child passes independent()
      // below. Painted/clipped/effect/layout groups retain the live compiler.
      const neutralPageGroup=options?.neutralPageGroup&&n?.kind==='group'&&n.blend==='normal'&&
        page.children.length===1&&page.children[0]===n.id
      if (!n || selectedIds.has(n.id) || n.blend!=='pass-through'&&!neutralPageGroup || n.opacity!==1 || n.clip || n.mask ||
          n.fills.some(p=>p.visible) || n.strokes.some(p=>p.visible) || n.effects.some(e=>e.visible) ||
          n.layout || n.sizing || n.constraints || n.booleanOperation || n.instance || n.instanceOrigin || n.component || n.componentSet || n.repeat ||
          Object.keys(n.bindings||{}).length || Object.keys(n.variableModes||{}).length) return null
      ancestors.add(n.id);at=n.id
    }
  }
  const roots: string[]=[]
  let crossesMaskChain = false
  const appendRoots=(ids:readonly string[])=>{ for(const id of ids) {
    const n=document.nodes[id]
    // A hidden Sketch mask still clips its siblings and cannot be omitted
    // from an otherwise independent interaction capture.
    if(n?.mask && (n.maskType==='shape' || n.maskChain)) crossesMaskChain = true
    if(!n?.visible)continue
    if(ancestors.has(id))appendRoots(n.children);else roots.push(id)
  }}
  appendRoots(page.children)
  if (crossesMaskChain || ids.some(id=>!roots.includes(id))) return null
  const independent = (id: string): boolean => {
    const n = document.nodes[id]
    if (!n?.visible) return true
    if (!effectsAreKnown(n.effects) || n.mask || n.effects.some(e => e.visible && ['background-blur', 'glass'].includes(e.kind))) return false
    if (n.blend === 'normal') return true
    return n.blend === 'pass-through' && n.opacity === 1 && !n.clip && !n.effects.some(e => e.visible) &&
      [...n.fills, ...n.strokes.filter(s => s.visible).map(s => s.paint)].every(p => !p.visible || p.blend === 'normal') &&
      n.children.every(independent)
  }
  if (roots.some(id => !independent(id))) return null
  // Camera changes need new capture bounds, not a second layout of Canvas's
  // immutable publication. A revoked/missing borrow retains the uncached path.
  const entries = publishedEntries ?? scene(document, pageId)
  const layers: InteractionLayer[] = [], layerForRoot = new Map<string, number>()
  const append = (children: string[], moving?: string) => {
    if (!children.length) return
    for (const id of children) layerForRoot.set(id, layers.length)
    // Rust applies this render-only scope through its existing COW snapshot.
    // Keep the original object identity so the interaction lane can borrow its
    // acknowledged source, without cloning/serializing the complete node table.
    layers.push({ moving, bounds: { x: 0, y: 0, width: 0, height: 0 }, document, roots: [...children] })
  }
  let stationary: string[] = []
  for (const id of roots) {
    if (selectedIds.has(id)) { append(stationary); stationary = []; append([id], id) }
    else stationary.push(id)
  }
  append(stationary)
  const extents = layers.map(() => ({ x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity, count: 0 }))
  const parentIds = new Set(parents.values()), parentMatrices = new Map<string, number[]>()
  const clipBounds = new Map<string, Bounds>()
  // Check all visible effects, including descendants of isolated roots, while
  // accumulating each entry exactly once in its painter interval. Preserve
  // unionBounds' original padded-edge arithmetic (no repeated pairwise union).
  for (const e of entries) {
    const n = document.nodes[e.id]
    if (!effectsAreKnown(n.effects)) return null
    if (parentIds.has(e.id)) parentMatrices.set(e.id, e.matrix.slice(0, 4))
    let index = layerForRoot.get(e.id)
    if (index === undefined) for (const id of e.ancestors) {
      index = layerForRoot.get(id)
      if (index !== undefined) break
    }
    if (index === undefined) continue
    let box: Bounds | null = paddedEntry(document, e)
    for (const ancId of e.ancestors) {
      const clip = clipBounds.get(ancId)
      if (clip) { box = intersectBounds(box, clip); if (!box) break }
    }
    if (!box) continue
    if (isSimpleClipFrame(n)) clipBounds.set(e.id, box)
    const { x, y, width, height } = box
    const b = extents[index]
    b.x = Math.min(b.x, x, x + width); b.y = Math.min(b.y, y, y + height)
    b.right = Math.max(b.right, x, x + width); b.bottom = Math.max(b.bottom, y, y + height); b.count++
  }
  layers.forEach((layer, index) => {
    const b = extents[index]
    if (b.count) layer.bounds = { x: b.x, y: b.y, width: b.right - b.x, height: b.bottom - b.y }
  })
  const parentLinear = new Map(ids.map(id => [id, parentMatrices.get(parents.get(id) || '') || [1, 0, 0, 1]]))
  return { document, pageId, ids: [...ids], layers, parentLinear }
}

function axisAlignedParent(matrix: Matrix, width: number, height: number): Bounds | null {
  if (matrix[1] !== 0 || matrix[2] !== 0 || !(matrix[0] > 0) || !(matrix[3] > 0) ||
      !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  return { x: matrix[4], y: matrix[5], width: width * matrix[0], height: height * matrix[3] }
}

/** A Sketch-style children[0] opaque rectangular mask covering the entire
 * clipped frame produces alpha === 1 inside parent.clip and is skipped during
 * sibling painting, so its effect is bit-identical to parent.clip alone. */
function redundantFullFrameRectMask(document: DesignDocument, parent: DesignDocument['nodes'][string]): string | undefined {
  if (!parent.clip || parent.radii?.some(radius => radius > 0) || !(parent.width > 0 && parent.height > 0)) return undefined
  const firstId = parent.children[0]
  const mask = firstId ? document.nodes[firstId] : undefined
  if (!mask?.visible || !mask.mask || mask.maskChain || mask.maskType !== 'shape' ||
      mask.kind !== 'rectangle' || mask.children.length > 0 || mask.network || mask.vectorGeometry ||
      mask.booleanOperation || mask.radii?.some(radius => radius > 0) || mask.opacity !== 1 ||
      mask.effects.some(e => e.visible) || hasVisibleParentStroke(mask)) return undefined
  const [sx, b, c, sy, tx, ty] = mask.transform
  if (b !== 0 || c !== 0 || !(sx > 0 && sy > 0) || !(mask.width > 0 && mask.height > 0) ||
      tx > 0 || ty > 0 || tx + mask.width * sx < parent.width || ty + mask.height * sy < parent.height) return undefined
  for (let i = 1; i < parent.children.length; i++) {
    const sibling = document.nodes[parent.children[i]]
    if (sibling?.mask || sibling?.maskChain || sibling?.maskType) return undefined
  }
  return firstId
}

function paintIndependent(document: DesignDocument, id: string, seen = new Set<string>(), allowRedundantRootMask = false): boolean {
  if (seen.has(id) || seen.size > 4096) return false
  seen.add(id)
  const n = document.nodes[id]
  if (!n?.visible) return true
  if (!effectsAreKnown(n.effects) || n.mask ||
      n.effects.some(e => e.visible && (e.kind === 'background-blur' || e.kind === 'glass'))) return false
  const skipMaskId = allowRedundantRootMask && n.blend === 'normal' ? redundantFullFrameRectMask(document, n) : undefined
  if (n.blend === 'normal') return n.children.every(child => child === skipMaskId || paintIndependent(document, child, seen, false))
  return n.blend === 'pass-through' && n.opacity === 1 && !n.clip && !n.effects.some(e => e.visible) &&
    [...n.fills, ...n.strokes.filter(s => s.visible).map(s => s.paint)].every(p => !p.visible || p.blend === 'normal') &&
    n.children.every(child => paintIndependent(document, child, seen, false))
}

function intersectBounds(a: Bounds, b: Bounds): Bounds | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}

function isSimpleClipFrame(node: DesignDocument['nodes'][string] | undefined): boolean {
  return !!node?.clip && (node.kind === 'frame' || node.kind === 'section') &&
    node.width > 0 && node.height > 0 &&
    !node.network && !node.vectorGeometry && !node.booleanOperation && !node.textPath && !node.pathOffset && !node.spatial
}

function paddedEntry(document: DesignDocument, entry: SceneEntry): Bounds {
  const n = document.nodes[entry.id]
  const scale = Math.max(Math.hypot(entry.matrix[0], entry.matrix[1]), Math.hypot(entry.matrix[2], entry.matrix[3]))
  let pad = 0
  if (n) {
    for (const stroke of n.strokes) if (stroke.visible) pad = Math.max(pad, stroke.width * 4)
    for (const effect of n.effects) if (effect.visible) pad = Math.max(pad,
      effect.radius * 3 + Math.abs(effect.spread || 0) + Math.abs(effect.x || 0) + Math.abs(effect.y || 0))
    pad = pad * scale + 2
  } else pad = 2
  return { x: entry.bounds.x - pad, y: entry.bounds.y - pad, width: entry.bounds.width + pad * 2, height: entry.bounds.height + pad * 2 }
}

function hasVisibleParentStroke(node: DesignDocument['nodes'][string]): boolean {
  const hasIndividualWeight = node.strokeWeights?.some(weight => weight > 0) ?? false
  return node.strokes.some(stroke => stroke.visible && stroke.paint.visible && (stroke.width > 0 || hasIndividualWeight))
}

/** Split one child of a simple page-root frame/group into below / moving / above
 * bitmaps. Pointer samples then translate only the moving bitmap, so siblings
 * above and below keep their stacking on every move. */
function buildSiblingIntervalLayers(document: DesignDocument, pageId: string, ids: readonly string[],
  publishedEntries?: readonly SceneEntry[]): InteractionPlan | null {
  const page = document.pages.find(item => item.id === pageId)
  const id = ids.length === 1 ? ids[0] : undefined
  const node = id ? document.nodes[id] : undefined
  if (!page || !id || !node?.visible || page.children.includes(id) || page.children.length > 16) return null
  const parentId = publishedEntries?.find(item => item.id === id)?.parent
    ?? Object.values(document.nodes).find(candidate => candidate.children.includes(id))?.id
  const parent = parentId ? document.nodes[parentId] : undefined
  if (!parentId || !parent || parentId === pageId || !page.children.includes(parentId) ||
      (parent.kind !== 'frame' && parent.kind !== 'group') || parent.opacity !== 1 || parent.blend !== 'normal' ||
      parent.mask || parent.booleanOperation || parent.instance ||
      parent.instanceOrigin || parent.component || parent.componentSet || parent.repeat ||
      parent.spatial || parent.sketchFade ||
      (parent.layout && parent.layout.mode !== 'none') ||
      (parent.clip && parent.radii?.some(radius => radius > 0)) ||
      parent.effects.some(effect => effect.visible) || hasVisibleParentStroke(parent) ||
      Object.keys(parent.bindings || {}).length || Object.keys(parent.variableModes || {}).length) return null
  const index = parent.children.indexOf(id)
  if (index < 0 || parent.children.indexOf(id, index + 1) !== -1) return null
  const redundantMaskId = redundantFullFrameRectMask(document, parent)
  if (id === redundantMaskId) return null
  if (parent.children.filter(child => child !== redundantMaskId && document.nodes[child]?.visible).length < 2) return null
  const entries = publishedEntries ?? scene(document, pageId)
  const entry = entries.find(item => item.id === id)
  const parentEntry = parentId ? entries.find(item => item.id === parentId) : undefined
  if (!entry || !parentEntry || entry.parent !== parentId) return null
  const frame = axisAlignedParent(parentEntry.matrix, parent.width, parent.height)
  if (!frame) return null
  if (parent.children.some(child => child !== redundantMaskId && (document.nodes[child]?.mask || document.nodes[child]?.maskChain || document.nodes[child]?.maskType)) ||
      page.children.some(child => document.nodes[child]?.mask || document.nodes[child]?.maskChain || document.nodes[child]?.maskType)) return null
  if (!page.children.every(child => paintIndependent(document, child, new Set(), true)) || !paintIndependent(document, id)) return null
  const byId = new Map(entries.map(item => [item.id, item]))
  const clipFrame: Bounds = { x: frame.x - 2, y: frame.y - 2, width: frame.width + 4, height: frame.height + 4 }
  const boundsFor = (childIds: readonly string[], includeFrame: boolean, clipToFrame = false) => {
    const childSet = new Set(childIds)
    const subtreeEntries = childSet.size
      ? entries.filter(item => !item.hidden && (childSet.has(item.id) || item.ancestors.some(ancestor => childSet.has(ancestor))))
      : []
    const localClips = new Map<string, Bounds>()
    const boxes: Bounds[] = []
    for (const childEntry of subtreeEntries) {
      let box: Bounds | null = paddedEntry(document, childEntry)
      if (clipToFrame) box = intersectBounds(box, clipFrame)
      if (box) {
        for (const ancId of childEntry.ancestors) {
          const clip = localClips.get(ancId)
          if (clip) { box = intersectBounds(box, clip); if (!box) break }
        }
      }
      if (!box) continue
      if (isSimpleClipFrame(document.nodes[childEntry.id])) localClips.set(childEntry.id, box)
      boxes.push(box)
    }
    if (includeFrame) boxes.push(frame)
    return boxes.length ? unionBounds(boxes) : null
  }
  const interval = (start: number, end: number, paintParent: boolean, clipChildren: boolean, moving?: string, clip?: Bounds): InteractionLayer | null => {
    const roots = parent.children.slice(start, end).filter(child => document.nodes[child]?.visible)
    if (!roots.length && !paintParent) return null
    const bounds = boundsFor(roots, paintParent, !moving && parent.clip && clipChildren)
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null
    return {
      document, roots: roots.length ? roots : [parentId], bounds, ...(moving ? { moving } : {}), ...(clip ? { clip } : {}),
      interval: { parent: parentId, start, end, paintParent, clipChildren },
    }
  }
  // Split sparse stationary sibling intervals (e.g. a top header + bottom
  // footer separated by a large empty middle) into up to 4 contiguous
  // paint-order sub-intervals so empty gaps do not exhaust the Retina pixel
  // budget. Exact paint order and full child coverage are preserved.
  const sparseIntervals = (start: number, end: number, paintParent: boolean, clipChildren: boolean): InteractionLayer[] => {
    const whole = interval(start, end, paintParent, clipChildren)
    if (!whole) return []
    if (paintParent || end - start < 2) return [whole]
    const visibleItems: { index: number; bounds: Bounds }[] = []
    for (let i = start; i < end; i++) {
      const child = parent.children[i]
      if (!document.nodes[child]?.visible) continue
      const b = boundsFor([child], false, parent.clip && clipChildren)
      if (b && b.width > 0 && b.height > 0) visibleItems.push({ index: i, bounds: b })
    }
    if (visibleItems.length < 2) return [whole]
    const area = (b: Bounds) => b.width * b.height
    const runs: { start: number; end: number; bounds: Bounds }[] = [
      { start, end: visibleItems[0].index + 1, bounds: visibleItems[0].bounds },
    ]
    for (let k = 1; k < visibleItems.length; k++) {
      const cur = runs[runs.length - 1]
      const item = visibleItems[k]
      const merged = unionBounds([cur.bounds, item.bounds])
      const waste = area(merged) - (area(cur.bounds) + area(item.bounds))
      if (runs.length < 4 && waste > 200_000 && area(merged) > (area(cur.bounds) + area(item.bounds)) * 1.5) {
        runs.push({ start: item.index, end: item.index + 1, bounds: item.bounds })
      } else {
        cur.end = item.index + 1
        cur.bounds = merged
      }
    }
    if (runs.length < 2) return [whole]
    runs[runs.length - 1].end = end
    const splitArea = runs.reduce((sum, run) => sum + area(run.bounds), 0)
    if (splitArea >= area(whole.bounds) * 0.72) return [whole]
    const result: InteractionLayer[] = []
    for (const run of runs) {
      const layer = interval(run.start, run.end, false, clipChildren)
      if (layer) result.push(layer)
    }
    return result.length ? result : [whole]
  }
  const layers: InteractionLayer[] = []
  const moving = interval(index, index + 1, false, false, id, parent.clip ? frame : undefined)
  if (!moving) return null
  const belowLayers = sparseIntervals(0, index, parent.fills.some(paint => paint.visible && paint.opacity > 0), true)
  const aboveLayers = sparseIntervals(index + 1, parent.children.length, false, true)
  for (const root of page.children) {
    if (!document.nodes[root]?.visible) continue
    if (root === parentId) {
      layers.push(...belowLayers, moving, ...aboveLayers)
      continue
    }
    const rootNode = document.nodes[root]
    const rootEntry = byId.get(root)
    let bounds: Bounds | null
    if (rootEntry && isSimpleClipFrame(rootNode)) {
      bounds = paddedEntry(document, rootEntry)
    } else {
      const descendants = entries.filter(item => !item.hidden && (item.id === root || item.ancestors.includes(root)))
      const rootClips = new Map<string, Bounds>()
      const boxes: Bounds[] = []
      for (const item of descendants.length ? descendants : rootEntry ? [rootEntry] : []) {
        let box: Bounds | null = paddedEntry(document, item)
        for (const ancId of item.ancestors) {
          const clip = rootClips.get(ancId)
          if (clip) { box = intersectBounds(box, clip); if (!box) break }
        }
        if (!box) continue
        if (isSimpleClipFrame(document.nodes[item.id])) rootClips.set(item.id, box)
        boxes.push(box)
      }
      bounds = boxes.length ? unionBounds(boxes) : null
    }
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null
    layers.push({ document, roots: [root], bounds })
  }
  if (!layers.some(layer => layer.moving === id)) return null
  return {
    document, pageId, ids: [id], layers,
    parentLinear: new Map([[id, parentEntry.matrix.slice(0, 4)]]),
    origin: new Map([[id, { parent: parentId, matrix: [...entry.matrix] as Matrix }]]),
  }
}

function hasRoundedClip(node: DesignDocument['nodes'][string]): boolean {
  return node.clip && (
    (node.cornerRadius ?? 0) > 0 ||
    (node.radii?.some(r => r > 0) ?? false) ||
    !!node.cornerStyle ||
    (node.cornerStyles?.some(Boolean) ?? false)
  )
}

/** Isolation-aware paint independence: a `normal` isolated frame/group does not
 * leak internal backdrop blurs or blend modes across its isolation boundary.
 * A `pass-through` group without backdrop-reading effects is also independent
 * whenever every child and fill/stroke is independent (non-backdrop effects
 * such as layer blur or drop shadow, opacity, and clip only affect its own
 * isolated subtree). */
function isolationIndependent(document: DesignDocument, id: string, seen = new Set<string>()): boolean {
  if (seen.has(id) || seen.size > 4096) return false
  seen.add(id)
  const n = document.nodes[id]
  if (!n?.visible) return true
  if (!effectsAreKnown(n.effects) || n.mask ||
      n.effects.some(e => e.visible && (e.kind === 'background-blur' || e.kind === 'glass'))) return false
  if (n.blend === 'normal') return true
  return n.blend === 'pass-through' &&
    [...n.fills, ...n.strokes.filter(s => s.visible).map(s => s.paint)].every(p => !p.visible || p.blend === 'normal') &&
    n.children.every(child => isolationIndependent(document, child, seen))
}

function backdropOnlyAbove(document: DesignDocument, id: string, seen = new Set<string>()): boolean {
  if (seen.has(id) || seen.size > 4096) return false
  seen.add(id)
  const n = document.nodes[id]
  if (!n?.visible) return true
  if (!effectsAreKnown(n.effects) || n.mask) return false
  const hasBackdrop = n.effects.some(e => e.visible && (e.kind === 'background-blur' || e.kind === 'glass'))
  if (n.blend === 'normal') return hasBackdrop
  return n.blend === 'pass-through' &&
    [...n.fills, ...n.strokes.filter(s => s.visible).map(s => s.paint)].every(p => !p.visible || p.blend === 'normal') &&
    (hasBackdrop || n.children.every(child => isolationIndependent(document, child, seen) || backdropOnlyAbove(document, child, seen)))
}

function backdropHaloBounds(document: DesignDocument, entry: SceneEntry): Bounds {
  const base = paddedEntry(document, entry)
  const n = document.nodes[entry.id]
  if (!n) return base
  const scale = Math.max(Math.hypot(entry.matrix[0], entry.matrix[1]), Math.hypot(entry.matrix[2], entry.matrix[3]))
  let readPad = 0
  for (const fx of n.effects) {
    if (!fx.visible || (fx.kind !== 'background-blur' && fx.kind !== 'glass')) continue
    const g = fx.glass
    const material = g ? Math.max(g.depth, g.bevelSize ?? 1) * (1 + (g.refraction + g.dispersion * 0.125) * 2)
      : fx.kind === 'glass' ? Math.abs(fx.amount) * 2 : 0
    readPad = Math.max(readPad, (fx.radius * 3 + material) * scale + 4)
  }
  if (!(readPad > 0)) return base
  const readBox = { x: entry.bounds.x - readPad, y: entry.bounds.y - readPad, width: entry.bounds.width + readPad * 2, height: entry.bounds.height + readPad * 2 }
  return unionBounds([base, readBox])
}

function boundsDisjoint(a: Bounds, b: Bounds): boolean {
  return a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
}

/** General 3-layer (`below` / `moving` / `above`) retained GPU sprite split for
 * deeply nested selections inside multi-child containers and for selections on
 * large pages (`> 16` roots) that exceed per-root interval splitting. */
function buildNestedSplitLayers(document: DesignDocument, pageId: string, ids: readonly string[],
  publishedEntries?: readonly SceneEntry[]): InteractionPlan | null {
  if (import.meta.env?.VITE_DESIGN_NESTED_SPLIT_DRAG === '0') return null
  const page = document.pages.find(item => item.id === pageId)
  const id = ids.length === 1 ? ids[0] : undefined
  const node = id ? document.nodes[id] : undefined
  if (!page || !id || !node?.visible) return null
  const hasMask = (nid: string) => !!document.nodes[nid]?.mask
  // Perform all document-only eligibility checks before computing geometry so
  // ineligible selections never trigger an extra scene() walk.
  if (!isolationIndependent(document, id)) return null
  if (page.children.some(hasMask)) return null
  const pageRoots = new Set(page.children)
  let ancestors: readonly string[]
  if (pageRoots.has(id)) {
    ancestors = []
  } else if (publishedEntries) {
    const entry = publishedEntries.find(item => item.id === id)
    if (!entry || entry.hidden) return null
    ancestors = entry.ancestors
  } else {
    const parents = new Map<string, string>()
    for (const candidate of Object.values(document.nodes)) {
      for (const child of candidate.children) parents.set(child, candidate.id)
    }
    const chainRev: string[] = []
    let cursor = id
    while (!pageRoots.has(cursor)) {
      if (chainRev.length >= 32) return null
      const parent = parents.get(cursor)
      if (!parent) return null
      chainRev.push(parent)
      cursor = parent
    }
    chainRev.reverse()
    ancestors = chainRev
  }
  if (ancestors.length > 32) return null
  // Small single-child nests stay on the existing localized live capture path
  // unless the page has > 16 roots (where per-root splitting is disabled).
  if (ancestors.length > 0) {
    const immediateParent = document.nodes[ancestors[ancestors.length - 1]]
    if (!immediateParent || immediateParent.children.filter(child => document.nodes[child]?.visible).length < 2) return null
  }
  const rootId = ancestors.length ? ancestors[0] : id
  if (!pageRoots.has(rootId)) return null
  const rootIdx = page.children.indexOf(rootId)
  if (rootIdx < 0 || page.children.indexOf(rootId, rootIdx + 1) !== -1) return null
  const childIndices: number[] = []
  for (let i = 0; i < ancestors.length; i++) {
    const anc = document.nodes[ancestors[i]]
    const expectedChild = i + 1 < ancestors.length ? ancestors[i + 1] : id
    if (!anc || !anc.visible || (anc.kind !== 'frame' && anc.kind !== 'group') ||
        anc.opacity !== 1 || (anc.blend !== 'normal' && anc.blend !== 'pass-through') ||
        anc.mask || anc.booleanOperation ||
        anc.repeat || anc.spatial || anc.sketchFade ||
        (anc.layout && anc.layout.mode !== 'none') ||
        anc.effects.some(effect => effect.visible) || hasVisibleParentStroke(anc) || hasRoundedClip(anc)) return null
    const childIdx = anc.children.indexOf(expectedChild)
    if (childIdx < 0 || anc.children.indexOf(expectedChild, childIdx + 1) !== -1) return null
    if (anc.children.some(hasMask)) return null
    childIndices.push(childIdx)
  }
  // Verify isolation independence for the moving node, all roots strictly ABOVE
  // it (and below roots on massive >16-root pages), and siblings along the split
  // chain. Disjoint Above backdrop-blur siblings can be baked into Below via
  // excludeAbove and guarded dynamically against movingBounds.
  const excludedAbove: string[] = []
  const excludedAboveSet = new Set<string>()
  const allowBelowRootEffects = page.children.length <= 16
  for (let i = allowBelowRootEffects ? rootIdx + 1 : 0; i < page.children.length; i++) {
    const root = page.children[i]
    if (root === rootId) continue
    if (isolationIndependent(document, root)) continue
    if (i > rootIdx && backdropOnlyAbove(document, root) && excludedAbove.length < 32 && !excludedAboveSet.has(root)) {
      excludedAbove.push(root); excludedAboveSet.add(root); continue
    }
    return null
  }
  for (let i = 0; i < ancestors.length; i++) {
    const anc = document.nodes[ancestors[i]]!
    const nextInChain = i + 1 < ancestors.length ? ancestors[i + 1] : id
    const allowBelowSiblingEffects = ancestors.length >= 2 || anc.children.length >= 8
    for (let j = allowBelowSiblingEffects ? childIndices[i] + 1 : 0; j < anc.children.length; j++) {
      const sibling = anc.children[j]
      if (sibling === nextInChain) continue
      if (isolationIndependent(document, sibling)) continue
      if (allowBelowSiblingEffects && j > childIndices[i] && backdropOnlyAbove(document, sibling) && excludedAbove.length < 32 && !excludedAboveSet.has(sibling)) {
        excludedAbove.push(sibling); excludedAboveSet.add(sibling); continue
      }
      return null
    }
  }
  const entries = publishedEntries ?? scene(document, pageId)
  const byId = new Map(entries.map(item => [item.id, item]))
  const entry = byId.get(id)
  if (!entry || entry.hidden) return null
  let clip: Bounds | undefined
  for (let i = 0; i < ancestors.length; i++) {
    const ancId = ancestors[i]
    const anc = document.nodes[ancId]!
    const ancEntry = byId.get(ancId)
    if (!ancEntry) return null
    const box = axisAlignedParent(ancEntry.matrix, anc.width, anc.height)
    if (!box) return null
    if (anc.clip) {
      clip = clip ? intersectBounds(clip, box) ?? undefined : box
      if (!clip) return null
    }
  }
  // Single O(N) painter-order scan to compute below / moving / above extents.
  const initBox = () => ({ x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity, count: 0 })
  const addBox = (acc: ReturnType<typeof initBox>, b: Bounds) => {
    if (b.width <= 0 || b.height <= 0) return
    acc.x = Math.min(acc.x, b.x); acc.y = Math.min(acc.y, b.y)
    acc.right = Math.max(acc.right, b.x + b.width); acc.bottom = Math.max(acc.bottom, b.y + b.height)
    acc.count++
  }
  const toBounds = (acc: ReturnType<typeof initBox>): Bounds | null =>
    acc.count > 0 && acc.right > acc.x && acc.bottom > acc.y
      ? { x: acc.x, y: acc.y, width: acc.right - acc.x, height: acc.bottom - acc.y }
      : null
  const belowAcc = initBox(), movingAcc = initBox(), aboveAcc = initBox()
  const ancestorSet = new Set(ancestors)
  const excludedHalos = new Map<string, ReturnType<typeof initBox>>()
  const excludedFirstOrder = new Map<string, number>()
  for (const exclId of excludedAbove) excludedHalos.set(exclId, initBox())
  const aboveItemBoxes: { order: number; box: Bounds }[] = []
  let seenMoving = false
  for (let itemOrder = 0; itemOrder < entries.length; itemOrder++) {
    const item = entries[itemOrder]
    const n = document.nodes[item.id]
    if (n && !effectsAreKnown(n.effects)) return null
    if (item.hidden) continue
    const inMoving = item.id === id || item.ancestors.includes(id)
    if (inMoving) {
      seenMoving = true
      addBox(movingAcc, paddedEntry(document, item))
      continue
    }
    if (ancestorSet.has(item.id)) {
      if (n && n.fills.some(paint => paint.visible && paint.opacity > 0)) {
        addBox(belowAcc, paddedEntry(document, item))
      }
      continue
    }
    if (excludedAboveSet.size) {
      const exclOwner = excludedAboveSet.has(item.id) ? item.id : item.ancestors.find(a => excludedAboveSet.has(a))
      if (exclOwner) {
        if (!excludedFirstOrder.has(exclOwner)) excludedFirstOrder.set(exclOwner, itemOrder)
        const hb = backdropHaloBounds(document, item)
        addBox(belowAcc, hb)
        addBox(excludedHalos.get(exclOwner)!, hb)
        continue
      }
    }
    const box = paddedEntry(document, item)
    if (seenMoving) {
      addBox(aboveAcc, box)
      if (excludedAboveSet.size) aboveItemBoxes.push({ order: itemOrder, box })
    } else {
      addBox(belowAcc, box)
    }
  }
  const movingBounds = toBounds(movingAcc)
  if (!movingBounds) return null
  const aboveBackdropExclusions: Bounds[] = []
  for (const exclId of excludedAbove) {
    const halo = toBounds(excludedHalos.get(exclId)!)
    if (!halo) continue
    if (!boundsDisjoint(halo, movingBounds)) return null
    const exclOrder = excludedFirstOrder.get(exclId) ?? Infinity
    // Moving exclId from Above into Below commutes bit-exactly as long as its
    // backdrop-blur halo is disjoint from Moving and from every Above item
    // painted STRICTLY BEFORE exclId. Above items painted AFTER exclId still
    // composite strictly on top of Below (which contains exclId).
    for (const ab of aboveItemBoxes) {
      if (ab.order < exclOrder && !boundsDisjoint(halo, ab.box)) return null
    }
    aboveBackdropExclusions.push(halo)
  }
  const belowBounds = toBounds(belowAcc)
  const aboveBounds = toBounds(aboveAcc)
  const exclField = excludedAbove.length ? { excludeAbove: excludedAbove } : {}
  const layers: InteractionLayer[] = []
  if (belowBounds) {
    layers.push({ document, roots: [id], bounds: belowBounds, nestedSplit: { target: id, part: 'below', ...exclField } })
  }
  layers.push({
    document, roots: [id], bounds: movingBounds, moving: id,
    ...(clip ? { clip } : {}),
    nestedSplit: { target: id, part: 'moving', ...exclField },
  })
  if (aboveBounds) {
    layers.push({ document, roots: [id], bounds: aboveBounds, nestedSplit: { target: id, part: 'above', ...exclField } })
  }
  const parentEntry = ancestors.length ? byId.get(ancestors[ancestors.length - 1]) : undefined
  return {
    document, pageId, ids: [id], layers,
    parentLinear: new Map([[id, parentEntry ? parentEntry.matrix.slice(0, 4) : [1, 0, 0, 1]]]),
    origin: new Map([[id, { parent: entry.parent, matrix: [...entry.matrix] as Matrix }]]),
    movingBounds,
    ...(aboveBackdropExclusions.length ? { aboveBackdropExclusions } : {}),
  }
}

function sceneMatrix(document: DesignDocument, pageId: string, id: string, entries?: readonly SceneEntry[]) {
  return (entries ?? scene(document, pageId)).find(entry => entry.id === id)?.matrix
}

/** World translation of a sibling-interval or nested-split selection between two
 * documents. A changed scale or rotation keeps the previous picture until the
 * exact capture, instead of stretching the old bitmap. */
export function siblingIntervalShift(plan: InteractionPlan, document: DesignDocument,
  beforeEntries?: readonly SceneEntry[], afterEntries?: readonly SceneEntry[]): Map<string, { x: number; y: number }> | null {
  const ids = plan.layers.flatMap(layer => (layer.interval || layer.nestedSplit) && layer.moving ? [layer.moving] : [])
  if (!ids.length) return null
  const shift = new Map<string, { x: number; y: number }>()
  for (const id of ids) {
    const before = plan.origin?.get(id)?.matrix ?? sceneMatrix(plan.document, plan.pageId, id, beforeEntries)
    const after = sceneMatrix(document, plan.pageId, id, afterEntries)
    if (!before || !after || before.slice(0, 4).some((value, index) => value !== after[index]) ||
        !before.every(Number.isFinite) || !after.every(Number.isFinite)) return null
    shift.set(id, { x: after[4] - before[4], y: after[5] - before[5] })
  }
  return shift
}

/** `null` means no clipping ancestor. `undefined` means a clipping ancestor is
 * rotated, rounded, or missing and cannot be applied as a screen rectangle. */
export function siblingIntervalClip(document: DesignDocument, pageId: string, id: string,
  publishedEntries?: readonly SceneEntry[]): Bounds | null | undefined {
  const entries = publishedEntries ?? scene(document, pageId)
  const entry = entries.find(item => item.id === id)
  if (!entry) return undefined
  if (entry.parent === pageId) return null
  const byId = new Map(entries.map(item => [item.id, item]))
  let clip: Bounds | null = null
  for (const ancId of entry.ancestors) {
    const anc = document.nodes[ancId]
    const ancEntry = byId.get(ancId)
    if (!anc || !ancEntry) return undefined
    if (!anc.clip) continue
    if (hasRoundedClip(anc)) return undefined
    const box = axisAlignedParent(ancEntry.matrix, anc.width, anc.height)
    if (!box) return undefined
    if (!clip) {
      clip = box
    } else {
      const x0 = Math.max(clip.x, box.x)
      const y0 = Math.max(clip.y, box.y)
      const x1 = Math.min(clip.x + clip.width, box.x + box.width)
      const y1 = Math.min(clip.y + clip.height, box.y + box.height)
      clip = { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
    }
  }
  return clip
}

/** Place the moving bitmap just above its new parent's layer, or at the front
 * of the page when it has left its parent/frame. Returns undefined when the old
 * order is still the right one or the new slot is not a single captured root. */
export function siblingIntervalOrder(plan: InteractionPlan, document: DesignDocument,
  publishedEntries?: readonly SceneEntry[]): number[] | undefined {
  const moving = plan.layers.findIndex(layer => (layer.interval || layer.nestedSplit) && layer.moving)
  const layer = moving >= 0 ? plan.layers[moving] : undefined
  const id = layer?.moving
  if ((!layer?.interval && !layer?.nestedSplit) || !id) return
  const entries = publishedEntries ?? scene(document, plan.pageId)
  const next = entries.find(entry => entry.id === id)?.parent
  if (layer.interval) {
    if (!next || next === layer.interval.parent) return
    const order = plan.layers.map((_, index) => index)
    if (next === plan.pageId) {
      order[moving] = plan.layers.length
      return order
    }
    const host = plan.layers.findIndex((item, index) => index !== moving && item.roots.length === 1 && item.roots[0] === next)
    if (host < 0) return
    order[moving] = host + 0.5
    return order
  }
  const originalParent = plan.origin?.get(id)?.parent ?? scene(plan.document, plan.pageId).find(entry => entry.id === id)?.parent
  if (!next || next === originalParent) return
  const order = plan.layers.map((_, index) => index)
  order[moving] = plan.layers.length
  return order
}

/** A translation preserves the cached pixels; changing derived content or
 * ancestry revokes the plan even if the document id stayed the same. */
export function interactionOffsets(plan: InteractionPlan, current: DesignDocument): Map<string, { x: number; y: number }> | null {
  const source = plan.document
  // The plan captures this exact snapshot. A camera/ACK layout pass may build
  // a new plan without changing authored content; enumerating every node to
  // discover zero movement blocks the same thread that accepts the next input.
  // Only a complete authored producer witness may narrow the checks below.
  // Unknown snapshots and mutable drafts retain the full node comparison.
  if (current === source) return new Map(plan.ids.filter(id => Object.hasOwn(source.nodes, id))
    .map(id => [id, { x: 0, y: 0 }]))
  if (Object.keys(current).length !== Object.keys(source).length ||
      Object.keys(current).some(key => key !== 'nodes' && current[key as keyof DesignDocument] !== source[key as keyof DesignDocument])) return null
  const changed = documentTransitionNodeIds(source, current) ?? relatedPoseNodeIds(source, current)
  if (!changed && Object.keys(current.nodes).length !== Object.keys(source.nodes).length) return null
  const moved = new Set(plan.ids), offsets = new Map<string, { x: number; y: number }>(
    changed ? plan.ids.filter(id => Object.hasOwn(source.nodes, id)).map(id => [id, { x: 0, y: 0 }]) : [])
  const visit = (id: string, node: DesignDocument['nodes'][string] | undefined): boolean => {
    const old = source.nodes[id]
    if (!old || !node) return false
    if (node !== old && (!moved.has(id) || Object.keys(node).length !== Object.keys(old).length ||
      Object.keys(node).some(key => key !== 'transform' && node[key as keyof typeof node] !== old[key as keyof typeof old]) ||
      node.transform.slice(0, 4).some((v, i) => v !== old.transform[i]))) return false
    if (moved.has(id)) offsets.set(id, { x: node.transform[4] - old.transform[4], y: node.transform[5] - old.transform[5] })
    return true
  }
  if (changed) {
    for (const id of changed) if (!visit(id, current.nodes[id])) return null
  } else {
    for (const id in current.nodes) {
      if (!Object.hasOwn(current.nodes, id)) continue
      if (!visit(id, current.nodes[id])) return null
    }
  }
  return offsets
}

export { interactionPatchedDocument } from './interaction-document-source'

/** An affine edit (rotation/scale) has no translation offsets to reuse, but
 * when only selected transforms differ from the plan snapshot the last
 * completed capture is still the structurally valid pose: it may stay
 * presented until exact tiles for the committed document replace it. */
export function interactionTransformsOnly(plan: InteractionPlan, current: DesignDocument): boolean {
  const source = plan.document
  if (current === source) return true
  if (Object.keys(current).length !== Object.keys(source).length ||
      Object.keys(current).some(key => key !== 'nodes' && current[key as keyof DesignDocument] !== source[key as keyof DesignDocument])) return false
  const changed = documentTransitionNodeIds(source, current) ?? relatedPoseNodeIds(source, current)
  if (!changed && Object.keys(current.nodes).length !== Object.keys(source.nodes).length) return false
  const moved = new Set(plan.ids)
  const visit = (id: string, node: DesignDocument['nodes'][string] | undefined): boolean => {
    const old = source.nodes[id]
    if (!old || !node) return false
    if (node !== old && (!moved.has(id) || Object.keys(node).length !== Object.keys(old).length ||
        Object.keys(node).some(key => key !== 'transform' && node[key as keyof typeof node] !== old[key as keyof typeof old]))) return false
    return true
  }
  if (changed) {
    for (const id of changed) if (!visit(id, current.nodes[id])) return false
  } else {
    for (const id in current.nodes) {
      if (!Object.hasOwn(current.nodes, id)) continue
      if (!visit(id, current.nodes[id])) return false
    }
  }
  return true
}

/** Pointer translation validates selected transforms instead of enumerating
 * the whole unchanged document for every input event. */
export function interactionPatchedOffsets(plan: InteractionPlan, document: DesignDocument,
  patches: Record<string, Partial<DesignDocument['nodes'][string]>>, validated?: Map<string,{x:number;y:number}> | null) {
  const base = validated === undefined ? document === plan.document ? new Map(plan.ids.map(id => [id, { x: 0, y: 0 }])) : interactionOffsets(plan, document) : validated
  const offsets = base ? new Map(base) : null
  if (!offsets || Object.keys(patches).some(id => !plan.ids.includes(id))) return null
  for (const id of plan.ids) {
    const patch = patches[id], before = plan.document.nodes[id].transform, after = patch?.transform || document.nodes[id].transform
    if (patch && Object.keys(patch).some(key => key !== 'transform') || after.length !== 6 ||
        !after.every(Number.isFinite) || after.slice(0, 4).some((value, i) => value !== before[i])) return null
    offsets.set(id, { x: after[4] - before[4], y: after[5] - before[5] })
  }
  return offsets
}

/** Validate absolute selected poses without weakening the retained-bitmap
 * translation contract. Affine poses always go through a fresh kernel render. */
export function interactionPatchedTransforms(plan: InteractionPlan, document: DesignDocument,
  patches: Record<string, Partial<DesignDocument['nodes'][string]>>, validated = false): Record<string, Matrix> | null {
  if (!validated && !interactionTransformsOnly(plan, document) ||
      Object.keys(patches).some(id => !plan.ids.includes(id))) return null
  const transforms: Record<string, Matrix> = {}
  for (const id of plan.ids) {
    const patch = patches[id], transform = patch?.transform || document.nodes[id]?.transform
    if (patch && Object.keys(patch).some(key => key !== 'transform') || !transform ||
        transform.length !== 6 || !transform.every(Number.isFinite)) return null
    transforms[id] = [...transform] as Matrix
  }
  return transforms
}

/** World-space chrome correction from the authored overlay to one rendered
 * absolute pose. Parent matrices are immutable for this transforms-only lease. */
export function interactionPoseMatrices(before: Record<string, Matrix>, after: Record<string, Matrix>,
  parents?: ReadonlyMap<string, Matrix>): Map<string, Matrix> | null {
  const result = new Map<string, Matrix>()
  for (const [id, transform] of Object.entries(after)) {
    const source = before[id], parent = parents?.get(id) || [1, 0, 0, 1, 0, 0] as Matrix
    if (!source) return null
    const world = multiply(parent, source)
    if (Math.abs(world[0] * world[3] - world[1] * world[2]) < 1e-12) return null
    const delta = multiply(multiply(parent, transform), inverse(world))
    if (!delta.every(Number.isFinite)) return null
    result.set(id, delta)
  }
  return result
}

/** Conservative UI admission. Derived/layout-dependent affine edits continue
 * through Editor.preview; native repeats its own authoritative proof. */
export function interactionAffineEligible(plan: InteractionPlan): boolean {
  return new InteractionAffinePlan(plan).accepts(Object.fromEntries(plan.ids.map(id=>[id,{transform:plan.document.nodes[id]?.transform}])))
}

/** One immutable resident source owns this admission. Every affine pose still
 * rechecks the constraint arithmetic at its proposed position; an admitted
 * previous pose cannot certify the next one. Native repeats its own checks. */
export class InteractionAffinePlan {
  private valid=false
  private constraints?:TranslationPreviewPlan
  constructor(readonly plan:InteractionPlan){
  const document = plan.document, nodes = Object.values(document.nodes)
  if (document.animations?.length || nodes.some(node => node.repeat || node.connector)) return
  const parents = new Map<string, string>()
  for (const node of nodes) for (const child of node.children) parents.set(child, node.id)
  const selected = new Set(plan.ids);let constrained=false
  for (const id of selected) {
    let current: string | undefined = id
    while (current) {
      const node = document.nodes[current]
      if (!node || node.instance || node.instanceOrigin || node.component || node.componentSet || node.componentKey ||
          node.booleanOperation || Object.keys(node.bindings || {}).length || Object.keys(node.variableModes || {}).length ||
          Object.keys(node.styleRefs || {}).length ||
          current !== id && (selected.has(current) || node.layout && node.layout.mode !== 'none' ||
            node.sizing?.width === 'hug' || node.sizing?.height === 'hug')) return
      constrained ||= !!node.constraints
      current = parents.get(current)
    }
  }
  if(constrained)this.constraints=new TranslationPreviewPlan(document,plan.ids)
  this.valid=true
  }
  accepts(patches:Readonly<Record<string,Partial<DesignDocument['nodes'][string]>>>){
    return this.valid&&(!this.constraints||this.constraints.acceptsAffine(patches))
  }
}
