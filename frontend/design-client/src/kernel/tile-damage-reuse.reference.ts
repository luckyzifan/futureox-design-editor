// Verbatim pre-#1507 algorithm kept only as the exactness oracle for the
// equality sweep in `tile-damage-reuse-equality.test.ts`. Not imported by app code.
import { equalValue, peekChangedNodes } from '../document-patch'
import { apply, bounds, boxPoints, intersects, multiply, unionBounds, type SceneEntry } from '../geometry'
import { immutableDocument } from '../immutable-document'
import { identity, supportsIndividualStrokes, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Point } from '../model'
import { hasSketchSmartLayout } from '../page-edit-scope'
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
]

function sameChildList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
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

function hasMaskSemantic(node: DesignNode): boolean {
  return node.mask || node.maskChain != null || node.sketchFade != null
}

function hasVisibleBackdropKind(node: DesignNode, kind: 'background-blur' | 'glass'): boolean {
  return node.effects.some(effect => effect.visible && effect.kind === kind)
}

function hasVisibleBackdropEffect(node: DesignNode): boolean {
  return node.effects.some(effect => effect.visible && (effect.kind === 'background-blur' || effect.kind === 'glass'))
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

function ancestorForegroundEffectHalo(doc: DesignDocument, entry: SceneEntry, matrixById: ReadonlyMap<string, Matrix>): number | null {
  let total = 0
  for (const ancId of entry.ancestors) {
    const anc = doc.nodes[ancId]
    if (!anc) continue
    if (hasUnboundedOrDynamicEffect(anc)) return null
    const wm = matrixById.get(ancId)
    const scale = wm ? matrixWorldScale(wm) : 1
    if (!Number.isFinite(scale) || scale < 0) return null
    for (const effect of anc.effects) {
      if (!effect.visible || effect.kind === 'background-blur' || effect.kind === 'glass') continue
      const step = effectLocalHalo(anc, effect) * Math.max(1, scale)
      if (!Number.isFinite(step) || step < 0) return null
      total += step
    }
  }
  return total
}

type PageGraphScan = {
  parentById: Map<string, string>
  subtreeRoots: Set<string>
  backdropReaderIds: Set<string>
  traverseIds: Set<string>
  affectedSubtreeIds: Set<string>
}

function scanPageGraph(
  doc: DesignDocument,
  pageId: string,
  changedIds: ReadonlySet<string>,
  requireLayoutResolved: boolean,
  layoutChangedIds: ReadonlySet<string>,
): PageGraphScan | null {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return null

  // Any page-root mask can clip subsequent root siblings across the page.
  for (const rootId of page.children) {
    const root = doc.nodes[rootId]
    if (!root || hasMaskSemantic(root)) return null
  }

  const parentById = new Map<string, string>()
  const visited = new Set<string>()
  const backdropReaderIds = new Set<string>()
  const connectorTargets = new Set<string>()
  const nodeLimit = Object.keys(doc.nodes).length + 1

  const stack: { id: string; parent: string }[] = []
  for (let i = page.children.length - 1; i >= 0; i--) {
    stack.push({ id: page.children[i], parent: page.id })
  }

  const componentBackdropMemo = new Map<string, boolean>()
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
      if (hasVisibleBackdropEffect(cn) || cn.spatial || cn.repeat ||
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
    const { id, parent } = stack.pop()!
    if (visited.has(id) || visited.size > nodeLimit) return null
    visited.add(id)
    const node = doc.nodes[id]
    if (!node) return null
    parentById.set(id, parent)

    if (node.repeat || node.spatial) return null
    if (node.instance && componentHasBackdropOrSpecial(node.instance.componentId)) return null
    if (node.connector) {
      if (changedIds.has(id)) return null
      if (node.connector.from.nodeId) connectorTargets.add(node.connector.from.nodeId)
      if (node.connector.to.nodeId) connectorTargets.add(node.connector.to.nodeId)
    }
    // Unchanged stationary masks outside changedIds/ancestors/descendants only
    // multiply pixels pointwise (`out(x,y) = child(x,y) * mask(x,y)`) and never
    // read neighboring pixels spatially, unlike `background-blur` and `glass`.
    if (hasVisibleBackdropEffect(node)) {
      backdropReaderIds.add(id)
    }

    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ id: node.children[i], parent: id })
    }
  }

  // Also check connectors on other pages that might reference edited nodes.
  for (const otherPage of doc.pages) {
    if (otherPage.id === pageId) continue
    const otherStack = [...otherPage.children]
    const otherSeen = new Set<string>()
    while (otherStack.length) {
      const id = otherStack.pop()!
      if (otherSeen.has(id)) continue
      otherSeen.add(id)
      const n = doc.nodes[id]
      if (!n) continue
      if (n.connector) {
        if (n.connector.from.nodeId) connectorTargets.add(n.connector.from.nodeId)
        if (n.connector.to.nodeId) connectorTargets.add(n.connector.to.nodeId)
      }
      for (const child of n.children) otherStack.push(child)
    }
  }

  // Every changed node must live on `pageId` and pass ancestor checks.
  const subtreeRoots = new Set<string>()
  for (const id of changedIds) {
    if (!visited.has(id)) return null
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
      hasUnboundedOrDynamicEffect(node)
    ) {
      return null
    }

    let highestRetemplatingAncestor: string | undefined
    let cursor = parentById.get(id)
    let guard = 0
    while (cursor && cursor !== page.id) {
      if (++guard > 128) return null
      const anc = doc.nodes[cursor]
      if (!anc) return null
      if (
        hasMaskSemantic(anc) ||
        anc.booleanOperation != null ||
        anc.component != null ||
        anc.componentSet != null ||
        anc.instance != null ||
        anc.connector != null ||
        anc.textPath != null ||
        hasVisibleBackdropEffect(anc) ||
        hasUnboundedOrDynamicEffect(anc)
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
    while (ancCursor && ancCursor !== page.id) {
      if (isIsolatedNode(doc.nodes[ancCursor])) {
        isolatedAboveRoot = true
        break
      }
      ancCursor = parentById.get(ancCursor)
    }

    const subStack: { id: string; isolatedAncestor: boolean }[] = [
      { id: rootId, isolatedAncestor: isolatedAboveRoot },
    ]
    while (subStack.length) {
      const { id, isolatedAncestor } = subStack.pop()!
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
        hasUnboundedOrDynamicEffect(n)
      ) {
        return null
      }
      if (id !== rootId && hasVisibleBackdropKind(n, 'background-blur') && !isolatedAncestor) {
        return null
      }
      if (connectorTargets.has(id)) return null
      const childIsolated = isolatedAncestor || isIsolatedNode(n)
      for (const childId of n.children) {
        subStack.push({ id: childId, isolatedAncestor: childIsolated })
      }
    }
  }

  // Reject un-isolated unchanged glass readers on the page (non-local refraction).
  for (const readerId of backdropReaderIds) {
    if (affectedSubtreeIds.has(readerId)) continue
    const reader = doc.nodes[readerId]
    if (!reader || !reader.visible) continue
    if (hasVisibleBackdropKind(reader, 'glass')) {
      let isolated = false
      let cursor = parentById.get(readerId)
      while (cursor && cursor !== page.id) {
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
    while (cur && cur !== page.id && !traverseIds.has(cur)) {
      traverseIds.add(cur)
      cur = parentById.get(cur)
    }
  }
  for (const id of subtreeRoots) markAncestors(id)
  for (const id of backdropReaderIds) {
    if (affectedSubtreeIds.has(id)) continue
    markAncestors(id)
  }

  return { parentById, subtreeRoots, backdropReaderIds, traverseIds, affectedSubtreeIds }
}

type CollectedEntries = {
  affected: SceneEntry[]
  backdropReaders: SceneEntry[]
  matrixById: Map<string, Matrix>
}

function collectRelevantSceneEntries(
  doc: DesignDocument,
  pageId: string,
  scan: PageGraphScan,
  includeHiddenAffected = false,
): CollectedEntries | null {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return null

  const affected: SceneEntry[] = []
  const backdropReaders: SceneEntry[] = []
  const matrixById = new Map<string, Matrix>()
  let aborted = false

  type Lineage = { id: string; parent: Lineage | undefined; depth: number; rootId: string }

  const computeNodeBounds = (n: DesignNode, wm: Matrix): Bounds | null => {
    if (!wm.every(Number.isFinite) || !Number.isFinite(n.width) || !Number.isFinite(n.height)) return null
    let b = (n.network || n.vectorGeometry || n.textPath || n.pathOffset) ? kernelBounds(n, wm) : null
    if (!b && (n.vectorGeometry || n.textPath || n.pathOffset)) {
      return null
    }
    if (!b) {
      const localPoints = n.network
        ? [...n.network.vertices, ...n.network.edges.flatMap(e => [e.c1, e.c2].filter((p): p is Point => !!p))]
        : boxPoints({ x: 0, y: 0, width: n.width, height: n.height })
      b = bounds((localPoints.length ? localPoints : [{ x: 0, y: 0 }]).map(p => apply(wm, p)))
    }
    if (n.kind === 'text' && n.text) {
      const ink = kernelTextInkBounds(n, wm)
      if (!ink) return null
      if ('bounds' in ink) {
        b = unionBounds([b, ink.bounds])
      }
    }
    if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null
    return b
  }

  const visit = (
    id: string,
    parent: string,
    m: Matrix,
    lineage: Lineage | undefined,
    locked: boolean,
    inAffectedSubtree: boolean,
    inBackdropSubtree: boolean,
    ancestorHidden: boolean,
  ): Bounds | null => {
    if (aborted) return null
    const isAffectedNow = inAffectedSubtree || scan.subtreeRoots.has(id)
    const isBackdropNow = inBackdropSubtree || (!isAffectedNow && scan.backdropReaderIds.has(id))
    if (!isAffectedNow && !isBackdropNow && !scan.traverseIds.has(id)) return null

    const n = doc.nodes[id]
    if (!n) return null
    const hidden = ancestorHidden || !n.visible
    if (hidden && !(includeHiddenAffected && isAffectedNow)) return null

    const wm = multiply(m, n.transform)
    if (!wm.every(Number.isFinite)) {
      aborted = true
      return null
    }
    matrixById.set(id, wm)

    const depth = lineage?.depth ?? 0
    const rootId = lineage?.rootId ?? id

    if (!isAffectedNow && !isBackdropNow) {
      // Pure ancestor of a target subtree: propagate world transform without computing sibling bounds.
      const childLineage: Lineage = { id, parent: lineage, depth: depth + 1, rootId }
      for (const childId of n.children) {
        visit(childId, id, wm, childLineage, locked || n.locked, false, false, hidden)
        if (aborted) return null
      }
      return null
    }

    const ownBounds = computeNodeBounds(n, wm)
    if (!ownBounds) {
      aborted = true
      return null
    }

    let ancestorIds: string[] | undefined
    const entry: SceneEntry = {
      id,
      parent,
      matrix: wm,
      bounds: ownBounds,
      depth,
      rootId,
      get ancestors() {
        if (!ancestorIds) {
          ancestorIds = new Array<string>(depth)
          let index = depth
          for (let link = lineage; link; link = link.parent) ancestorIds[--index] = link.id
        }
        return ancestorIds
      },
      locked: locked || n.locked,
      ...(hidden ? { hidden: true } : {}),
    }

    if (n.children.length) {
      const childLineage: Lineage = { id, parent: lineage, depth: depth + 1, rootId }
      const childBounds: Bounds[] = []
      for (const childId of n.children) {
        const cb = visit(childId, id, wm, childLineage, locked || n.locked, isAffectedNow, isBackdropNow, hidden)
        if (aborted) return null
        if (cb) childBounds.push(cb)
      }
      if (n.kind === 'group' && !hasSketchSmartLayout(doc, n) && childBounds.length) {
        entry.bounds = unionBounds(childBounds)
      }
    }

    if (isAffectedNow) affected.push(entry)
    if (scan.backdropReaderIds.has(id) && !scan.affectedSubtreeIds.has(id) && !hidden) {
      backdropReaders.push(entry)
    }
    return entry.bounds
  }

  for (const rootId of page.children) {
    visit(rootId, page.id, identity(), undefined, false, false, false, false)
    if (aborted) return null
  }
  return { affected, backdropReaders, matrixById }
}

/**
 * Compute conservative world-space damage bounds when transitioning between two
 * immutable `DesignDocument` snapshots (`prevDoc` -> `nextDoc`) on `pageId`.
 *
 * Returns `null` whenever full invalidation is required so callers fall back to
 * the exact existing path without risking stale pixels.
 */
export function computeLocalizedDocumentDamageReference(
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

  for (const key of new Set([...Object.keys(prevDoc), ...Object.keys(nextDoc)])) {
    if (allowedRootDiffKeys.has(key)) continue
    const left = (prevDoc as unknown as Record<string, unknown>)[key]
    const right = (nextDoc as unknown as Record<string, unknown>)[key]
    if (left !== right && !equalValue(left, right)) return null
  }

  const prevPage = prevDoc.pages.find(page => page.id === pageId)
  const nextPage = nextDoc.pages.find(page => page.id === pageId)
  if (!prevPage || !nextPage) return null
  if (prevPage.background !== nextPage.background) return null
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
      childOrderOnly = Object.keys(prevNode).length === Object.keys(nextNode).length &&
        Object.keys(nextNode).every(k => k === 'children' || Object.is(prevNode[k as keyof DesignNode], nextNode[k as keyof DesignNode]))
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
  const prevScan = scanPageGraph(prevDoc, pageId, changedSet, requireLayoutResolved, layoutChangedIds)
  if (!prevScan) return null
  const nextScan = scanPageGraph(nextDoc, pageId, changedSet, requireLayoutResolved, layoutChangedIds)
  if (!nextScan) return null

  let prevCollected = collectRelevantSceneEntries(prevDoc, pageId, prevScan, false)
  let nextCollected = collectRelevantSceneEntries(nextDoc, pageId, nextScan, false)
  if (!prevCollected || !nextCollected) return null

  if (prevCollected.affected.length === 0 && nextCollected.affected.length === 0) {
    prevCollected = collectRelevantSceneEntries(prevDoc, pageId, prevScan, true)
    nextCollected = collectRelevantSceneEntries(nextDoc, pageId, nextScan, true)
    if (!prevCollected || !nextCollected) return null
    if (prevCollected.affected.length === 0 && nextCollected.affected.length === 0) return null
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

  const accumulate = (doc: DesignDocument, collected: CollectedEntries): boolean => {
    for (const entry of collected.affected) {
      const node = doc.nodes[entry.id]
      if (!node) return false
      const localHalo = nodeLocalHalo(node)
      if (localHalo === null) return false
      const ancHalo = ancestorForegroundEffectHalo(doc, entry, collected.matrixById)
      if (ancHalo === null) return false
      const scale = matrixWorldScale(entry.matrix)
      if (!Number.isFinite(scale) || scale < 0) return false
      const scaledBase = Math.max(2, BASE_HALO_PAD * scale)
      const pad = (localHalo - BASE_HALO_PAD) * Math.max(1e-6, scale) + scaledBase + ancHalo + backdropPad
      if (!Number.isFinite(pad) || pad < 0) return false

      const { x, y, width, height } = entry.bounds
      const left = x - pad
      const top = y - pad
      const right = x + width + pad
      const bottom = y + height + pad
      if (
        ![left, top, right, bottom].every(v => Number.isFinite(v) && Math.abs(v) <= MAX_SAFE_WORLD_COORD) ||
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

  if (!accumulate(prevDoc, prevCollected) || !accumulate(nextDoc, nextCollected)) return null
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
      const readerHalo = nodeLocalHalo(reader)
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
    ![
      tile.x,
      tile.y,
      tile.width,
      tile.height,
      tile.zoom,
      phaseX,
      phaseY,
      margin,
      damageWorld.x,
      damageWorld.y,
      damageWorld.width,
      damageWorld.height,
    ].every(Number.isFinite)
  ) {
    return false
  }

  const tileLeft = (tile.x - phaseX - margin) / tile.zoom
  const tileTop = (tile.y - phaseY - margin) / tile.zoom
  const tileRight = tileLeft + (tile.width + 2 * margin) / tile.zoom
  const tileBottom = tileTop + (tile.height + 2 * margin) / tile.zoom
  if (![tileLeft, tileTop, tileRight, tileBottom].every(Number.isFinite)) return false

  const damageRight = damageWorld.x + damageWorld.width
  const damageBottom = damageWorld.y + damageWorld.height
  return (
    tileRight < damageWorld.x ||
    tileLeft > damageRight ||
    tileBottom < damageWorld.y ||
    tileTop > damageBottom
  )
}
