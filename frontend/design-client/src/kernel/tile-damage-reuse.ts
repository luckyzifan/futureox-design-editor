import { documentTransition, documentTransitionNodeIds, equalValue, peekChangedNodes, sameTopologyTransition } from '../document-patch'
import { apply, bounds, intersects, unionBounds, type SceneEntry } from '../geometry'
import { immutableDocument } from '../immutable-document'
import { identity, supportsIndividualStrokes, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Point } from '../model'
import { hasSketchSmartLayout, sceneDependencies, componentEffectIndex, hasMaskSemantic,
  hasVisibleBackdropEffect, visualTopologyMatches } from '../scene-dependencies'
import { maximumStrokeWidth } from '../stroke-profile'
import { pageBackdropPadding } from './interaction-layers'
import { kernelBounds, kernelTextInkBounds } from './picking'
import { effectsAreKnown } from './render-dependency'
import type { RasterTile } from './tile-cache'

export const MAX_LOCALIZED_DAMAGE_NODES = 64
const BASE_HALO_PAD = 16
const MAX_SAFE_WORLD_COORD = 1e8

const allowedRootDiffKeys = new Set(['nodes', 'pages', 'name', 'reviews', 'prototype'])

const layoutSensitiveKeys: readonly (keyof DesignNode)[] = [
  'kind',
  'width',
  'height',
  'transform',
  'children',
  'text',
  'fontSize',
  'textStyle',
  'textRuns',
  'graphic',
  'layout',
  'sizing',
  'constraints',
  'visible',
  'network',
  'vectorGeometry',
  'textPath',
  'pathOffset',
]

function sameChildList(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && a.every((id, index) => id === b[index]))
}

/** Minimal displaced subset of a same-set child permutation via O(k log k) LIS:
 * removing the returned IDs leaves identical relative order in `a` and `b`, so
 * every inverted sibling pair contains at least one returned ID. */
export function displacedChildPermutationIds(a: readonly string[], b: readonly string[]): string[] | null {
  if (a.length !== b.length || a.length < 2) return null
  const posInB = new Map<string, number>()
  for (let i = 0; i < b.length; i++) posInB.set(b[i], i)
  if (posInB.size !== b.length) return null
  const seq = new Int32Array(a.length)
  for (let i = 0; i < a.length; i++) {
    const pos = posInB.get(a[i])
    if (pos === undefined) return null
    seq[i] = pos
  }
  const tails = new Int32Array(a.length)
  const tailIdx = new Int32Array(a.length)
  const prevIdx = new Int32Array(a.length).fill(-1)
  let length = 0
  for (let i = 0; i < seq.length; i++) {
    const val = seq[i]
    let lo = 0, hi = length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (tails[mid] < val) lo = mid + 1
      else hi = mid
    }
    tails[lo] = val
    tailIdx[lo] = i
    if (lo > 0) prevIdx[i] = tailIdx[lo - 1]
    if (lo === length) length++
  }
  if (length === a.length) return []
  const stationary = new Uint8Array(a.length)
  for (let cur = tailIdx[length - 1]; cur >= 0; cur = prevIdx[cur]) stationary[cur] = 1
  const displaced: string[] = []
  for (let i = 0; i < a.length; i++) {
    if (!stationary[i]) displaced.push(a[i])
  }
  return displaced
}

function hasVisibleBackdropKind(node: DesignNode, kind: 'background-blur' | 'glass'): boolean {
  return node.effects.some(effect => effect.visible && effect.kind === kind)
}

function hasUnboundedOrDynamicEffect(node: DesignNode): boolean {
  if (!effectsAreKnown(node.effects)) return true
  return node.effects.some(effect =>
    effect.visible && (
      effect.kind === 'glass' ||
      effect.kind === 'noise' ||
      effect.kind === 'texture' ||
      effect.glass != null ||
      effect.noise != null ||
      effect.texture != null ||
      effect.gradientBlur?.sketch != null
    ))
}

function hasVisibleForegroundRetemplatingEffect(node: DesignNode): boolean {
  return node.effects.some(effect =>
    effect.visible && effect.kind !== 'background-blur' && effect.kind !== 'glass')
}

function isIsolatedNode(node: DesignNode | undefined): boolean {
  return !!node && node.blend !== 'pass-through'
}

function matrixWorldScale(wm: Matrix): number {
  const sx = Math.hypot(wm[0], wm[1])
  const sy = Math.hypot(wm[2], wm[3])
  const sheared = Math.abs(wm[0] * wm[2] + wm[1] * wm[3]) > 1e-6 * Math.max(1, sx * sy)
  return sheared ? Math.hypot(wm[0], wm[1], wm[2], wm[3]) : Math.max(sx, sy)
}


type NodeEffect = DesignNode['effects'][number]

function finiteOrZero(value: number | undefined): number {
  return value === undefined ? 0 : (Number.isFinite(value) ? value : Number.NaN)
}

/** Match Rust's radial Zoom Blur support: max(geometric, legacy 3*amount) + 2. */
function zoomBlurLocalHalo(node: DesignNode, effect: NodeEffect): number {
  const zoom = effect.zoomBlur
  if (!zoom) return 0
  const amount = zoom.amount ?? 0
  if (!Number.isFinite(amount)) return Number.NaN
  if (!(amount > 0)) return 0
  if (
    !Number.isFinite(node.width) ||
    !Number.isFinite(node.height) ||
    (zoom.center !== undefined && (!Number.isFinite(zoom.center[0]) || !Number.isFinite(zoom.center[1])))
  ) {
    return Number.NaN
  }
  const near = Math.max(1e-6, Math.min(0.98 ** amount, Math.exp(-amount / 50)))
  const factor = Math.min(16, 1 / near - 1)
  const cx = (zoom.center?.[0] ?? 0.5) * node.width
  const cy = (zoom.center?.[1] ?? 0.5) * node.height
  const corners = [
    Math.hypot(cx, cy),
    Math.hypot(node.width - cx, cy),
    Math.hypot(cx, node.height - cy),
    Math.hypot(node.width - cx, node.height - cy),
  ].filter(Number.isFinite)
  const maxDist = corners.length ? Math.max(...corners) : 0
  return Math.max(maxDist * factor, 3 * amount) + 2
}

/** Match Rust material_halo, including Sketch Liquid Glass refraction reach. */
function effectMaterialHalo(effect: NodeEffect): number {
  const glass = effect.glass
  if (glass) {
    if (
      !Number.isFinite(glass.depth) ||
      !Number.isFinite(glass.refraction) ||
      !Number.isFinite(glass.dispersion) ||
      (glass.bevelSize !== undefined && !Number.isFinite(glass.bevelSize))
    ) {
      return Number.NaN
    }
    const bevel = Math.max(glass.depth, glass.bevelSize ?? 1) *
      (1 + (Math.abs(glass.refraction) + Math.abs(glass.dispersion) * 0.125) * 2)
    if (!effect.sketchBackdrop) return bevel
    const refraction = Math.abs(glass.refraction) * 58.17 + Math.abs(glass.dispersion) * 8
    return Math.max(bevel, refraction)
  }
  if (effect.kind === 'glass') {
    const amount = finiteOrZero(effect.amount)
    return Number.isFinite(amount) ? Math.abs(amount) * 2 : Number.NaN
  }
  return 0
}

function effectLocalHalo(node: DesignNode, effect: NodeEffect): number {
  const ox = finiteOrZero(effect.x)
  const oy = finiteOrZero(effect.y)
  const spread = finiteOrZero(effect.spread)
  const offset = Math.abs(ox) + Math.abs(oy) + Math.abs(spread)
  if (!Number.isFinite(offset)) return Number.NaN
  const material = effectMaterialHalo(effect)
  if (!Number.isFinite(material)) return Number.NaN
  if (effect.zoomBlur) return zoomBlurLocalHalo(node, effect) + offset + material
  const startCount = effect.gradientBlur?.startCount
  const endCount = effect.gradientBlur?.endCount
  if (
    (startCount !== undefined && !Number.isFinite(startCount)) ||
    (endCount !== undefined && !Number.isFinite(endCount))
  ) {
    return Number.NaN
  }
  const blurMult = Math.max(1, startCount ?? 1, endCount ?? 1)
  const rawRadius = finiteOrZero(effect.radius)
  if (!Number.isFinite(rawRadius)) return Number.NaN
  const radius = Math.max(0, rawRadius) * blurMult
  return radius * 3 + offset + material
}

function nodeLocalHalo(node: DesignNode): number | null {
  if (node.effects.length === 0 && node.strokes.length === 0 &&
      !node.vectorBrush && !(node as { dynamicStroke?: unknown }).dynamicStroke && node.kind !== 'text') {
    return BASE_HALO_PAD
  }
  if (!effectsAreKnown(node.effects)) return null
  if (node.vectorBrush || (node as { dynamicStroke?: unknown }).dynamicStroke) return null
  const individualMax = Array.isArray(node.strokeWeights) && supportsIndividualStrokes(node) && node.strokes.some(s => s.visible)
    ? Math.max(0, ...node.strokeWeights)
    : 0
  if (!Number.isFinite(individualMax) || individualMax < 0) return null
  let strokeHalo = individualMax * 2
  for (const stroke of node.strokes) {
    if (!stroke.visible) continue
    if ((stroke.startMarker && stroke.startMarker !== 'none') || (stroke.endMarker && stroke.endMarker !== 'none')) {
      return null
    }
    const width = Math.max(individualMax, maximumStrokeWidth(stroke))
    if (!Number.isFinite(width) || width < 0) return null
    const limit = stroke.miterLimit ?? 4
    if (!Number.isFinite(limit) || limit < 0) return null
    const miterFactor = stroke.align === 'outside'
      ? (stroke.join === 'miter' ? Math.max(4, limit) : 2)
      : (stroke.join === 'miter' ? Math.max(2, limit / 2) : 2)
    strokeHalo = Math.max(strokeHalo, width * miterFactor)
  }
  if (!Number.isFinite(strokeHalo) || strokeHalo < 0) return null

  let effectHalo = 0
  for (const effect of node.effects) {
    if (!effect.visible) continue
    if (effect.kind === 'noise' || effect.kind === 'texture' || effect.gradientBlur?.sketch) return null
    const step = effectLocalHalo(node, effect)
    if (!Number.isFinite(step) || step < 0) return null
    effectHalo += step
  }

  const textHalo = node.kind === 'text'
    ? Math.max(0, finiteOrZero(node.fontSize), ...(node.textRuns?.map(run => finiteOrZero(run.fontSize)) ?? [])) * 0.5
    : 0
  if (!Number.isFinite(textHalo) || textHalo < 0) return null

  return effectHalo + strokeHalo + textHalo + BASE_HALO_PAD
}

const EMPTY_EFFECT_BASES: readonly number[] = []

type NodeDamageMemo = {
  halo: Map<DesignNode, number | null>
  unbounded: Map<DesignNode, boolean>
  foreground: Map<DesignNode, readonly number[]>
}

function createNodeDamageMemo(): NodeDamageMemo {
  return { halo: new Map(), unbounded: new Map(), foreground: new Map() }
}

/** Per-call caches keyed by immutable node record; prev/next revisions share
 * every unchanged node object, so each record is analyzed at most once. */
function memoNodeLocalHalo(memo: NodeDamageMemo, node: DesignNode): number | null {
  let value = memo.halo.get(node)
  if (value === undefined) {
    value = nodeLocalHalo(node)
    memo.halo.set(node, value)
  }
  return value
}

function memoHasUnboundedOrDynamicEffect(memo: NodeDamageMemo, node: DesignNode): boolean {
  if (node.effects.length === 0) return false
  let value = memo.unbounded.get(node)
  if (value === undefined) {
    value = hasUnboundedOrDynamicEffect(node)
    memo.unbounded.set(node, value)
  }
  return value
}

function memoForegroundEffectBases(memo: NodeDamageMemo, node: DesignNode): readonly number[] {
  if (node.effects.length === 0) return EMPTY_EFFECT_BASES
  let value = memo.foreground.get(node)
  if (!value) {
    const bases: number[] = []
    for (const effect of node.effects) {
      if (!effect.visible || effect.kind === 'background-blur' || effect.kind === 'glass') continue
      bases.push(effectLocalHalo(node, effect))
    }
    value = bases
    memo.foreground.set(node, value)
  }
  return value
}

type PageGraphTopology = {
  parentById: Map<string, string>
  backdropReaderIds: Set<string>
  nonlocalInputs: ReadonlySet<string>
  connectorTargets: ReadonlySet<string>
  /** Position of each page root in `page.children`, for ordered traversal roots. */
  rootOrder: ReadonlyMap<string, number>
}

type PageStructureScan = {
  topology: PageGraphTopology
  /** Connector nodes living on the scanned page; a changed connector aborts localization. */
  connectorNodeIds: Set<string>
}

type PageTopologyEntry = {
  pageId: string
  pageIds: readonly string[]
  pageChildren: readonly (readonly string[])[]
  scan: PageStructureScan | null
}

type PageGraphScan = PageGraphTopology & {
  subtreeRoots: Set<string>
  traverseIds: Set<string>
  traverseRoots: readonly string[]
  directChildren: ReadonlyMap<string, readonly string[]>
  affectedSubtreeIds: Set<string>
}

// Weak keys are immutable, ordered child arrays. A reorder gets a fresh key.
const childRanks = new WeakMap<readonly string[], Map<string, number>>()
const MAX_TOPOLOGY_HOPS = 32

/** Immutable snapshots share one page scan while parent links, page membership
 * and connector wiring stay unchanged. Drafts are never cached. */
const pageTopologyCache = new WeakMap<DesignDocument, Map<string, PageTopologyEntry>>()

function pagesStructurallyMatch(doc: DesignDocument, entry: PageTopologyEntry): boolean {
  if (doc.pages.length !== entry.pageIds.length) return false
  for (let i = 0; i < doc.pages.length; i++) {
    const page = doc.pages[i]
    if (page.id !== entry.pageIds[i] || page.children !== entry.pageChildren[i]) return false
  }
  return true
}

// A shared paint can carry Sketch strokes and effects. Keep unrelated
// edits local, but never apply the bare node's 16px halo to a styled edit.
// A shared backdrop may sample a sibling anywhere in the affected stack.
function indexPaintDependencies(doc: DesignDocument, n: DesignNode, inputs: Set<string>) {
  for (const fill of n.fills) if (fill.sourceNodeId) inputs.add(fill.sourceNodeId)
  for (const stroke of n.strokes) if (stroke.paint?.sourceNodeId) inputs.add(stroke.paint.sourceNodeId)
  const refs = n.styleRefs
  if (!refs) return true
  for (const key of ['fills','strokes','effects'] as const) {
    const id = refs[key]
    if (!id) continue
    const style = doc.designSystem?.styles[id]
    if (!style || !Array.isArray(style.value)) return false
    const effects = style.kind === 'effect' ? style.value : style.effects
    if (effects?.some(e => e?.visible !== false && (e?.kind === 'glass' || e?.kind === 'background-blur'))) return false
    if (key !== 'fills' || effects?.length || style.strokes?.length) inputs.add(n.id)
    for (const item of style.value) {
      const source = item?.sourceNodeId ?? item?.paint?.sourceNodeId
      if (source) inputs.add(source)
    }
    for (const stroke of style.strokes ?? []) if (stroke.paint?.sourceNodeId) inputs.add(stroke.paint.sourceNodeId)
  }
  return true
}

function scanPageStructure(
  doc: DesignDocument,
  pageId: string,
  page: DesignDocument['pages'][number],
  nodeLimit: number,
  connectorTargets: ReadonlySet<string>,
): PageStructureScan | null {
  for (const rootId of page.children) {
    const root = doc.nodes[rootId]
    if (!root || hasMaskSemantic(root)) return null
  }

  const parentById = new Map<string, string>()
  const backdropReaderIds = new Set<string>()
  const nonlocalInputs = new Set<string>()
  const connectorNodeIds = new Set<string>()
  const rootOrder = new Map<string, number>()
  for (let i = 0; i < page.children.length; i++) {
    if (!rootOrder.has(page.children[i])) rootOrder.set(page.children[i], i)
  }

  const stack: string[] = []
  for (let i = page.children.length - 1; i >= 0; i--) {
    stack.push(page.children[i], page.id)
  }

  const componentBackdropMemo = componentEffectIndex(doc)
  const componentHasBackdropOrSpecial = (componentId: string, active = new Set<string>()): boolean => {
    const cached = componentBackdropMemo.get(componentId)
    if (cached !== undefined) return cached
    if (active.has(componentId)) return true
    const master = doc.nodes[componentId]
    if (!master) return true
    active.add(componentId)
    const stack = [componentId]
    const seen = new Set<string>()
    let found = false
    while (stack.length) {
      const cid = stack.pop()!
      if (seen.has(cid)) continue
      seen.add(cid)
      const cn = doc.nodes[cid]
      if (!cn) { found = true; break }
      if ((cn.effects.length > 0 && hasVisibleBackdropEffect(cn)) || cn.spatial || cn.repeat ||
          (cn.instance && componentHasBackdropOrSpecial(cn.instance.componentId, active))) {
        found = true
        break
      }
      for (const ch of cn.children) stack.push(ch)
    }
    active.delete(componentId)
    componentBackdropMemo.set(componentId, found)
    return found
  }

  while (stack.length) {
    const parent = stack.pop()!
    const id = stack.pop()!
    if (parentById.get(id) !== undefined || parentById.size > nodeLimit) return null
    const node = doc.nodes[id]
    if (!node) return null
    parentById.set(id, parent)

    if (node.repeat || node.spatial || !indexPaintDependencies(doc,node,nonlocalInputs)) return null
    if (node.instance && componentHasBackdropOrSpecial(node.instance.componentId)) return null
    if (node.connector) {
      connectorNodeIds.add(id)
    }
    // Unchanged stationary masks outside changedIds/ancestors/descendants only
    // multiply pixels pointwise (`out(x,y) = child(x,y) * mask(x,y)`) and never
    // read neighboring pixels spatially, unlike `background-blur` and `glass`.
    if (node.effects.length > 0 && hasVisibleBackdropEffect(node)) {
      backdropReaderIds.add(id)
    }

    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i], id)
    }
  }

  return { topology: { parentById, backdropReaderIds, nonlocalInputs, connectorTargets, rootOrder }, connectorNodeIds }
}

function freshPageEntry(
  doc: DesignDocument,
  pageId: string,
  page: DesignDocument['pages'][number],
): PageTopologyEntry {
  const { endpoints, nodeCount } = sceneDependencies(doc)
  return {
    pageId,
    pageIds: doc.pages.map(p => p.id),
    pageChildren: doc.pages.map(p => p.children),
    scan: scanPageStructure(doc, pageId, page, nodeCount + 1, endpoints),
  }
}

/** Reuse a snapshot's page scan, inheriting it over topology-transparent
 * transition witnesses (same walk as `page-edit-scope.ts` / `allParents`). */
function pageTopologyEntry(
  doc: DesignDocument,
  pageId: string,
  page: DesignDocument['pages'][number],
): PageTopologyEntry {
  if (!immutableDocument(doc)) return freshPageEntry(doc, pageId, page)
  const cached = pageTopologyCache.get(doc)?.get(pageId)
  if (cached) return cached
  let entry: PageTopologyEntry | undefined
  let cursor = doc
  for (let hop = 0; hop < MAX_TOPOLOGY_HOPS; hop++) {
    const link = documentTransition(cursor)
    if (!link || link.structural || link.references) break
    const previous = link.before
    if (!immutableDocument(previous)) break
    const ids = documentTransitionNodeIds(previous, cursor)
    if (!ids || !visualTopologyMatches(previous, cursor, ids)) break
    const inherited = pageTopologyCache.get(previous)?.get(pageId)
    if (inherited && pagesStructurallyMatch(doc, inherited)) { entry = inherited; break }
    cursor = previous
  }
  if (!entry) entry = freshPageEntry(doc, pageId, page)
  let byPage = pageTopologyCache.get(doc)
  if (!byPage) {
    byPage = new Map()
    pageTopologyCache.set(doc, byPage)
  }
  byPage.set(pageId, entry)
  return entry
}

function localizedPageTopology(
  doc: DesignDocument,
  pageId: string,
  page: DesignDocument['pages'][number],
  changedIds: ReadonlySet<string>,
): PageGraphTopology | null {
  const { scan } = pageTopologyEntry(doc, pageId, page)
  if (!scan) return null
  if (scan.connectorNodeIds.size > 0) {
    for (const id of changedIds) {
      if (scan.connectorNodeIds.has(id)) return null
    }
  }
  return scan.topology
}

function validatePageGraph(
  doc: DesignDocument,
  pageId: string,
  topology: PageGraphTopology,
  changedIds: ReadonlySet<string>,
  requireLayoutResolved: boolean,
  layoutChangedIds: ReadonlySet<string>,
  memo: NodeDamageMemo,
): PageGraphScan | null {
  const { parentById, backdropReaderIds, connectorTargets } = topology

  // Every changed node must live on `pageId` and pass ancestor checks.
  const subtreeRoots = new Set<string>()
  for (const id of changedIds) {
    if (!parentById.has(id)) return null
    const node = doc.nodes[id]!
    if (
      hasMaskSemantic(node) ||
      node.booleanOperation != null ||
      node.component != null ||
      node.componentSet != null ||
      node.instance != null ||
      node.connector != null ||
      node.textPath != null ||
      hasVisibleBackdropEffect(node) ||
      memoHasUnboundedOrDynamicEffect(memo, node)
    ) {
      return null
    }

    let highestRetemplatingAncestor: string | undefined
    let cursor = parentById.get(id)
    let guard = 0
    while (cursor && cursor !== pageId) {
      if (++guard > 128) return null
      const anc = doc.nodes[cursor]
      if (!anc || topology.nonlocalInputs.has(anc.id)) return null
      if (
        hasMaskSemantic(anc) ||
        anc.booleanOperation != null ||
        anc.component != null ||
        anc.componentSet != null ||
        anc.instance != null ||
        anc.connector != null ||
        anc.textPath != null ||
        hasVisibleBackdropEffect(anc) ||
        memoHasUnboundedOrDynamicEffect(memo, anc)
      ) {
        return null
      }
      if (requireLayoutResolved && layoutChangedIds.has(id)) {
        if (
          (anc.layout && anc.layout.mode !== 'none') ||
          anc.sizing?.width === 'hug' ||
          anc.sizing?.height === 'hug' ||
          hasSketchSmartLayout(doc, anc)
        ) {
          return null
        }
      }
      if (hasVisibleForegroundRetemplatingEffect(anc)) {
        highestRetemplatingAncestor = cursor
      }
      cursor = parentById.get(cursor)
    }
    subtreeRoots.add(highestRetemplatingAncestor ?? id)
  }

  // Walk descendants of every changed node to validate masks/booleans/backdrop isolation.
  const affectedSubtreeIds = new Set<string>()
  for (const rootId of subtreeRoots) {
    const rootNode = doc.nodes[rootId]
    if (!rootNode) return null
    let isolatedAboveRoot = false
    let ancCursor = parentById.get(rootId)
    while (ancCursor && ancCursor !== pageId) {
      if (isIsolatedNode(doc.nodes[ancCursor])) {
        isolatedAboveRoot = true
        break
      }
      ancCursor = parentById.get(ancCursor)
    }

    const subIds: string[] = [rootId]
    const subIsolated: boolean[] = [isolatedAboveRoot]
    while (subIds.length) {
      const id = subIds.pop()!
      const isolatedAncestor = subIsolated.pop()!
      if (affectedSubtreeIds.has(id)) continue
      affectedSubtreeIds.add(id)
      const n = doc.nodes[id]
      if (!n) return null
      if (
        hasMaskSemantic(n) ||
        (id === rootId && n.booleanOperation != null) ||
        n.component != null ||
        n.componentSet != null ||
        n.instance != null ||
        n.connector != null ||
        n.textPath != null ||
        memoHasUnboundedOrDynamicEffect(memo, n)
      ) {
        return null
      }
      if (id !== rootId && (n.effects.length > 0 && hasVisibleBackdropKind(n, 'background-blur')) && !isolatedAncestor) {
        return null
      }
      if (connectorTargets.has(id) || topology.nonlocalInputs.has(id)) return null
      const childIsolated = isolatedAncestor || isIsolatedNode(n)
      for (const childId of n.children) {
        subIds.push(childId)
        subIsolated.push(childIsolated)
      }
    }
  }

  // Reject un-isolated unchanged glass readers on the page (non-local refraction).
  for (const readerId of backdropReaderIds) {
    if (affectedSubtreeIds.has(readerId)) continue
    const reader = doc.nodes[readerId]
    if (!reader || !reader.visible) continue
    if (reader.effects.length > 0 && hasVisibleBackdropKind(reader, 'glass')) {
      let isolated = false
      let cursor = parentById.get(readerId)
      while (cursor && cursor !== pageId) {
        if (isIsolatedNode(doc.nodes[cursor])) {
          isolated = true
          break
        }
        cursor = parentById.get(cursor)
      }
      if (!isolated) return null
    }
  }

  // Mark only ancestors of `subtreeRoots` and `backdropReaderIds` for scene traversal
  // so 9,000+ unchanged siblings never run matrix/bounds/WASM calls on the UI thread.
  const traverseIds = new Set<string>()
  const markAncestors = (startId: string) => {
    let cur: string | undefined = startId
    while (cur && cur !== pageId && !traverseIds.has(cur)) {
      traverseIds.add(cur)
      cur = parentById.get(cur)
    }
  }
  for (const id of subtreeRoots) markAncestors(id)
  for (const id of backdropReaderIds) {
    if (affectedSubtreeIds.has(id)) continue
    markAncestors(id)
  }
  // `traverseIds` is upward-closed, so the only page roots the scene walk can
  // reach are those whose parent is the page itself. Emit them in page order.
  const roots: string[] = []
  // A pure ancestor contributes only its transform. Group the already
  // certified edges by parent so a one-leaf edit never walks a 50k-sibling
  // array on every pointer sample. Preserve the parent's paint order for
  // multiple paths. Full affected and backdrop subtrees still visit every child.
  const directChildren = new Map<string, string[]>()
  for (const id of traverseIds) {
    const parent = parentById.get(id)
    if (parent === pageId) roots.push(id)
    else if (parent && doc.nodes[parent].children.length >= 64) {
      const list = directChildren.get(parent)
      if (list) list.push(id)
      else directChildren.set(parent, [id])
    }
  }
  for (const [parent, relevant] of directChildren) {
    if (relevant.length < 2) continue
    const children = doc.nodes[parent].children
    // Dense walks are cheaper in their original order and use no sort.
    if (relevant.length * 4 >= children.length || !immutableDocument(doc) || children.length > 65536) {
      directChildren.delete(parent)
      continue
    }
    let order = childRanks.get(children)
    if (!order) {
      order = new Map()
      for (let i = 0; i < children.length; i++) order.set(children[i], i)
      childRanks.set(children, order)
    }
    const ranks = order
    relevant.sort((a, b) => (ranks.get(a) ?? -1) - (ranks.get(b) ?? -1))
  }
  const traverseRoots = roots.sort(
    (a, b) => (topology.rootOrder.get(a) ?? -1) - (topology.rootOrder.get(b) ?? -1),
  )

  return { ...topology, subtreeRoots, traverseIds, traverseRoots, directChildren, affectedSubtreeIds }
}

type CollectedEntries = {
  /** Flat `[x, y, width, height, padWithoutBackdrop]` per affected entry in
   * post-order, identical to the former `affected` array order. */
  pads: number[]
  backdropReaders: SceneEntry[]
}

function collectRelevantSceneEntries(
  doc: DesignDocument,
  pageId: string,
  scan: PageGraphScan,
  memo: NodeDamageMemo,
  includeHiddenAffected = false,
): CollectedEntries | null {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return null

  const pads: number[] = []
  const backdropReaders: SceneEntry[] = []
  let aborted = false

  const computeNodeBounds = (n: DesignNode, wm: Matrix): Bounds | null => {
    if (!wm.every(Number.isFinite) || !Number.isFinite(n.width) || !Number.isFinite(n.height)) return null
    let b: Bounds | null = null
    if (n.network || n.vectorGeometry || n.textPath || n.pathOffset) {
      b = kernelBounds(n, wm)
      if (!b) {
        if (n.vectorGeometry || n.textPath || n.pathOffset) return null
        const localPoints = [...n.network!.vertices, ...n.network!.edges.flatMap(e => [e.c1, e.c2].filter((p): p is Point => !!p))]
        b = bounds((localPoints.length ? localPoints : [{ x: 0, y: 0 }]).map(p => apply(wm, p)))
      }
    } else {
      // Same four `boxPoints` corners through `apply`, without point arrays.
      const right = 0 + n.width
      const bottom = 0 + n.height
      const a = wm[0], c = wm[2], e = wm[4], b1 = wm[1], d = wm[3], f = wm[5]
      const x0 = a * 0 + c * 0 + e
      const y0 = b1 * 0 + d * 0 + f
      const x1 = a * right + c * 0 + e
      const y1 = b1 * right + d * 0 + f
      const x2 = a * right + c * bottom + e
      const y2 = b1 * right + d * bottom + f
      const x3 = a * 0 + c * bottom + e
      const y3 = b1 * 0 + d * bottom + f
      const x = Math.min(x0, x1, x2, x3)
      const y = Math.min(y0, y1, y2, y3)
      const maxX = Math.max(x0, x1, x2, x3)
      const maxY = Math.max(y0, y1, y2, y3)
      b = { x, y, width: maxX - x, height: maxY - y }
    }
    if (n.kind === 'text' && n.text) {
      const ink = kernelTextInkBounds(n, wm)
      if (!ink) return null
      if ('bounds' in ink) {
        b = unionBounds([b, ink.bounds])
      }
    }
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.width) || !Number.isFinite(b.height)) return null
    return b
  }

  const visit = (
    id: string,
    m: Matrix,
    locked: boolean,
    inAffectedSubtree: boolean,
    inBackdropSubtree: boolean,
    ancestorHidden: boolean,
    ancHalo: number,
    ancValid: boolean,
  ): Bounds | null => {
    if (aborted) return null
    if (!inAffectedSubtree && !inBackdropSubtree && !scan.traverseIds.has(id)) return null
    const isAffectedNow = inAffectedSubtree || scan.subtreeRoots.has(id)
    const isBackdropNow = inBackdropSubtree || (!isAffectedNow && scan.backdropReaderIds.has(id))

    const n = doc.nodes[id]
    if (!n) return null
    const hidden = ancestorHidden || !n.visible
    if (hidden && !(includeHiddenAffected && isAffectedNow)) return null

    const t = n.transform
    const wm: Matrix = [
      m[0] * t[0] + m[2] * t[1],
      m[1] * t[0] + m[3] * t[1],
      m[0] * t[2] + m[2] * t[3],
      m[1] * t[2] + m[3] * t[3],
      m[0] * t[4] + m[2] * t[5] + m[4],
      m[1] * t[4] + m[3] * t[5] + m[5],
    ]
    if (!wm.every(Number.isFinite)) {
      aborted = true
      return null
    }
    const scale = matrixWorldScale(wm)
    const nodeLocked = locked || n.locked

    // Fold `ancestorForegroundEffectHalo` into the traversal: validate this
    // node as an ancestor and extend the running top-down effect total once.
    let childHalo = ancHalo
    let childValid = ancValid
    if (n.children.length > 0 && ancValid) {
      if (memoHasUnboundedOrDynamicEffect(memo, n) || !Number.isFinite(scale) || scale < 0) {
        childValid = false
      } else {
        const bases = memoForegroundEffectBases(memo, n)
        for (let i = 0; i < bases.length; i++) {
          const step = bases[i] * Math.max(1, scale)
          if (!Number.isFinite(step) || step < 0) {
            childValid = false
            break
          }
          childHalo += step
        }
      }
    }

    if (!isAffectedNow && !isBackdropNow) {
      // Pure ancestor of a target subtree: propagate world transform without computing sibling bounds.
      for (const childId of scan.directChildren.get(id) ?? n.children) {
        visit(childId, wm, nodeLocked, false, false, hidden, childHalo, childValid)
        if (aborted) return null
      }
      return null
    }

    const ownBounds = computeNodeBounds(n, wm)
    if (!ownBounds) {
      aborted = true
      return null
    }
    let entryBounds = ownBounds
    if (n.children.length) {
      const groupUnion = n.kind === 'group' && !hasSketchSmartLayout(doc, n)
      let any = false
      let ux = Infinity, uy = Infinity, ur = -Infinity, ub = -Infinity
      for (const childId of n.children) {
        const cb = visit(childId, wm, nodeLocked, isAffectedNow, isBackdropNow, hidden, childHalo, childValid)
        if (aborted) return null
        if (cb && groupUnion) {
          any = true
          ux = Math.min(ux, cb.x, cb.x + cb.width)
          uy = Math.min(uy, cb.y, cb.y + cb.height)
          ur = Math.max(ur, cb.x, cb.x + cb.width)
          ub = Math.max(ub, cb.y, cb.y + cb.height)
        }
      }
      if (any) entryBounds = { x: ux, y: uy, width: ur - ux, height: ub - uy }
    }

    if (isAffectedNow) {
      if (!ancValid) {
        aborted = true
        return null
      }
      const localHalo = memoNodeLocalHalo(memo, n)
      if (localHalo === null) {
        aborted = true
        return null
      }
      if (!Number.isFinite(scale) || scale < 0) {
        aborted = true
        return null
      }
      const scaledBase = Math.max(2, BASE_HALO_PAD * scale)
      const p0 = (localHalo - BASE_HALO_PAD) * Math.max(1e-6, scale) + scaledBase + ancHalo
      pads.push(entryBounds.x, entryBounds.y, entryBounds.width, entryBounds.height, p0)
    }
    if (scan.backdropReaderIds.size > 0 && scan.backdropReaderIds.has(id) && !scan.affectedSubtreeIds.has(id) && !hidden) {
      const ancestors: string[] = []
      let cursor = scan.parentById.get(id)
      while (cursor && cursor !== pageId) {
        ancestors.push(cursor)
        cursor = scan.parentById.get(cursor)
      }
      ancestors.reverse()
      backdropReaders.push({
        id,
        parent: scan.parentById.get(id) ?? pageId,
        matrix: wm,
        bounds: entryBounds,
        depth: ancestors.length,
        ancestors,
        rootId: ancestors[0] ?? id,
        locked: nodeLocked,
      })
    }
    return entryBounds
  }

  for (const rootId of scan.traverseRoots) {
    visit(rootId, identity(), false, false, false, false, 0, true)
    if (aborted) return null
  }
  return { pads, backdropReaders }
}

/**
 * Compute conservative world-space damage bounds when transitioning between two
 * immutable `DesignDocument` snapshots (`prevDoc` -> `nextDoc`) on `pageId`.
 *
 * Returns `null` whenever full invalidation is required so callers fall back to
 * the exact existing path without risking stale pixels.
 */
export function computeLocalizedDocumentDamage(
  prevDoc: DesignDocument,
  nextDoc: DesignDocument,
  pageId: string,
): Bounds | null {
  if (!prevDoc || !nextDoc || prevDoc === nextDoc || prevDoc.id !== nextDoc.id) return null
  if (prevDoc.schemaVersion !== nextDoc.schemaVersion) return null
  if ((prevDoc.rasterProfile || '') !== (nextDoc.rasterProfile || '')) return null
  if (!equalValue(prevDoc.colorManagement, nextDoc.colorManagement)) return null
  if (!equalValue(prevDoc.fonts, nextDoc.fonts)) return null
  if (!equalValue(prevDoc.designSystem, nextDoc.designSystem)) return null
  if (
    !equalValue(prevDoc.animations, nextDoc.animations) ||
    (prevDoc.animations?.length ?? 0) > 0 ||
    (nextDoc.animations?.length ?? 0) > 0
  ) {
    return null
  }

  for (const document of [prevDoc, nextDoc]) {
    for (const key in document) {
      if (!Object.hasOwn(document, key) || allowedRootDiffKeys.has(key)) continue
      const left = (prevDoc as unknown as Record<string, unknown>)[key]
      const right = (nextDoc as unknown as Record<string, unknown>)[key]
      if (left !== right && !equalValue(left, right)) return null
    }
  }

  const prevPage = prevDoc.pages.find(page => page.id === pageId)
  const nextPage = nextDoc.pages.find(page => page.id === pageId)
  if (!prevPage || !nextPage) return null
  if (prevPage.background !== nextPage.background || !equalValue(prevPage.variableModes, nextPage.variableModes)) return null
  const changedIds: string[] = []
  const layoutChangedIds = new Set<string>()
  if (!sameChildList(prevPage.children, nextPage.children)) {
    const displacedRoots = displacedChildPermutationIds(prevPage.children, nextPage.children)
    if (!displacedRoots) return null
    for (const rootId of prevPage.children) {
      if (!prevDoc.nodes[rootId] || !nextDoc.nodes[rootId]) return null
    }
    for (const rootId of displacedRoots) {
      const rn = prevDoc.nodes[rootId], nn = nextDoc.nodes[rootId]
      if (!rn || !nn || hasMaskSemantic(rn) || hasMaskSemantic(nn)) return null
    }
    for (const id of displacedRoots) changedIds.push(id)
  }

  const rawDiff = peekChangedNodes(prevDoc, nextDoc)
  for (const id of Object.keys(rawDiff)) {
    const prevNode = prevDoc.nodes[id]
    const nextNode = nextDoc.nodes[id]
    // Any node insertion or deletion falls back to full invalidation.
    if (!prevNode || !nextNode) return null
    let childOrderOnly = false
    if (!sameChildList(prevNode.children, nextNode.children)) {
      if ((prevNode.layout && prevNode.layout.mode !== 'none') ||
          (nextNode.layout && nextNode.layout.mode !== 'none') ||
          hasSketchSmartLayout(prevDoc, prevNode) ||
          hasSketchSmartLayout(nextDoc, nextNode) ||
          prevNode.booleanOperation != null ||
          nextNode.booleanOperation != null) {
        return null
      }
      for (const cid of prevNode.children) {
        if (!prevDoc.nodes[cid] || !nextDoc.nodes[cid]) return null
      }
      const displaced = displacedChildPermutationIds(prevNode.children, nextNode.children)
      if (!displaced) return null
      for (const cid of displaced) {
        const cn = prevDoc.nodes[cid], nn = nextDoc.nodes[cid]
        if (!cn || !nn || hasMaskSemantic(cn) || hasMaskSemantic(nn)) return null
      }
      for (const cid of displaced) changedIds.push(cid)
      const prevKeys = Object.keys(prevNode), nextKeys = Object.keys(nextNode)
      childOrderOnly = prevKeys.length === nextKeys.length &&
        nextKeys.every(k => k === 'children' || Object.is(prevNode[k as keyof DesignNode], nextNode[k as keyof DesignNode]))
    }
    if (childOrderOnly || equalValue(prevNode, nextNode)) continue
    changedIds.push(id)
    if (
      layoutSensitiveKeys.some(k => k !== 'children' && prevNode[k] !== nextNode[k]) ||
      prevNode.strokes !== nextNode.strokes
    ) {
      layoutChangedIds.add(id)
    }
  }

  if (changedIds.length === 0 || changedIds.length > MAX_LOCALIZED_DAMAGE_NODES) return null

  const changedSet = new Set(changedIds)
  // Both revisions are checked symmetrically so undo/redo produces identical bounds.
  const requireLayoutResolved = !immutableDocument(prevDoc) || !immutableDocument(nextDoc)
  const memo = createNodeDamageMemo()
  const prevTopology = localizedPageTopology(prevDoc, pageId, prevPage, changedSet)
  if (!prevTopology) return null
  // Node identity and child order are unchanged across this transition, so the
  // second revision reuses the first revision's parent links and page scan.
  const nextTopology = sameTopologyTransition(prevDoc, nextDoc) && visualTopologyMatches(prevDoc,nextDoc,changedSet)
    ? prevTopology
    : localizedPageTopology(nextDoc, pageId, nextPage, changedSet)
  if (!nextTopology) return null
  const prevScan = validatePageGraph(prevDoc, pageId, prevTopology, changedSet, requireLayoutResolved, layoutChangedIds, memo)
  if (!prevScan) return null
  const nextScan = validatePageGraph(nextDoc, pageId, nextTopology, changedSet, requireLayoutResolved, layoutChangedIds, memo)
  if (!nextScan) return null

  let prevCollected = collectRelevantSceneEntries(prevDoc, pageId, prevScan, memo, false)
  let nextCollected = collectRelevantSceneEntries(nextDoc, pageId, nextScan, memo, false)
  if (!prevCollected || !nextCollected) return null

  if (prevCollected.pads.length === 0 && nextCollected.pads.length === 0) {
    prevCollected = collectRelevantSceneEntries(prevDoc, pageId, prevScan, memo, true)
    nextCollected = collectRelevantSceneEntries(nextDoc, pageId, nextScan, memo, true)
    if (!prevCollected || !nextCollected) return null
    if (prevCollected.pads.length === 0 && nextCollected.pads.length === 0) return null
  }

  const backdropPad = Math.max(
    pageBackdropPadding(prevDoc, prevCollected.backdropReaders),
    pageBackdropPadding(nextDoc, nextCollected.backdropReaders),
  )
  if (!Number.isFinite(backdropPad) || backdropPad < 0) return null

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const accumulatePads = (pads: readonly number[]): boolean => {
    for (let i = 0; i < pads.length; i += 5) {
      const x = pads[i], y = pads[i + 1], width = pads[i + 2], height = pads[i + 3]
      const pad = pads[i + 4] + backdropPad
      if (!Number.isFinite(pad) || pad < 0) return false

      const left = x - pad
      const top = y - pad
      const right = x + width + pad
      const bottom = y + height + pad
      if (
        !Number.isFinite(left) || Math.abs(left) > MAX_SAFE_WORLD_COORD ||
        !Number.isFinite(top) || Math.abs(top) > MAX_SAFE_WORLD_COORD ||
        !Number.isFinite(right) || Math.abs(right) > MAX_SAFE_WORLD_COORD ||
        !Number.isFinite(bottom) || Math.abs(bottom) > MAX_SAFE_WORLD_COORD ||
        right < left ||
        bottom < top
      ) {
        return false
      }
      if (left < minX) minX = left
      if (top < minY) minY = top
      if (right > maxX) maxX = right
      if (bottom > maxY) maxY = bottom
    }
    return true
  }

  if (!accumulatePads(prevCollected.pads) || !accumulatePads(nextCollected.pads)) return null
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null
  }

  const candidateDamage: Bounds = {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  }

  // Reject if any unchanged foreground backdrop-reader (`background-blur` / `glass` / `mask`)
  // overlaps the candidate damage rect in either revision.
  for (const [doc, collected] of [
    [prevDoc, prevCollected],
    [nextDoc, nextCollected],
  ] as const) {
    for (const readerEntry of collected.backdropReaders) {
      const reader = doc.nodes[readerEntry.id]
      if (!reader) return null
      const readerHalo = memoNodeLocalHalo(memo, reader)
      if (readerHalo === null) return null
      const scale = matrixWorldScale(readerEntry.matrix)
      if (!Number.isFinite(scale) || scale < 0) return null
      const pad = readerHalo * Math.max(1e-6, scale)
      const expandedReader: Bounds = {
        x: readerEntry.bounds.x - pad,
        y: readerEntry.bounds.y - pad,
        width: readerEntry.bounds.width + pad * 2,
        height: readerEntry.bounds.height + pad * 2,
      }
      if (intersects(expandedReader, candidateDamage)) return null
    }
  }

  return candidateDamage
}

/**
 * Returns `true` iff `tile` (including its `gutterPx` / filter margin in device
 * pixels mapped to world coordinates) is strictly disjoint from `damageWorld`.
 */
export function tileOutsideDamage(
  tile: Pick<RasterTile, 'x' | 'y' | 'width' | 'height' | 'zoom' | 'phaseX' | 'phaseY' | 'gutter'>,
  damageWorld: Bounds,
  gutterPx?: number,
): boolean {
  const margin = gutterPx ?? Math.max(2, tile.gutter ?? 1)
  const phaseX = tile.phaseX || 0
  const phaseY = tile.phaseY || 0
  if (
    !(tile.zoom > 0) ||
    tile.width <= 0 ||
    tile.height <= 0 ||
    damageWorld.width < 0 ||
    damageWorld.height < 0 ||
    margin < 0 ||
    !Number.isFinite(tile.x) || !Number.isFinite(tile.y) ||
    !Number.isFinite(tile.width) || !Number.isFinite(tile.height) ||
    !Number.isFinite(tile.zoom) || !Number.isFinite(phaseX) || !Number.isFinite(phaseY) ||
    !Number.isFinite(margin) || !Number.isFinite(damageWorld.x) || !Number.isFinite(damageWorld.y) ||
    !Number.isFinite(damageWorld.width) || !Number.isFinite(damageWorld.height)
  ) {
    return false
  }

  const tileLeft = (tile.x - phaseX - margin) / tile.zoom
  const tileTop = (tile.y - phaseY - margin) / tile.zoom
  const tileRight = tileLeft + (tile.width + 2 * margin) / tile.zoom
  const tileBottom = tileTop + (tile.height + 2 * margin) / tile.zoom
  if (!Number.isFinite(tileLeft) || !Number.isFinite(tileTop) || !Number.isFinite(tileRight) || !Number.isFinite(tileBottom)) return false

  const damageRight = damageWorld.x + damageWorld.width
  const damageBottom = damageWorld.y + damageWorld.height
  return (
    tileRight < damageWorld.x ||
    tileLeft > damageRight ||
    tileBottom < damageWorld.y ||
    tileTop > damageBottom
  )
}
