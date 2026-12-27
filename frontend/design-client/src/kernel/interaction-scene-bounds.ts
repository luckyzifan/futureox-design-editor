import { effectsAreKnown } from './render-dependency'
import { allowsReducedSampling } from './render-quality'
import { pageBackdropPadding } from './interaction-layers'
import { boundedBackdropRead, guardedForegroundSafe } from './guarded-foreground'
import { isInnerShadowFill } from './interaction-patch-transforms'
import type { Bounds, DesignDocument, DesignNode, Matrix } from '../model'
import { scene, unionBounds, type SceneEntry } from '../geometry'
import { projectedIds, projectedNode } from '../immutable-document'

function someDocumentNode(document: DesignDocument, predicate: (node: DesignNode) => unknown) {
  for (const id of projectedIds(document)) if (predicate(projectedNode(document, id))) return true
  return false
}

const finiteNonNegative = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
const finiteAbs = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.abs(value) : 0
const effectEnvelopePad = (effect: DesignNode['effects'][number]): number =>
  finiteNonNegative(effect.radius) * 3 + finiteAbs(effect.x) + finiteAbs(effect.y) + finiteAbs(effect.spread)

/** Keep the existing world-space effect/stroke envelope exactly. Grouping
 * changes only membership lookup, never the arithmetic or union order. */
function paddedBounds(document: DesignDocument, entry: SceneEntry, omitOwnEffects=false): Bounds {
  const node = projectedNode(document, entry.id)
  const rawScale = Math.max(Math.hypot(entry.matrix[0], entry.matrix[1]), Math.hypot(entry.matrix[2], entry.matrix[3]))
  const scale = Number.isFinite(rawScale) ? rawScale : 0
  const pad = Math.max(0, ...node.effects.filter(effect => !omitOwnEffects && effect.visible).map(effectEnvelopePad),
    ...node.strokes.filter(stroke => stroke.visible).map(stroke => finiteNonNegative(stroke.width) * 4)) * scale
  return { x: entry.bounds.x - pad, y: entry.bounds.y - pad,
    width: entry.bounds.width + pad * 2, height: entry.bounds.height + pad * 2 }
}

/** Collect each page root's existing scene envelope in one traversal rather
 * than filtering the whole scene once per root. Do not cache across documents
 * or pages: edits, derived group bounds and visibility are already reflected
 * in the supplied scene. Empty/hidden roots retain the original zero bounds.
 * A scene entry can belong to both an explicit root and an ancestor root;
 * retain that behavior without adding the same entry twice to one union. */
export function interactionRootBounds(document: DesignDocument, pageId: string, entries: readonly SceneEntry[]): Map<string, Bounds> {
  const groups = new Map((document.pages.find(page => page.id === pageId)?.children || [])
    .map(id => [id, [] as Bounds[]]))
  for (const entry of entries) {
    const direct = groups.get(entry.id), ancestor = groups.get(entry.ancestors[0])
    if (!direct && !ancestor) continue
    const bounds = paddedBounds(document, entry)
    direct?.push(bounds)
    if (ancestor && ancestor !== direct) ancestor.push(bounds)
  }
  return new Map([...groups].map(([id, bounds]) => [id, unionBounds(bounds)]))
}

export type InteractionDependencyScope = {
  rootBounds: Map<string, Bounds>
  parentLinear: Map<string, number[]>
  parentMatrices?: Map<string, Matrix>
  localizedBounds: Set<string>
  /** Simple leaves need no large speculative travel reserve. Semantic bounds
   * and capture-expansion checks are still identical to other localized edits. */
  shortTravelBounds: Set<string>
  fixedBounds: Set<string>
  dependencyPadding: number
  /** The branch follows every backdrop reader in its painter scopes. */
  finalForeground: boolean
  containedForeground?: boolean
  foregroundExclusions?: Bounds[]
  maskedRotationBounds?: Bounds
}

const derived = (node: DesignNode) => !!node.repeat || !!node.booleanOperation ||
  !!node.instance || !!node.instanceOrigin || !!node.component || !!node.componentSet || !!node.componentKey ||
  Object.keys(node.bindings || {}).length > 0 || Object.keys(node.variableModes || {}).length > 0 ||
  Object.keys(node.styleRefs || {}).length > 0 || !!node.layout && node.layout.mode !== 'none'
const hugs = (node: DesignNode) => node.sizing?.width === 'hug' || node.sizing?.height === 'hug'

/** Sketch projects a shape mask and its following siblings into a private
 * clipped group. With one moving image leaf, neither pose can change pixels
 * outside the stationary mask, even when the bitmap extends beyond it. */
function stationaryBitmapMask(document: DesignDocument, entry: SceneEntry | undefined, byId: Map<string, SceneEntry>,
  allowVector = false) {
  if (!entry || !entry.ancestors.length || document.animations?.length ||
      someDocumentNode(document, node => node.connector || node.textPath)) return
  const image = projectedNode(document, entry.id), group = projectedNode(document, entry.parent)
  if (!image || image.mask || image.maskChain === 'break' || image.children.length || derived(image) || hugs(image) ||
      image.blend !== 'normal' || !image.fills.some(fill => fill.visible && fill.kind === 'image') ||
      image.effects.some(effect => effect.visible && effect.kind !== 'color-controls') ||
      group?.kind !== 'group' || group.children.length !== 2 || group.children[1] !== entry.id) return
  if (entry.ancestors.some(id => {
    const node = projectedNode(document, id)
    return !node || node.mask || derived(node) || hugs(node) || node.effects.some(effect => effect.visible)
  })) return
  const mask = projectedNode(document, group.children[0])
  const vectorMask = allowVector && mask?.kind === 'vector' && !!mask.network && !mask.vectorGeometry
  if (!mask || !mask.mask || mask.maskType !== 'shape' ||
      !(vectorMask || mask.kind === 'rectangle' && !mask.network && !mask.vectorGeometry) ||
      mask.children.length || derived(mask) || hugs(mask) ||
      mask.strokes.some(stroke => stroke.visible) || mask.effects.some(effect => effect.visible)) return
  for (const node of [image, mask, ...entry.ancestors.map(id => projectedNode(document, id))]) {
    const parent = node===mask ? group : projectedNode(document, byId.get(node.id)?.parent || '')
    if (parent && ((node.constraints?.referenceWidth ?? parent.width) !== parent.width ||
        (node.constraints?.referenceHeight ?? parent.height) !== parent.height)) return
  }
  return mask
}

function maskedRotationCapture(document: DesignDocument, pageId: string, imageId: string,
  byId: Map<string, SceneEntry>, noBackdrop: boolean) {
  const image = byId.get(imageId)
  if (noBackdrop) {
    const mask = stationaryBitmapMask(document, image, byId)
    const box = mask && byId.get(mask.id)?.bounds
    if (box && box.width > 0 && box.height > 0 && Object.values(box).every(Number.isFinite)) return box
  }
  // All later backdrop readers must remain inside this one unchanged clip.
  // The capture includes the complete board so their actual native read and
  // output support stays intact, even when it escapes the selected mask.
  const rootId = image?.ancestors[0], page = document.pages.find(page => page.id === pageId)
  if (!rootId || page?.children.length !== 1 || page.children[0] !== rootId ||
      !stationaryBitmapMask(document, image, byId, true)) return
  const root = projectedNode(document, rootId), entry = byId.get(rootId)
  if (!entry || root.kind !== 'frame' || !root.clip || root.mask || root.blend !== 'normal' ||
      root.opacity !== 1 || root.strokes.some(stroke => stroke.visible) || root.effects.some(effect => effect.visible)) return
  const bounds = entry.bounds
  if (bounds.width > 0 && bounds.height > 0 && Object.values(bounds).every(Number.isFinite)) return bounds
}

/** Verify the worker's retained window against the synchronized source. */
export function fixedSketchMaskWindow(document: DesignDocument, pageId: string, imageId: string,
  view: { x: number; y: number; zoom: number }, window: { x: number; y: number; w: number; h: number }) {
  const entries = scene(document, pageId)
  if (entries.some(entry => !effectsAreKnown(projectedNode(document, entry.id).effects))) return false
  const noBackdrop = entries.every(entry => !projectedNode(document, entry.id).effects.some(effect =>
    effect.visible && ['background-blur', 'glass'].includes(effect.kind)))
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const box = maskedRotationCapture(document, pageId, imageId, byId, noBackdrop)
  if (!box) return false
  const x = box.x * view.zoom + view.x, y = box.y * view.zoom + view.y
  const right = (box.x + box.width) * view.zoom + view.x
  const bottom = (box.y + box.height) * view.zoom + view.y
  return x >= window.x && y >= window.y && right <= window.x + window.w && bottom <= window.y + window.h
}

// Inner shadows are multiplied by the sharp source alpha, and color controls
// preserve alpha. For an ordinary leaf this chain has no new exterior pixels.
// finalForegroundBranch still checks every ancestor and later backdrop reader.
function containedLeafEffects(node: DesignNode, effects: DesignNode['effects']) {
  const policy = import.meta.env.VITE_DESIGN_CONTAINED_EFFECT_CAPTURE
  return policy !== '0' && (policy === '1' || node.children.length === 0 && effects.length >= 2) &&
    effects.length > 0 && effects.length <= 4 &&
    effects.every(effect => effect.kind === 'inner-shadow' || effect.kind === 'color-controls')
}

/** An ordinary foreground branch cannot feed any earlier backdrop.
 * Check every sibling scope up to the page, not just a flattened DFS index:
 * an ancestor's later sibling can read the complete earlier branch.
 * This proves only dependency locality; the authored bounds below retain
 * exactly the same geometry assumptions as the existing no-backdrop path. */
function finalForegroundBranch(document: DesignDocument, pageId: string,
  entries: readonly SceneEntry[], entry: SceneEntry | undefined, exclusions?: Bounds[]): boolean {
  const page = document.pages.find(page => page.id === pageId)
  if (!page || !entry?.ancestors.length || document.animations?.length ||
      someDocumentNode(document, node => node.connector || node.textPath)) return false
  // Inner-shadow/color-control chains cannot grow source output alpha. Their
  // internal reads still belong to the compiler; nested/spatially varying
  // filters and chains that grow output retain the full dependency path.
  const localRootEffects = (node: DesignNode) => {
    const effects = node.effects.filter(effect => effect.visible)
    return (effects.length === 1 || containedLeafEffects(node, effects)) && effects.every(effect =>
      ['blur', 'gaussian-blur', 'shadow', 'inner-shadow', 'color-controls'].includes(effect.kind) &&
      !effect.gradientBlur && Number.isFinite(effect.radius) && effect.radius >= 0&&[effect.x??0,effect.y??0,effect.spread??0].every(Number.isFinite))
  }
  const ordinary = (node: DesignNode | undefined, selectedRoot = false): node is DesignNode => !!node &&
    node.blend === 'normal' && !node.mask &&
    (!node.effects.some(effect => effect.visible) || selectedRoot && localRootEffects(node)) && !derived(node) &&
    node.fills.every(paint => !paint.visible || paint.blend === 'normal') &&
    node.strokes.every(stroke => !stroke.visible || !stroke.paint.visible || stroke.paint.blend === 'normal')
  const independentLater = new Map<string,boolean>()
  const entryIndex = exclusions ? new Map(entries.map(entry=>[entry.id,entry])) : undefined
  const laterBranch = (id:string):boolean => {
    const known=independentLater.get(id);if(known!==undefined)return known
    const pending=[id],visited=new Set<string>()
    while(pending.length){
      const next=pending.pop()!,n=projectedNode(document, next)
      if(!n)return false
      if(!n.visible)continue
      const cached=independentLater.get(next);if(cached===false)return false;if(cached===true)continue
      if(visited.has(next))return false
      if (exclusions && n.effects.some(e=>e.visible&&e.kind==='background-blur')) {
        const support = boundedBackdropRead(document, entryIndex!, id)
        if (support) { exclusions.push(support); independentLater.set(id,true); return true }
      }
      // Later isolated sources may blur their own pixels, but cannot read
      // this earlier branch. Boolean children are local to that later source.
      // Keep external/unknown dependencies and pass-through effects excluded.
      if(n.blend!=='normal'||n.mask||!effectsAreKnown(n.effects)||
          n.effects.some(e=>e.visible&&['background-blur','glass'].includes(e.kind))||
          !!n.repeat||!!n.instance||!!n.instanceOrigin||!!n.component||!!n.componentSet||!!n.componentKey||
          Object.keys(n.bindings||{}).length||Object.keys(n.variableModes||{}).length||Object.keys(n.styleRefs||{}).length||
          n.fills.some(p=>p.visible&&p.blend!=='normal')||
          n.strokes.some(s=>s.visible&&s.paint.visible&&s.paint.blend!=='normal')){
        independentLater.set(id,false);return false
      }
      visited.add(next);for(const child of n.children)pending.push(child)
    }
    for(const next of visited)independentLater.set(next,true)
    return true
  }
  const foregroundChild = (children: readonly string[], id: string) => {
    if (children.some(child => !projectedNode(document, child) || projectedNode(document, child).mask)) return false
    const at=children.indexOf(id)
    return at>=0&&children.slice(at+1).every(laterBranch)
  }
  for (const candidate of entries) {
    if (candidate.id !== entry.id && !candidate.ancestors.includes(entry.id)) continue
    const node = projectedNode(document, candidate.id)
    // Leaf text's own hug sizing stays within this same ordinary subtree.
    // Container sizing/layout could change authored descendant placement.
    if (!ordinary(node, candidate.id === entry.id) || node.kind !== 'text' && hugs(node)) return false
    if (candidate.id === entry.id && node.effects.some(effect => effect.visible)) {
      const [a,b,c,d] = candidate.matrix
      // Existing radius bounds use max column length. New admission therefore
      // excludes shear, whose spectral scale can exceed that quantity.
      if (![a,b,c,d].every(Number.isFinite)) return false
      const col1 = Math.hypot(a, b), col2 = Math.hypot(c, d)
      if (Math.abs(a * c + b * d) > 1e-6 * col1 * col2) return false
    }
  }
  let branch = entry.id
  for (const id of [...entry.ancestors].reverse()) {
    const parent = projectedNode(document, id)
    if (!ordinary(parent) || parent.opacity !== 1 || hugs(parent) || !foregroundChild(parent.children, branch)) return false
    branch = id
  }
  return foregroundChild(page.children, branch)
}

/** Conservative authored-scene capture estimates, NOT compiled reuse proofs.
 * Keep the established envelope arithmetic and localization rules in one place.
 * Kernel layout, effect support and exact output remain owned by the compiler. */
export function buildInteractionDependencyScope(document: DesignDocument, pageId: string,
  entries: readonly SceneEntry[], selection: readonly string[],
  { zoom, dpr, allowFixedBackdrop }: { zoom: number; dpr: number; allowFixedBackdrop: boolean }): InteractionDependencyScope {
  const scope: InteractionDependencyScope = { rootBounds: new Map(), parentLinear: new Map(), parentMatrices: new Map(),
    localizedBounds: new Set(), shortTravelBounds: new Set(), fixedBounds: new Set(), dependencyPadding: 0, finalForeground: false }
  // Bound propagation through all backdrop filters conservatively. This
  // is computed once per scene, not once per pointer sample.
  scope.dependencyPadding = pageBackdropPadding(document,entries)
  scope.rootBounds = interactionRootBounds(document, pageId, entries)
  // Small nested edits do not need a full-screen capture. Only localize
  // when no backdrop can propagate the changed pixels and every ancestor
  // is an ordinary effect-free, mask-free container; other selections
  // retain the conservative viewport dependency path.
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  scope.parentMatrices = new Map(selection.map(id =>
    [id, byId.get(byId.get(id)?.parent || '')?.matrix || [1, 0, 0, 1, 0, 0] as Matrix]))
  scope.parentLinear = new Map(selection.map(id =>
    [id, byId.get(byId.get(id)?.parent || '')?.matrix.slice(0, 4) || [1, 0, 0, 1]]))
  scope.localizedBounds = new Set()
  const knownEffects = entries.every(entry => effectsAreKnown(projectedNode(document, entry.id).effects))
  const noBackdrop = knownEffects && entries.every(entry => !projectedNode(document, entry.id).effects.some(e =>
    e.visible && ['background-blur', 'glass'].includes(e.kind)))
  scope.maskedRotationBounds = knownEffects && selection.length === 1
    ? maskedRotationCapture(document, pageId, selection[0], byId, noBackdrop) : undefined
  const selectedEffects=selection.length===1?projectedNode(document, selection[0])?.effects.filter(effect=>effect.visible)||[]:[]
  const selectedNode = selection.length === 1 ? projectedNode(document, selection[0]) : undefined
  const containedRoot = !!selectedNode && containedLeafEffects(selectedNode, selectedEffects)
  const finalForeground = (!noBackdrop||containedRoot) && knownEffects && selection.length === 1 &&
    finalForegroundBranch(document, pageId, entries, byId.get(selection[0]))
  const exclusions: Bounds[] = []
  const guardedForeground = import.meta.env.VITE_DESIGN_LOCAL_FOREGROUND_CAPTURE !== '0' && !noBackdrop && !finalForeground &&
    knownEffects && selection.length === 1 && finalForegroundBranch(document,pageId,entries,byId.get(selection[0]),exclusions) && exclusions.length > 0 &&
    guardedForegroundSafe(exclusions,new Map([[selection[0],unionBounds(entries.filter(e=>e.id===selection[0]||e.ancestors.includes(selection[0]))
      .map(e=>paddedBounds(document,e)))]]),selection,new Map([[selection[0],{x:0,y:0}]]),scope.parentLinear,zoom*dpr)
  scope.foregroundExclusions = guardedForeground ? exclusions : undefined
  scope.finalForeground = finalForeground
  scope.containedForeground = finalForeground && containedRoot && selectedNode?.children.length === 0 || undefined
  if (import.meta.env.VITE_DESIGN_RR_ANALYTIC_BOUNDS !== '0' && noBackdrop &&
      selectedNode && isInnerShadowFill(selectedNode) && !selectedNode.constraints && !selectedNode.pathOffset &&
      selectedEffects.every(effect => !effect.gradientBlur && !effect.shadowKnockout &&
        Number.isFinite(effect.radius) && (effect.blend ?? 'normal') === 'normal') &&
      !document.animations?.length &&
      !someDocumentNode(document, node => node.connector || node.textPath || node.sketchFade || node.spatial || node.repeat)) {
    const entry = byId.get(selectedNode.id)
    const ancestry = entry?.ancestors.map(id => projectedNode(document, id)) ?? []
    const stable = (node: DesignNode) => !node.mask && !derived(node) && !hugs(node) && !node.constraints
    const stationaryMasks = ancestry.flatMap(node => node.children.map(id => projectedNode(document, id)).filter(child => child?.mask))
    if (entry && stable(selectedNode) && stationaryMasks.length > 0 &&
        stationaryMasks.every(mask => mask.maskType === 'shape' && !mask.children.length) &&
        ancestry.every(node => stable(node) && node.effects.every(effect => !effect.visible))) {
      // The original-mask silhouette is stationary and cannot extend the
      // moved inner shadow beyond its own filled path. Keep the existing
      // exact local pose lane and let the native compiler prove all reads.
      scope.rootBounds.set(selectedNode.id, entry.bounds)
      scope.localizedBounds.add(selectedNode.id)
      scope.shortTravelBounds.add(selectedNode.id)
      scope.containedForeground = true
    }
  }
  // Earlier filters have already sampled their backdrop before this branch.
  // Their read support cannot propagate a change in the final foreground.
  if (finalForeground) scope.dependencyPadding = 0
  const local = new Map<string, SceneEntry[]>()
  const blocked = new Map<string, boolean>()
  if (noBackdrop || finalForeground || guardedForeground) for (const id of selection) {
    const entry = byId.get(id), selected = projectedNode(document, id)
    if (!entry || !entry.ancestors.length || selected.mask || entry.ancestors.some(parent => {
      let unsafe = blocked.get(parent)
      if (unsafe === undefined) {
        const n = projectedNode(document, parent)
        unsafe = !!n.mask || n.effects.some(e => e.visible) || n.children.some(child => projectedNode(document, child)?.mask)
        blocked.set(parent, unsafe)
      }
      return unsafe
    })) continue
    local.set(id, [])
  }
  // Keep painter order and overlapping ancestor membership. Many siblings
  // share the same container, whose mask chain was checked only once above.
  if (local.size) for (const e of entries) {
    local.get(e.id)?.push(e)
    for (const parent of e.ancestors) if (parent !== e.id) local.get(parent)?.push(e)
  }
  for (const [id, affectedEntries] of local) {
    const entry = byId.get(id), selected = projectedNode(document, id)
    if (!entry) continue
    // Without descendant filters, source support is geometry plus the original
    // stroke envelope. Apply the root filter below exactly once; the old
    // union included its padding before adding the same halo a second time.
    // Centered strokes use the kernel's <=4*half-width miter limit; the
    // existing 4*width column-scale envelope also covers affine stretch.
    // Other alignments retain the previous conservative envelope.
    const singleHalo = finalForeground && selected.effects.some(effect=>effect.visible) &&
      affectedEntries.every(e=>projectedNode(document, e.id).strokes.every(stroke=>!stroke.visible||stroke.align==='center'))
    const affected = affectedEntries.map(e => paddedBounds(document,e,singleHalo&&e.id===id))
    let bounds = unionBounds(affected)
    if (finalForeground && selected.effects.some(effect => effect.visible)) {
      // The selected root's filter also expands descendant stroke support.
      // Unioning individual padded nodes alone cannot account for that sum.
      const rawScale = Math.max(Math.hypot(entry.matrix[0], entry.matrix[1]), Math.hypot(entry.matrix[2], entry.matrix[3]))
      const scale = Number.isFinite(rawScale) ? rawScale : 0
      const effects=selected.effects.filter(effect=>effect.visible)
      const contained = containedLeafEffects(selected, effects)
      const safeViewportScale = Number.isFinite(zoom * dpr) ? Math.max(1e-6, zoom * dpr) : 1e-6
      const pad = contained ? 2*effects.length/safeViewportScale : Math.max(0, ...effects.map(effectEnvelopePad)) * scale
      bounds = { x: bounds.x-pad, y: bounds.y-pad, width: bounds.width+2*pad, height: bounds.height+2*pad }
    }
    scope.rootBounds.set(id, bounds)
    scope.localizedBounds.add(id)
    const simpleLeaf = ['text', 'rectangle', 'ellipse'].includes(selected.kind) &&
      !selected.network && !selected.vectorGeometry && !selected.strokes.some(stroke => stroke.visible)
    const outlinedVector = selected.kind === 'vector' && selected.strokes.length > 0 &&
      selected.strokes.every(stroke => !stroke.visible || stroke.paint.kind === 'solid' && stroke.paint.blend === 'normal')
    if (!selected.children.length && (simpleLeaf || outlinedVector) &&
        !selected.repeat && !selected.textPath && !selected.effects.some(effect => effect.visible) &&
        selected.fills.every(paint => !paint.visible || paint.kind === 'solid')) scope.shortTravelBounds.add(id)
  }
  // A nested edit cannot escape a fixed, clipped page root. Capture
  // that complete dependency scope even when it has background blur;
  // a large Retina viewport must not force a small board to half density.
  // Optical reads and ancestor layout remain on the conservative path.
  scope.fixedBounds = new Set()
  const finiteBackdrop = !allowsReducedSampling(zoom) || !entries.some(entry => projectedNode(document, entry.id).effects.some(e => e.visible && e.kind === 'glass'))
  if (knownEffects && !noBackdrop && finiteBackdrop && allowFixedBackdrop) for (const id of selection) {
    if (scope.localizedBounds.has(id)) continue
    const entry=byId.get(id), rootId=entry?.ancestors[0], root=rootId&&projectedNode(document, rootId), rootEntry=rootId&&byId.get(rootId)
    if(!entry||!root||!rootEntry||root.kind!=='frame'||!root.clip||root.mask||
      root.effects.some(e=>e.visible&&e.kind!=='background-blur'&&e.kind!=='glass')||entry.ancestors.some(id=>{
        const n=projectedNode(document, id)
        return n.layout&&n.layout.mode!=='none'||n.sizing?.width==='hug'||n.sizing?.height==='hug'||
          !!n.instance||!!n.instanceOrigin||!!n.component||!!n.componentSet||!!n.componentKey||
          Object.keys(n.bindings||{}).length>0||Object.keys(n.variableModes||{}).length>0
      }))continue
    const b=rootEntry.bounds,edge=2/(Number.isFinite(zoom*dpr)?Math.max(1e-6,zoom*dpr):1e-6)
    scope.rootBounds.set(id,{x:b.x-edge,y:b.y-edge,width:b.width+edge*2,height:b.height+edge*2})
    scope.localizedBounds.add(id);scope.fixedBounds.add(id)
  }
  return scope
}
