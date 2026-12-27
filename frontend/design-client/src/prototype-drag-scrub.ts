import { allParents, apply, bounds, boxPoints, multiply } from './geometry'
import { unionBounds } from './commands/affine'
import type { Bounds, DesignDocument, DesignNode, Matrix } from './model'
import type { PrototypeScrollOffset } from './prototype-history-scroll'
import { kernelLayout } from './kernel/picking'
import { endPrototypeMaintainedTrigger, prototypeDocument, prototypeEase, type PrototypeState } from './prototype'
import { startTransitionClock } from './prototype-motion'
import type { DragScrubAxis } from './prototype-triggers'

function collectRootLocalBoxes(doc: DesignDocument, rootId: string): Map<string, Bounds> {
  const map = new Map<string, Bounds>()
  const walk = (id: string, parentMatrix: Matrix) => {
    const node = doc.nodes[id]
    if (!node) return
    const matrix: Matrix = id === rootId ? [1, 0, 0, 1, 0, 0] : multiply(parentMatrix, node.transform)
    for (const childId of node.children) walk(childId, matrix)
    if (node.kind === 'group') {
      const visible = node.children.flatMap(childId => {
        const box = map.get(childId)
        return box && doc.nodes[childId]?.visible ? [box] : []
      })
      if (visible.length) map.set(id, unionBounds(visible))
      return
    }
    map.set(id, bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(matrix, point))))
  }
  walk(rootId, [1, 0, 0, 1, 0, 0])
  return map
}

function buildSmartAnimateMatchMap(
  oldDoc: DesignDocument,
  newDoc: DesignDocument,
  oldRoot: string,
  newRoot: string,
): Map<string, string> {
  const matches = new Map<string, string>()
  const matchPair = (oldId: string, newId: string) => {
    matches.set(oldId, newId)
    const oldNode = oldDoc.nodes[oldId]
    const newNode = newDoc.nodes[newId]
    if (!oldNode || !newNode) return
    const remaining = new Set(newNode.children.filter(cid => !!newDoc.nodes[cid]))
    const matchedOld = new Set<number>()
    const pairs: Array<[string, string]> = []
    oldNode.children.forEach((cid, index) => {
      if (remaining.has(cid)) {
        remaining.delete(cid)
        matchedOld.add(index)
        pairs.push([cid, cid])
      }
    })
    const oldGroups = new Map<string, string[]>()
    oldNode.children.forEach((cid, index) => {
      if (matchedOld.has(index)) return
      const child = oldDoc.nodes[cid]
      if (!child || !child.name) return
      const key = `${child.kind}\0${child.name}`
      const list = oldGroups.get(key)
      if (list) list.push(cid)
      else oldGroups.set(key, [cid])
    })
    const newGroups = new Map<string, string[]>()
    for (const cid of newNode.children) {
      if (!remaining.has(cid)) continue
      const child = newDoc.nodes[cid]
      if (!child || !child.name) continue
      const key = `${child.kind}\0${child.name}`
      const list = newGroups.get(key)
      if (list) list.push(cid)
      else newGroups.set(key, [cid])
    }
    for (const [key, oldList] of oldGroups) {
      const newList = newGroups.get(key)
      if (!newList) continue
      const count = Math.min(oldList.length, newList.length)
      for (let i = 0; i < count; i++) pairs.push([oldList[i], newList[i]])
    }
    for (const [a, b] of pairs) matchPair(a, b)
  }
  matchPair(oldRoot, newRoot)
  return matches
}

/** Resolve the dragged layer's own displacement `[dx, dy]` in frame-local
 * design coordinates between source and target frames/variants for On drag +
 * Smart Animate, rather than locking to canvas artboard or variant `frameDelta`. */
export function resolveSmartAnimateDragDelta(
  sourceDoc: DesignDocument,
  targetState: PrototypeState,
  hotspotId: string,
): [number, number] | undefined {
  const transition = targetState.transition
  if (!transition) return undefined
  const { from: fromRoot, to: toRoot } = transition
  if (!sourceDoc.nodes[fromRoot]) return undefined
  let targetDoc = sourceDoc
  try {
    targetDoc = kernelLayout(prototypeDocument(sourceDoc, targetState))
  } catch {
    targetDoc = sourceDoc
  }
  if (!targetDoc.nodes[toRoot]) return undefined

  const fromBoxes = collectRootLocalBoxes(sourceDoc, fromRoot)
  const toBoxes = collectRootLocalBoxes(targetDoc, toRoot)
  const matches = buildSmartAnimateMatchMap(sourceDoc, targetDoc, fromRoot, toRoot)
  const parents = allParents(sourceDoc)

  let sourceNodeId: string | undefined
  let instanceBasis: Matrix | undefined
  if (fromBoxes.has(hotspotId)) {
    sourceNodeId = hotspotId
  } else {
    let at: string | undefined = hotspotId
    const stop = targetState.changeToTransition?.root ?? targetState.current
    const seen = new Set<string>()
    while (at && at !== stop && sourceDoc.nodes[at] && !seen.has(at)) {
      seen.add(at)
      const candidate: DesignNode = sourceDoc.nodes[at]
      const origin = candidate.instanceOrigin?.source
      if (origin && fromBoxes.has(origin)) sourceNodeId ??= origin
      // The match map is in variant coordinates. Map the displacement through
      // the live instance and its ancestors up to the displayed screen.
      const fromStates = targetState.changeToTransition?.fromStates
      const stateKey = candidate.instanceOrigin
        ? `${candidate.instanceOrigin.owner}::${candidate.instanceOrigin.key}`
        : undefined
      const matchesFromState = !!fromStates && (
        (Object.hasOwn(fromStates, at) && fromStates[at] === fromRoot) ||
        (stateKey !== undefined && Object.hasOwn(fromStates, stateKey) && fromStates[stateKey] === fromRoot)
      )
      if (instanceBasis) instanceBasis = multiply(candidate.transform, instanceBasis)
      else if (candidate.instance && (candidate.instance.componentId === fromRoot || matchesFromState)) {
        instanceBasis = candidate.transform
        sourceNodeId ??= fromRoot
      }
      at = parents.get(at)
    }
    sourceNodeId ??= fromRoot
  }

  const deltaFor = (oldId: string): [number, number] | undefined => {
    if (oldId === fromRoot) return undefined
    const newId = matches.get(oldId)
    if (!newId) return undefined
    const a = fromBoxes.get(oldId)
    const b = toBoxes.get(newId)
    if (!a || !b) return undefined
    const dx = (b.x + b.width / 2) - (a.x + a.width / 2)
    const dy = (b.y + b.height / 2) - (a.y + a.height / 2)
    const x = instanceBasis ? instanceBasis[0] * dx + instanceBasis[2] * dy : dx
    const y = instanceBasis ? instanceBasis[1] * dx + instanceBasis[3] * dy : dy
    if (Math.abs(x) > 1 || Math.abs(y) > 1) return [x, y]
    return undefined
  }

  const own = deltaFor(sourceNodeId)
  if (own) return own

  const largestDescendantDelta = (root: string): [number, number] | undefined => {
    let best: [number, number] | undefined
    let bestDist = 1
    const stack = [...(sourceDoc.nodes[root]?.children ?? [])]
    const seen = new Set<string>()
    while (stack.length) {
      const cur = stack.pop()
      if (!cur || seen.has(cur)) continue
      seen.add(cur)
      const delta = deltaFor(cur)
      if (delta) {
        const dist = Math.hypot(delta[0], delta[1])
        if (dist > bestDist) {
          bestDist = dist
          best = delta
        }
      }
      const curNode = sourceDoc.nodes[cur]
      if (curNode?.children.length) stack.push(...curNode.children)
    }
    return best
  }

  const childDelta = largestDescendantDelta(sourceNodeId)
  if (childDelta) return childDelta

  let ancestor = parents.get(sourceNodeId)
  while (ancestor && ancestor !== fromRoot) {
    const ancDelta = deltaFor(ancestor)
    if (ancDelta) return ancDelta
    ancestor = parents.get(ancestor)
  }

  return sourceNodeId !== fromRoot ? largestDescendantDelta(fromRoot) : undefined
}

export function resolveDragScrubDistance(
  axis: DragScrubAxis,
  layerDelta: readonly [number, number] | undefined,
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
): number {
  const safeWidth = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 0
  const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const axisSpan = axis === 'y'
    ? safeHeight
    : axis === 'x'
      ? safeWidth
      : (safeWidth || safeHeight)
  const viewportFallback = Math.max(80, axisSpan * 0.7)
  if (!layerDelta) return viewportFallback
  const rawTravel = axis === 'x'
    ? Math.abs(layerDelta[0])
    : axis === 'y'
      ? Math.abs(layerDelta[1])
      : Math.hypot(layerDelta[0], layerDelta[1])
  const travel = rawTravel * safeZoom
  if (!Number.isFinite(travel) || travel < 16) return viewportFallback
  const clampedMin = Math.max(24, travel)
  return axisSpan > 0 ? Math.min(clampedMin, Math.max(80, axisSpan * 0.85)) : clampedMin
}

export type DragBranchCandidate = {
  targetState: PrototypeState
  axis: DragScrubAxis
  sign: 1 | -1
  distance: number
}

/** Pick the drag branch whose transition direction best aligns with pointer
 * displacement `(dx, dy)`. When a layer has multiple `On drag` interactions
 * (e.g., drag left -> B, drag right -> C, drag up -> D), each branch competes
 * by cosine alignment along its axis; a single-branch layer preserves legacy
 * behavior so back-and-forth scrubbing remains fluid. */
export function selectDragBranchCandidate(
  candidates: readonly DragBranchCandidate[],
  dx: number,
  dy: number,
): DragBranchCandidate | undefined {
  if (!candidates.length || !Number.isFinite(dx) || !Number.isFinite(dy)) return undefined
  if (candidates.length === 1) return candidates[0]
  const dist = Math.hypot(dx, dy)
  if (!Number.isFinite(dist) || dist <= 0) return undefined
  let best: DragBranchCandidate | undefined
  let bestScore = 0
  let freeFallback: DragBranchCandidate | undefined
  for (const candidate of candidates) {
    if (candidate.axis === 'free') {
      freeFallback ??= candidate
      continue
    }
    const proj = candidate.axis === 'x' ? dx * candidate.sign : dy * candidate.sign
    if (proj <= 0) continue
    const score = proj / dist
    // Competing directional branches need a heading within 60 degrees.
    if (score >= 0.5 && score > bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return best ?? freeFallback
}

export type PrototypeDragScrub = {
  hotspotId: string
  sourceState: PrototypeState
  targetState: PrototypeState
  candidates?: DragBranchCandidate[]
  startX: number
  startY: number
  lastX: number
  lastY: number
  lastTime: number
  axis: 'x' | 'y' | 'free'
  sign: 1 | -1
  distance: number
  progress: number
  velocity: number
  started: boolean
  departingScroll?: PrototypeScrollOffset
}

/** Drop an already-finished transition so restoring a reverted drag source
 * never replays its earlier entrance animation or previous-screen layer. */
export function withoutInFlightTransition(state: PrototypeState): PrototypeState {
  if (!state.transition && !state.changeToTransition && !state.visibilityTransition && !state.transitionMs &&
      !state.transitionFrom && !state.transitionStyle && !state.transitionTarget &&
      !state.transitionEasing && !state.transitionSpringParams && !state.transitionFallback &&
      state.transitionSerial === undefined) return state
  return {
    ...state,
    transition: undefined,
    transitionMs: 0,
    transitionEasing: undefined,
    transitionSpringParams: undefined,
    transitionStyle: undefined,
    transitionTarget: undefined,
    transitionFrom: undefined,
    changeToTransition: undefined,
    visibilityTransition: undefined,
    transitionFallback: undefined,
    transitionSerial: undefined,
  }
}

export type PrototypeDragReleaseOptions = {
  scrub: PrototypeDragScrub
  commit: boolean
  previewState: PrototypeState | null
  committedState: PrototypeState
  settledDoc: DesignDocument
  sourceDoc: DesignDocument
  animationInput: { animationTimeMs?: Record<string, number> } | undefined
  canAnimate: boolean
  captureScroll: () => PrototypeScrollOffset
  scrollElement: HTMLElement | null
  setScrollOffset: (offset: PrototypeScrollOffset) => void
  setDragPreview: (next: PrototypeState | null) => void
  commitState: (next: PrototypeState, scroll: PrototypeScrollOffset) => void
  restoreState: (next: PrototypeState) => void
  lockTransition: () => void
  setClockActive: (active: boolean) => void
  setCancel: (cancel: (() => void) | null) => void
  isCurrentCancel: (cancel: () => void) => boolean
  setProgress: (value: number) => void
  setError: (message: string) => void
}

function restoreScroll(options: PrototypeDragReleaseOptions, departing: PrototypeScrollOffset | undefined) {
  if (!departing) return
  options.setScrollOffset({ ...departing })
  const element = options.scrollElement
  if (!element) return
  if (Math.abs(element.scrollLeft - departing.left) < 0.5 && Math.abs(element.scrollTop - departing.top) < 0.5) return
  element.scrollTo({ left: departing.left, top: departing.top, behavior: 'instant' })
  options.setScrollOffset({ left: element.scrollLeft, top: element.scrollTop })
}

function sourceLayout(options: PrototypeDragReleaseOptions, state: PrototypeState): DesignDocument {
  try {
    return kernelLayout(prototypeDocument(options.sourceDoc, state))
  } catch (layoutError) {
    options.setError(String(layoutError))
    return options.settledDoc
  }
}

/** Complete or rebound a drag scrub at pointer release. State updates stay in
 * the owner; this keeps the commit/revert timing and preview handoff in one
 * place. */
export function releasePrototypeDragScrub(options: PrototypeDragReleaseOptions) {
  const { scrub } = options
  if (options.commit) {
    const targetBase = options.previewState ?? scrub.targetState
    let committed = targetBase
    try {
      const ended = endPrototypeMaintainedTrigger(options.settledDoc, targetBase, scrub.hotspotId, 'while-pressing', options.animationInput)
      // Ending `while-pressing` must not erase the drag's in-flight
      // transition; the drag release owns its completion clock.
      committed = ended.current === targetBase.current && ended !== targetBase ? {
        ...ended,
        transition: targetBase.transition,
        transitionMs: targetBase.transitionMs,
        transitionEasing: targetBase.transitionEasing,
        transitionSpringParams: targetBase.transitionSpringParams,
        transitionStyle: targetBase.transitionStyle,
        transitionTarget: targetBase.transitionTarget,
        transitionFrom: targetBase.transitionFrom,
        transitionSerial: targetBase.transitionSerial,
        changeToTransition: targetBase.changeToTransition,
        visibilityTransition: targetBase.visibilityTransition,
        transitionFallback: targetBase.transitionFallback,
      } : ended
    } catch (error) {
      options.setError(String(error))
    }
    const currentCommitted = options.committedState
    if (committed.current !== currentCommitted.current &&
        committed.navigation?.serial === currentCommitted.navigation?.serial) {
      committed = {
        ...committed,
        navigation: {
          serial: (currentCommitted.navigation?.serial ?? committed.navigation?.serial ?? 0) + 1,
          preserveScroll: committed.navigation?.preserveScroll ?? false,
        },
      }
    }
    const scroll = scrub.departingScroll ? { ...scrub.departingScroll } : options.captureScroll()
    options.lockTransition()
    options.setDragPreview(null)
    options.commitState(committed, scroll)
    const startP = Number.isFinite(scrub.progress)
      ? Math.max(0, Math.min(1, scrub.progress))
      : 1
    const rawDuration = committed.transitionMs ?? scrub.targetState.transitionMs ?? 280
    const duration = Number.isFinite(rawDuration) ? rawDuration : 0
    const style = committed.transitionStyle ?? scrub.targetState.transitionStyle
    if (startP >= 0.99 || !options.canAnimate || duration <= 0 || style === 'none') {
      options.setCancel(null)
      options.setClockActive(false)
      options.setProgress(1)
      return
    }
    const remainingMs = Math.max(80, Math.round(duration * (1 - startP)))
    const easing = committed.transitionEasing ?? scrub.targetState.transitionEasing ?? 'ease-out'
    const springParams = committed.transitionSpringParams ?? scrub.targetState.transitionSpringParams
    let stopClock: () => void = () => {}
    let cancelled = false
    const handle = () => {
      cancelled = true
      stopClock()
    }
    options.setCancel(handle)
    options.setClockActive(true)
    stopClock = startTransitionClock(remainingMs, (t) => {
      if (cancelled || !options.isCurrentCancel(handle)) return
      const eased = prototypeEase(easing, t, springParams, remainingMs)
      options.setProgress(startP + (1 - startP) * eased)
      if (t >= 1) {
        options.setCancel(null)
        options.setClockActive(false)
      }
    })
    if (cancelled) stopClock()
    return
  }
  const base = options.committedState
  let restored = base
  try {
    restored = endPrototypeMaintainedTrigger(sourceLayout(options, base), base, scrub.hotspotId, 'while-pressing', options.animationInput)
  } catch (error) {
    options.setError(String(error))
  }
  restored = withoutInFlightTransition(restored)
  if (restored !== base) options.restoreState(restored)
  const startP = Number.isFinite(scrub.progress)
    ? Math.max(0, Math.min(1, scrub.progress))
    : 0
  const rawDuration = scrub.targetState.transitionMs ?? 280
  const duration = Number.isFinite(rawDuration) ? rawDuration : 0
  if (startP <= 0.01 || !options.canAnimate || duration <= 0 || scrub.targetState.transitionStyle === 'none') {
    options.setCancel(null)
    options.setClockActive(false)
    restoreScroll(options, scrub.departingScroll)
    options.setDragPreview(null)
    options.setProgress(1)
    return
  }
  const revertMs = Math.max(120, Math.round(duration * Math.max(0.4, startP)))
  let stopClock: () => void = () => {}
  let cancelled = false
  const handle = () => {
    cancelled = true
    stopClock()
  }
  options.setCancel(handle)
  options.setClockActive(true)
  stopClock = startTransitionClock(revertMs, (t) => {
    // A newer navigation cancels the rebound so this stale clock can never
    // pull the preview back to the pre-drag frame.
    if (cancelled || !options.isCurrentCancel(handle)) return
    const eased = prototypeEase('spring', t, undefined, revertMs)
    options.setProgress(Math.max(0, startP * (1 - eased)))
    if (t >= 1) {
      options.setCancel(null)
      options.setClockActive(false)
      restoreScroll(options, scrub.departingScroll)
      options.setDragPreview(null)
      options.setProgress(1)
    }
  })
  if (cancelled) stopClock()
}
