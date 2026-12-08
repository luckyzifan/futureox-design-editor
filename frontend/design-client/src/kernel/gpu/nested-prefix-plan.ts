import { backdropEffect, classifyCompiledSourceReuse, effectsAreKnown } from '../render-dependency'
import { sceneScale } from './scene-index'
import type { GpuNode, GpuScene, Rect } from './types'

export type NestedPrefixSource = Readonly<{ id: string; node: GpuNode | undefined }>
export type NestedPrefixPlan = Readonly<{
  lease: object
  scopeId: string
  selectedId: string
  /** Original child-list offset, including compiler-culled no-op children. */
  count: number
  prefixIds: readonly string[]
  /** Ordered immutable native-source identities, including absent-node sentinels. */
  sources: readonly NestedPrefixSource[]
}>

const contributes = (node: GpuNode | undefined) => !!node && node.opacity > 0
const samePlacement = (node: GpuNode, source: GpuNode) =>
  (['x', 'y', 'w', 'h'] as const).every(key => Object.is(node.rect[key], source.rect[key])) &&
  node.matrix.length === source.matrix.length && node.matrix.every((value, i) => Object.is(value, source.matrix[i]))

/** The renderer certifies the original input at this scope. Preserve every
 * static operation before the first moving branch in its painter order. */
export function planAnalyticPrefix(scene: GpuScene, scope: GpuNode, children: string[],
  nativeChanging: ReadonlySet<string>): NestedPrefixPlan | undefined {
  const lease = scene.interactionLease
  if (!lease || !nativeChanging.has(scope.id) || scene.interactionSelection?.length !== 1 ||
      scope.fills.some(paint => paint.visible) || scope.strokes.length || scope.effects.some(effect => effect.visible) ||
      scope.tint || scope.captureReplay || scope.textureReplay) return
  const count = children.findIndex(id => nativeChanging.has(id))
  if (count <= 0 || count > 256 || !children.slice(0, count).some(id => contributes(scene.nodes[id]))) return
  const prefixIds = children.slice(0, count), seen = new Set<string>(), sources: NestedPrefixSource[] = []
  const visit = (id: string): boolean => {
    if (nativeChanging.has(id) || seen.has(id) || seen.size >= 1024) return false
    seen.add(id)
    const node = scene.nodes[id], source = node?.previewSource ?? node
    if (node && (!source || node.previewDynamic || source.previewDynamic ||
        node.captureReplay || node.textureReplay || !effectsAreKnown(node.effects) || !samePlacement(node, source))) return false
    sources.push({ id, node: source })
    return !node || node.children.every(visit)
  }
  if (!prefixIds.every(visit)) return
  return { lease, scopeId: scope.id, selectedId: children[count], count, prefixIds, sources }
}

export type AnalyticSlabPlan = Readonly<{
  lease: object
  scopeId: string
  start: number
  end: number
  rect: Rect
  childIds: readonly string[]
  sources: readonly NestedPrefixSource[]
}>

/** Plan one contiguous stationary normal-blend run inside an interaction scope.
 * Premultiplied RGBA32F source-over is associative when every child is isolated
 * (no backdrop/glass/passthrough/mask/non-normal blend/blended outer shadow). */
export function planAnalyticSlab(
  scene: GpuScene,
  scope: GpuNode,
  children: readonly string[],
  start: number,
  limit: number,
  nativeChanging: ReadonlySet<string>,
  unknownEffectSubtrees: ReadonlySet<string>,
  hasBlendedOuterShadow: (node: GpuNode) => boolean,
  targetRect: Rect,
): AnalyticSlabPlan | undefined {
  const lease = scene.interactionLease
  if (!lease || !nativeChanging.has(scope.id) || start >= limit) return
  const sources: NestedPrefixSource[] = []
  const seen = new Set<string>()
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  let contributing = 0
  let end = start

  const visitSubtree = (id: string, out: NestedPrefixSource[]): boolean => {
    if (nativeChanging.has(id) || seen.has(id) || seen.size >= 2048) return false
    seen.add(id)
    const node = scene.nodes[id]
    if (!node) {
      out.push({ id, node: undefined })
      return true
    }
    const source = node.previewSource ?? node
    if (node.previewDynamic || source.previewDynamic ||
        node.captureReplay || node.textureReplay || source.captureReplay || source.textureReplay ||
        node.rotatedBackdropBounds || backdropEffect(node.effects) ||
        !effectsAreKnown(node.effects) || !samePlacement(node, source)) return false
    out.push({ id, node: source })
    if (node.maskId && !node.children.includes(node.maskId) && !visitSubtree(node.maskId, out)) return false
    return node.children.every(childId => visitSubtree(childId, out))
  }

  for (let k = start; k < limit; k++) {
    const id = children[k]
    if (nativeChanging.has(id)) break
    const node = scene.nodes[id]
    if (!node || node.opacity <= 0) {
      sources.push({ id, node: undefined })
      end = k + 1
      continue
    }
    if (node.blend !== 'normal' || node.passthrough || node.mask || node.maskId || node.previewDynamic ||
        hasBlendedOuterShadow(node) || !classifyCompiledSourceReuse(node, unknownEffectSubtrees.has(id)).reusable) break
    const trial: NestedPrefixSource[] = []
    const prevSeen = seen.size
    if (!visitSubtree(id, trial)) {
      // Restore seen set not needed since we break immediately.
      void prevSeen
      break
    }
    sources.push(...trial)
    const rx = Math.max(node.rect.x, targetRect.x)
    const ry = Math.max(node.rect.y, targetRect.y)
    const rr = Math.min(node.rect.x + node.rect.w, targetRect.x + targetRect.w)
    const rb = Math.min(node.rect.y + node.rect.h, targetRect.y + targetRect.h)
    if (rr > rx && rb > ry) {
      if (rx < minX) minX = rx
      if (ry < minY) minY = ry
      if (rr > maxX) maxX = rr
      if (rb > maxY) maxY = rb
      contributing++
    }
    end = k + 1
  }
  if (contributing < 2 || !Number.isFinite(minX) || maxX <= minX || maxY <= minY) return
  return {
    lease,
    scopeId: scope.id,
    start,
    end,
    rect: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
    childIds: children.slice(start, end),
    sources,
  }
}

export function sameAnalyticSlabPlan(a: AnalyticSlabPlan, b: AnalyticSlabPlan): boolean {
  return a.lease === b.lease && a.scopeId === b.scopeId &&
    a.start === b.start && a.end === b.end &&
    a.rect.x === b.rect.x && a.rect.y === b.rect.y && a.rect.w === b.rect.w && a.rect.h === b.rect.h &&
    a.childIds.length === b.childIds.length && a.childIds.every((id, i) => id === b.childIds[i]) &&
    a.sources.length === b.sources.length &&
    a.sources.every((entry, i) => entry.id === b.sources[i].id && entry.node === b.sources[i].node)
}

export type DeferredForegroundPlan = Readonly<{
  lease: object
  scopeId: string
  afterMoving: number
  pinnedIds: readonly string[]
  deferredSlab: AnalyticSlabPlan
}>

const rectsOverlapPadded = (a: Rect, b: Rect, pad = 1) =>
  a.x - pad < b.x + b.w && b.x - pad < a.x + a.w && a.y - pad < b.y + b.h && b.y - pad < a.y + a.h

function pinnedReadRects(scene: GpuScene, root: GpuNode, targetRect: Rect): Rect[] {
  const rects: Rect[] = [root.rect]
  const stack = [root.id]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    if (seen.size >= 2048) return [targetRect]
    seen.add(id)
    const m = scene.nodes[id]
    if (!m) continue
    if (m.captureReplay || m.textureReplay || m.rotatedBackdropBounds || !effectsAreKnown(m.effects)) {
      return [targetRect]
    }
    const bg = backdropEffect(m.effects)
    if (bg) {
      if (bg.kind === 'glass' || bg.gradientBlur) return [targetRect]
      if (bg.sketchBackdrop) {
        if (!m.backdropBox || m.backdropBox.length !== 4 || !m.backdropBox.every(Number.isFinite) ||
            m.backdropBox[2] <= 0 || m.backdropBox[3] <= 0) return [targetRect]
        rects.push({ x: m.backdropBox[0], y: m.backdropBox[1], w: m.backdropBox[2], h: m.backdropBox[3] })
      } else if (m.analyticRegion?.backdrop) {
        rects.push(m.analyticRegion.backdrop.input)
      } else {
        const sigma = (bg.radius * sceneScale(m.matrix)) / 2
        if (!Number.isFinite(sigma) || sigma < 0 || sigma > 512) return [targetRect]
        const support = Math.ceil(sigma * 3.5) + 6
        rects.push({
          x: m.rect.x - support,
          y: m.rect.y - support,
          w: m.rect.w + support * 2,
          h: m.rect.h + support * 2,
        })
      }
    }
    if (m.maskId && !m.children.includes(m.maskId)) stack.push(m.maskId)
    for (const cid of m.children) stack.push(cid)
  }
  return rects
}

/** Partition a stationary suffix `children[afterMoving..]` around backdrop/blend
 * barriers into `[pinnedIds..., deferredSlab]`. Backwards transitive closure
 * proves every deferred isolated normal-blend node is disjoint (with 1px guard)
 * from the write rect AND backdrop read rect of every later pinned node, so
 * deferring it past those barriers into one cached foreground slab is bit-exact. */
export function planDeferredForeground(
  scene: GpuScene,
  scope: GpuNode,
  children: readonly string[],
  afterMoving: number,
  nativeChanging: ReadonlySet<string>,
  unknownEffectSubtrees: ReadonlySet<string>,
  hasBlendedOuterShadow: (node: GpuNode) => boolean,
  targetRect: Rect,
): DeferredForegroundPlan | undefined {
  const lease = scene.interactionLease
  if (!lease || !nativeChanging.has(scope.id) || afterMoving < 0 || children.length - afterMoving < 3) return
  for (let k = afterMoving; k < children.length; k++) {
    const id = children[k]
    if (nativeChanging.has(id) || scene.nodes[id]?.mask) return
  }

  const visitSubtree = (id: string, seen: Set<string>, out: NestedPrefixSource[], budget: number): boolean => {
    if (nativeChanging.has(id) || seen.has(id) || seen.size >= budget) return false
    seen.add(id)
    const node = scene.nodes[id]
    if (!node) {
      out.push({ id, node: undefined })
      return true
    }
    const source = node.previewSource ?? node
    if (node.previewDynamic || source.previewDynamic ||
        node.captureReplay || node.textureReplay || source.captureReplay || source.textureReplay ||
        node.rotatedBackdropBounds || backdropEffect(node.effects) ||
        !effectsAreKnown(node.effects) || !samePlacement(node, source)) return false
    out.push({ id, node: source })
    if (node.maskId && !node.children.includes(node.maskId) && !visitSubtree(node.maskId, seen, out, budget)) return false
    return node.children.every(childId => visitSubtree(childId, seen, out, budget))
  }

  const pinnedRects: Rect[] = []
  const pinnedRev: string[] = []
  const deferredRev: { idx: number; id: string; sources: NestedPrefixSource[] }[] = []
  let deferredNodes = 0
  let sawBarrier = false
  let lastBarrierIdx = -1

  for (let k = children.length - 1; k >= afterMoving; k--) {
    const id = children[k]
    const node = scene.nodes[id]
    if (!node || node.opacity <= 0) {
      pinnedRev.push(id)
      continue
    }
    const slabCandidate = node.blend === 'normal' && !node.passthrough && !node.mask && !node.maskId &&
      !node.previewDynamic && !hasBlendedOuterShadow(node) &&
      classifyCompiledSourceReuse(node, unknownEffectSubtrees.has(id)).reusable
    let trialSources: NestedPrefixSource[] | undefined
    let trialSize = 0
    if (slabCandidate) {
      const budget = 4096 - deferredNodes
      if (budget > 0) {
        const trialSeen = new Set<string>()
        const trial: NestedPrefixSource[] = []
        if (visitSubtree(id, trialSeen, trial, budget)) {
          trialSources = trial
          trialSize = trialSeen.size
        }
      }
    }
    const overlapsPinned = trialSources !== undefined && pinnedRects.some(r => rectsOverlapPadded(node.rect, r, 1))
    if (trialSources !== undefined && !overlapsPinned) {
      deferredRev.push({ idx: k, id, sources: trialSources })
      deferredNodes += trialSize
    } else {
      pinnedRev.push(id)
      if (!slabCandidate || trialSources === undefined) {
        sawBarrier = true
        if (lastBarrierIdx < 0) lastBarrierIdx = k
      }
      const reads = pinnedReadRects(scene, node, targetRect)
      for (const r of reads) pinnedRects.push(r)
    }
  }

  if (!sawBarrier || deferredRev.length < 2) return
  deferredRev.reverse()
  pinnedRev.reverse()
  // Only reorder when at least one deferred layer actually crosses a barrier;
  // otherwise ordinary contiguous planAnalyticSlab already produces one slab.
  if (deferredRev[0].idx >= lastBarrierIdx) return

  const childIds: string[] = []
  const sources: NestedPrefixSource[] = []
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  let contributing = 0
  for (const entry of deferredRev) {
    childIds.push(entry.id)
    sources.push(...entry.sources)
    const node = scene.nodes[entry.id]!
    const rx = Math.max(node.rect.x, targetRect.x)
    const ry = Math.max(node.rect.y, targetRect.y)
    const rr = Math.min(node.rect.x + node.rect.w, targetRect.x + targetRect.w)
    const rb = Math.min(node.rect.y + node.rect.h, targetRect.y + targetRect.h)
    if (rr > rx && rb > ry) {
      if (rx < minX) minX = rx
      if (ry < minY) minY = ry
      if (rr > maxX) maxX = rr
      if (rb > maxY) maxY = rb
      contributing++
    }
  }
  if (contributing < 2 || !Number.isFinite(minX) || maxX <= minX || maxY <= minY) return
  return {
    lease,
    scopeId: scope.id,
    afterMoving,
    pinnedIds: pinnedRev,
    deferredSlab: {
      lease,
      scopeId: scope.id,
      start: afterMoving,
      end: children.length,
      rect: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
      childIds,
      sources,
    },
  }
}

export type MovingChildFingerprint = Readonly<{
  rect: Rect
  fingerprint: string
}>

export type MovingSubtreeSignature = Readonly<{
  id: string
  linear: readonly [number, number, number, number]
  tx: number
  ty: number
  halo: number
  fingerprint: string
  rootFingerprint: string
  childOrder?: readonly string[]
  childFingerprints?: ReadonlyMap<string, MovingChildFingerprint>
}>

/** Signature for a single rigidly-translated, self-contained moving subtree.
 * Rejects any backdrop/glass/passthrough/replay/unknown-effect descendant. */
export function movingSubtreeSignature(
  scene: GpuScene,
  id: string,
  unknownEffectSubtrees: ReadonlySet<string>,
): MovingSubtreeSignature | undefined {
  const root = scene.nodes[id]
  if (!root || root.mask || root.maskId || root.passthrough || root.rotatedBackdropBounds ||
      root.captureReplay || root.textureReplay || !effectsAreKnown(root.effects) ||
      unknownEffectSubtrees.has(id) || backdropEffect(root.effects)) return
  if (root.matrix.length < 6 || !root.matrix.every(Number.isFinite)) return
  const tx = root.matrix[4], ty = root.matrix[5]
  const linear: [number, number, number, number] = [root.matrix[0], root.matrix[1], root.matrix[2], root.matrix[3]]
  let halo = 0
  const rows: unknown[] = []
  const seen = new Set<string>()
  const nodeRow = (n: GpuNode, includeChildren = true) => [
    n.id, n.matrix[0], n.matrix[1], n.matrix[2], n.matrix[3],
    Math.round((n.matrix[4] - tx) * 256), Math.round((n.matrix[5] - ty) * 256),
    n.size, n.opacity, n.blend, n.clip, n.mask, n.maskId ?? null, n.passthrough ?? false,
    n.tint ?? null, n.fills,
    n.strokes.map(s => [s.align, s.paint, s.path.count, s.path.rule]),
    n.effects, n.fill.count, n.fill.rule, ...(includeChildren ? [n.children] : []),
  ]
  const visit = (nodeId: string, out: unknown[]): boolean => {
    if (seen.has(nodeId) || seen.size >= 512) return false
    seen.add(nodeId)
    const n = scene.nodes[nodeId]
    if (!n) { out.push([nodeId, null]); return true }
    if (n.captureReplay || n.textureReplay || n.rotatedBackdropBounds ||
        !effectsAreKnown(n.effects) || backdropEffect(n.effects) ||
        n.matrix.length < 6 || !n.matrix.every(Number.isFinite)) return false
    const sc = sceneScale(n.matrix)
    for (const fx of n.effects) {
      if (!fx.visible) continue
      if (fx.kind === 'gaussian-blur' || fx.kind === 'blur') {
        halo = Math.max(halo, Math.ceil(fx.radius * sc * 3) + 2)
      } else if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') {
        halo = Math.max(halo, Math.ceil((fx.radius * 3 + Math.abs(fx.spread || 0) + Math.hypot(fx.x || 0, fx.y || 0)) * sc) + 2)
      } else {
        return false
      }
    }
    out.push(nodeRow(n))
    if (n.maskId && !n.children.includes(n.maskId) && !visit(n.maskId, out)) return false
    return n.children.every(cid => visit(cid, out))
  }
  seen.add(id)
  const rootRow = nodeRow(root, true)
  const rootMetaRow = nodeRow(root, false)
  rows.push(rootRow)
  const rootSc = sceneScale(root.matrix)
  for (const fx of root.effects) {
    if (!fx.visible) continue
    if (fx.kind === 'gaussian-blur' || fx.kind === 'blur') {
      halo = Math.max(halo, Math.ceil(fx.radius * rootSc * 3) + 2)
    } else if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') {
      halo = Math.max(halo, Math.ceil((fx.radius * 3 + Math.abs(fx.spread || 0) + Math.hypot(fx.x || 0, fx.y || 0)) * rootSc) + 2)
    } else {
      return
    }
  }
  const neutralGroup = !root.clip && !root.tint && !root.fills.some(p => p.visible) &&
    !root.strokes.length && !root.effects.some(e => e.visible) && root.children.length > 0
  let childFingerprints: Map<string, MovingChildFingerprint> | undefined = neutralGroup ? new Map() : undefined
  const childOrder: string[] = []
  for (const cid of root.children) {
    const childRows: unknown[] = []
    if (!visit(cid, childRows)) return
    rows.push(...childRows)
    if (childFingerprints) {
      const child = scene.nodes[cid]
      if (child) {
        if (child.blend !== 'normal' || child.passthrough || child.mask || child.maskId) {
          childFingerprints = undefined
        } else {
          childOrder.push(cid)
          childFingerprints.set(cid, { rect: child.rect, fingerprint: JSON.stringify(childRows) })
        }
      }
    }
  }
  if (halo > 0) childFingerprints = undefined
  return {
    id,
    linear,
    tx,
    ty,
    halo,
    fingerprint: JSON.stringify(rows),
    rootFingerprint: JSON.stringify(rootMetaRow),
    childOrder: childFingerprints ? childOrder : undefined,
    childFingerprints,
  }
}

/** A narrow plan for one final nested branch under a neutral isolated root.
 * The caller captures the original four targets immediately before that branch,
 * without flattening/reordering ancestors or translating the static backdrop.
 *
 * This is not a content or GPU completion certificate. The worker owns the
 * private interaction lease and native previewSource proof; the renderer must
 * additionally match camera/quality/target rects, publish only completed planes,
 * and restore writable copies rather than hand cache textures to in-place blends.
 * Missing native nodes are real compiler-culling no-ops, not authored invisibility:
 * preserve their IDs/sentinels so newly visible support invalidates the prefix.
 */
export function planNestedPrefix(scene: GpuScene, scopeId: string,
  nativeChanging: ReadonlySet<string>, allowSuffix = false): NestedPrefixPlan | undefined {
  if (!scene.coherentSamples || !scene.interactionRetained || !scene.nativeInteraction ||
      !scene.interactionLease || scene.softwareRaster || scene.resolve || scene.presentation ||
      scene.interactionSelection?.length !== 1) return
  const selectedId = scene.interactionSelection[0], scope = scene.nodes[scopeId], selected = scene.nodes[selectedId]
  // Only one neutral ancestor is supported. General clipped/nested isolation
  // requires its own per-scope proof; lifting a selected node to a page root is
  // not equivalent to retaining this original local composition.
  if (!scope || !selected || selectedId === scopeId || !scene.roots.includes(scopeId) ||
      !contributes(scope) || !contributes(selected) || scope.opacity !== 1 || scope.blend !== 'normal' ||
      scope.passthrough || scope.mask || scope.maskId || scope.clip || scope.fills.length ||
      scope.strokes.length || scope.effects.length || scope.captureReplay || scope.textureReplay ||
      scope.children.some(id => scene.nodes[id]?.mask)) return
  if (scene.roots.filter(id => contributes(scene.nodes[id])).at(-1) !== scopeId) return
  const selectedAt = scope.children.indexOf(selectedId)
  if (selectedAt <= 0 || scope.children.lastIndexOf(selectedId) !== selectedAt ||
      (!allowSuffix && scope.children.slice(selectedAt + 1).some(id => contributes(scene.nodes[id])))) return
  // With a suffix, these are still the original four targets immediately
  // before the selected branch. Every following sibling is replayed in its
  // original order against those writable targets, including backdrop reads.
  // The scope remains isolated and mask-free; no suffix pixels are cached.
  // A second incoming edge would make this more than a single nested branch.
  if (Object.values(scene.nodes).some(node => node.id !== scopeId && node.children.includes(selectedId))) return

  const prefixIds = scope.children.slice(0, selectedAt), sources: NestedPrefixSource[] = []
  const seen = new Set<string>([scopeId, selectedId])
  const visit = (id: string): boolean => {
    if (seen.has(id) || nativeChanging.has(id)) return false
    seen.add(id)
    const node = scene.nodes[id]
    if (!node) { sources.push(Object.freeze({ id, node: undefined })); return true }
    const source = node.previewSource || node
    // Every actually compiled descendant participates: a static parent object
    // alone cannot prove that one of its children stayed unchanged.
    if (node.previewDynamic || source.previewDynamic || node.mask || node.maskId || node.clip || node.passthrough ||
        node.captureReplay || node.textureReplay || source.captureReplay || source.textureReplay ||
        !effectsAreKnown(node.effects) || !samePlacement(node, source)) return false
    sources.push(Object.freeze({ id, node: source }))
    return node.children.every(visit)
  }
  if (!prefixIds.every(visit) || !prefixIds.some(id => contributes(scene.nodes[id]))) return
  return Object.freeze({ lease: scene.interactionLease, scopeId, selectedId, count: selectedAt,
    prefixIds: Object.freeze(prefixIds), sources: Object.freeze(sources) })
}
