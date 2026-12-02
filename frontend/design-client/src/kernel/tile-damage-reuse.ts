import { equalValue, peekChangedNodes } from '../document-patch'
import { apply, bounds, boxPoints, intersects, multiply, unionBounds, type SceneEntry } from '../geometry'
import { immutableDocument } from '../immutable-document'
import { identity, supportsIndividualStrokes, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Point } from '../model'
import { hasSketchSmartLayout } from '../page-edit-scope'
import { maximumStrokeWidth } from '../stroke-profile'
import { pageBackdropPadding } from './interaction-layers'
import { kernelBounds } from './picking'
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

function hasMaskSemantic(node: DesignNode): boolean {
  return node.mask || node.maskType != null || node.maskChain != null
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

function nodeLocalHalo(node: DesignNode): number | null {
  if (!effectsAreKnown(node.effects)) return null
  if (node.vectorBrush || (node as { dynamicStroke?: unknown }).dynamicStroke) return null
  const individualMax = Array.isArray(node.strokeWeights) && supportsIndividualStrokes(node) && node.strokes.some(s => s.visible)
    ? Math.max(0, ...node.strokeWeights)
    : 0
  let strokeHalo = individualMax * 2
  for (const stroke of node.strokes) {
    if (!stroke.visible) continue
    if ((stroke.startMarker && stroke.startMarker !== 'none') || (stroke.endMarker && stroke.endMarker !== 'none')) {
      return null
    }
    const width = Math.max(individualMax, maximumStrokeWidth(stroke))
    if (!Number.isFinite(width) || width < 0) return null
    const miterFactor = stroke.join === 'miter' && (stroke.miterLimit ?? 4) > 4 ? (stroke.miterLimit ?? 4) / 2 : 2
    strokeHalo = Math.max(strokeHalo, width * miterFactor)
  }

  let effectHalo = 0
  for (const effect of node.effects) {
    if (!effect.visible) continue
    if (effect.kind === 'noise' || effect.kind === 'texture' || effect.gradientBlur?.sketch) return null
    const blurMult = Math.max(1, effect.gradientBlur?.startCount ?? 1, effect.gradientBlur?.endCount ?? 1)
    const radius = Math.max(0, effect.radius || 0) * blurMult + Math.max(0, effect.zoomBlur?.amount || 0)
    const glassMaterial = effect.glass
      ? Math.max(effect.glass.depth, effect.glass.bevelSize ?? 1) * (1 + (effect.glass.refraction + effect.glass.dispersion * 0.125) * 2)
      : effect.kind === 'glass'
        ? Math.abs(effect.amount || 0) * 2
        : 0
    const step = radius * 3 + Math.abs(effect.x || 0) + Math.abs(effect.y || 0) + Math.abs(effect.spread || 0) + glassMaterial
    if (!Number.isFinite(step) || step < 0) return null
    effectHalo += step
  }

  const textHalo = node.kind === 'text'
    ? Math.max(0, node.fontSize || 0, ...(node.textRuns?.map(run => run.fontSize || 0) ?? [])) * 0.5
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
      const blurMult = Math.max(1, effect.gradientBlur?.startCount ?? 1, effect.gradientBlur?.endCount ?? 1)
      const radius = Math.max(0, effect.radius || 0) * blurMult + Math.max(0, effect.zoomBlur?.amount || 0)
      const step = (radius * 3 + Math.abs(effect.x || 0) + Math.abs(effect.y || 0) + Math.abs(effect.spread || 0)) * Math.max(1, scale)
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

  while (stack.length) {
    const { id, parent } = stack.pop()!
    if (visited.has(id) || visited.size > nodeLimit) return null
    visited.add(id)
    const node = doc.nodes[id]
    if (!node) return null
    parentById.set(id, parent)

    if (node.repeat || node.spatial) return null
    if (node.connector) {
      if (changedIds.has(id)) return null
      if (node.connector.from.nodeId) connectorTargets.add(node.connector.from.nodeId)
      if (node.connector.to.nodeId) connectorTargets.add(node.connector.to.nodeId)
    }
    if (hasMaskSemantic(node) || hasVisibleBackdropEffect(node)) {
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
        anc.connector != null ||
        anc.textPath != null ||
        hasVisibleBackdropEffect(anc) ||
        hasUnboundedOrDynamicEffect(anc)
      ) {
        return null
      }
      // Sibling mask inside an ancestor container clips sibling chains outside `id`.
      if (anc.children.some(childId => {
        const child = doc.nodes[childId]
        return !!child && hasMaskSemantic(child)
      })) {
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
        n.booleanOperation != null ||
        n.component != null ||
        n.componentSet != null ||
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
    const parent = parentById.get(id)
    const reader = doc.nodes[id]
    // For a sibling mask, include its parent container so we check the whole masked sibling group.
    if (reader && hasMaskSemantic(reader) && parent && parent !== page.id) {
      markAncestors(parent)
      backdropReaderIds.add(parent)
    } else {
      markAncestors(id)
    }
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
  if (!sameChildList(prevPage.children, nextPage.children)) return null

  const rawDiff = peekChangedNodes(prevDoc, nextDoc)
  const changedIds: string[] = []
  const layoutChangedIds = new Set<string>()
  for (const id of Object.keys(rawDiff)) {
    const prevNode = prevDoc.nodes[id]
    const nextNode = nextDoc.nodes[id]
    // Any node insertion or deletion falls back to full invalidation.
    if (!prevNode || !nextNode) return null
    if (!sameChildList(prevNode.children, nextNode.children)) return null
    if (equalValue(prevNode, nextNode)) continue
    changedIds.push(id)
    if (
      layoutSensitiveKeys.some(k => prevNode[k] !== nextNode[k]) ||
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
