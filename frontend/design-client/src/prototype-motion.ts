import { allParents } from './geometry'
import type { DesignDocument, DesignNode, Effect } from './model'
import type { PrototypeAction, PrototypeEasing, PrototypeState, PrototypeTransitionStyle } from './prototype'
import { automaticSpringDuration } from './prototype-spring-physics'
import { interfacePreference } from './interface-preference'

/** In-between prototype frames keep opacity and transform from the kernel
 * sample, and cap backdrop filters so glass and blur are not rebuilt from a
 * new full parameter set on every tick. Progress 0 and 1 stay on the authored
 * document; this function is only for an open interval. */
const BLUR_CAP = 12
const GLASS_DEPTH_CAP = 8
const GLASS_REFRACTION_CAP = 0.35
const GLASS_DISPERSION_CAP = 0.2
const GLASS_BEVEL_CAP = 4
const MOTION_AMOUNT_CAP = 0.25

function capEffect(effect: Effect): Effect {
  if (!effect.visible) return effect
  if (effect.kind === 'blur' || effect.kind === 'gaussian-blur' || effect.kind === 'background-blur') {
    return effect.radius > BLUR_CAP ? { ...effect, radius: BLUR_CAP } : effect
  }
  if (effect.kind === 'motion-blur' || effect.kind === 'zoom-blur') {
    const radius = Math.min(effect.radius, BLUR_CAP)
    const amount = Math.min(effect.amount, MOTION_AMOUNT_CAP)
    return radius === effect.radius && amount === effect.amount ? effect : { ...effect, radius, amount }
  }
  if (effect.kind !== 'glass') return effect
  const glass = effect.glass
  const radius = Math.min(effect.radius, BLUR_CAP)
  if (!glass) return radius === effect.radius ? effect : { ...effect, radius }
  const bevelSize = glass.bevelSize === undefined ? undefined : Math.min(glass.bevelSize, GLASS_BEVEL_CAP)
  const depth = Math.min(glass.depth, GLASS_DEPTH_CAP)
  const refraction = Math.min(glass.refraction, GLASS_REFRACTION_CAP)
  const dispersion = Math.min(glass.dispersion, GLASS_DISPERSION_CAP)
  if (radius === effect.radius && depth === glass.depth && refraction === glass.refraction && dispersion === glass.dispersion && bevelSize === glass.bevelSize) return effect
  return {
    ...effect,
    radius,
    glass: {
      ...glass,
      depth,
      refraction,
      dispersion,
      ...(bevelSize !== undefined ? { bevelSize } : {}),
    },
  }
}

function capNode(node: DesignNode): DesignNode {
  if (!node.effects.length) return node
  let next: Effect[] | undefined
  for (let index = 0; index < node.effects.length; index++) {
    const effect = node.effects[index]!, capped = capEffect(effect)
    if (capped !== effect && !next) next = node.effects.slice(0, index)
    if (next) next.push(capped)
  }
  return next ? { ...node, effects: next } : node
}

/** Returns the same document when nothing was capped, so a surface can keep
 * its previous capture instead of treating every tick as a new scene. */
export function lightenPrototypeMotion(document: DesignDocument): DesignDocument {
  let nodes = document.nodes
  let changed = false
  for (const id in document.nodes) {
    if (!Object.hasOwn(document.nodes, id)) continue
    const node = document.nodes[id]!
    const next = capNode(node)
    if (next === node) continue
    if (!changed) nodes = { ...document.nodes }
    nodes[id] = next
    changed = true
  }
  return changed ? { ...document, nodes } : document
}

export const PROTOTYPE_MOTION_CAPS = {
  blur: BLUR_CAP,
  glassDepth: GLASS_DEPTH_CAP,
  glassRefraction: GLASS_REFRACTION_CAP,
  glassDispersion: GLASS_DISPERSION_CAP,
} as const

export type TransitionClock = {
  now(): number
  request(callback: FrameRequestCallback): number
  cancel(id: number): void
}

const browserClock: TransitionClock = {
  now: () => performance.now(),
  request: callback => requestAnimationFrame(callback),
  cancel: id => cancelAnimationFrame(id),
}

/** One animation clock. Cancel stops later ticks and does not schedule another. */
export function startTransitionClock(
  durationMs: number,
  onProgress: (progress: number) => void,
  clock: TransitionClock = browserClock,
) {
  if (!(durationMs > 0)) {
    onProgress(1)
    return () => {}
  }
  let live = true
  let request = 0
  const start = clock.now()
  const tick: FrameRequestCallback = now => {
    if (!live) return
    const progress = Math.max(0, Math.min(1, (now - start) / durationMs))
    onProgress(progress)
    if (live && progress < 1) request = clock.request(tick)
  }
  request = clock.request(tick)
  return () => {
    live = false
    clock.cancel(request)
  }
}

export function reducedMotionRequested() {
  // The in-app switch wins; the OS query is only the default when the user has
  // not chosen. Prototype playback must honor Settings → Interface.
  try { if (interfacePreference.getSnapshot().reducedMotion) return true } catch { /* unavailable store keeps the OS query */ }
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Only omitted durations use spring settling or the standard 300ms default. */
export function resolvePrototypeMotion(action: PrototypeAction, duration: number | undefined, easing: PrototypeEasing | undefined) {
  const instant = action.transitionStyle === 'none'
  const resolvedDuration = duration ?? (instant ? 0 : automaticSpringDuration(action, easing) ?? 300)
  const resolvedEasing = easing === undefined && resolvedDuration > 0 && !instant ? 'ease-out' as const : easing
  return { durationMs: resolvedDuration, easing: resolvedEasing }
}

function nodeRejectsSample(_node: DesignNode) {
  // Angular and diamond paints are supported by the kernel animation sampler.
  return false
}

/** Kept for caller compatibility; all authored paint kinds (including angular
 * and diamond, visible or hidden) are admitted by the kernel sampler. Glass
 * and blur stay on the sampled path and are capped by lightenPrototypeMotion. */
export function framesNeedLightweightMotion(doc: DesignDocument, from: string, to: string) {
  const seen = new Set<string>()
  const walk = (id: string): boolean => {
    if (!id || seen.has(id)) return false
    seen.add(id)
    const node = doc.nodes[id]
    if (!node) return false
    if (nodeRejectsSample(node)) return true
    return node.children.some(walk)
  }
  return walk(from) || walk(to)
}

export const transitionDir = (style: string | undefined): 'left' | 'right' | 'top' | 'bottom' | undefined => {
  if (!style) return undefined
  if (style.endsWith('-left')) return 'left'
  if (style.endsWith('-right')) return 'right'
  if (style.endsWith('-top')) return 'top'
  if (style.endsWith('-bottom')) return 'bottom'
  return undefined
}
export const transitionVector = (width: number, height: number, dir: 'left' | 'right' | 'top' | 'bottom' | undefined, frac: number, targetW = width, targetH = height): string => {
  if (!dir) return '0%,0%'
  const scaleX = targetW > 0 ? Math.min(1, width / targetW) : 1
  const scaleY = targetH > 0 ? Math.min(1, height / targetH) : 1
  const x = (dir === 'left' ? -frac : dir === 'right' ? frac : 0) * 100 * scaleX
  const y = (dir === 'top' ? -frac : dir === 'bottom' ? frac : 0) * 100 * scaleY
  return `${x}%,${y}%`
}

export function isDirectionalTransitionStyle(style: string | undefined): boolean {
  return !!style && (
    style.startsWith('slide-') ||
    style.startsWith('move-in-') ||
    style.startsWith('move-out-') ||
    style.startsWith('push-')
  )
}

/** Combine directional motion for unmatched layers with kernel Smart Animate
 * for matched layers inside one single sampled document, avoiding duplicate
 * full-screen previous-layer rendering and whole-screen shifts. */
export function applyHybridDirectionalTransition(
  sampledDoc: DesignDocument,
  settledDoc: DesignDocument,
  transition: PrototypeState['transition'],
  style: PrototypeTransitionStyle | undefined,
  eased: number,
): DesignDocument {
  if (!transition || !isDirectionalTransitionStyle(style) || !style) return sampledDoc
  if (!transition.dissolveStart.length && !transition.dissolveEnd.length) return sampledDoc
  const dir = transitionDir(style)
  if (!dir) return sampledDoc
  const targetFrame = sampledDoc.nodes[transition.to] ?? settledDoc.nodes[transition.to]
  if (!targetFrame) return sampledDoc
  const travelW = Math.max(1, targetFrame.width)
  const travelH = Math.max(1, targetFrame.height)
  const isSlideIn = style.startsWith('slide-') && !style.startsWith('slide-out-')
  const isMoveIn = style.startsWith('move-in-')
  const isOutOnly = style.startsWith('move-out-') || style.startsWith('slide-out-')
  const isPush = style.startsWith('push-')
  const deltaFor = (frac: number) => ({
    x: (dir === 'left' ? -frac : dir === 'right' ? frac : 0) * travelW,
    y: (dir === 'top' ? -frac : dir === 'bottom' ? frac : 0) * travelH,
  })
  const inDelta = isSlideIn ? deltaFor(1 - eased) : (isMoveIn || isPush) ? deltaFor(eased - 1) : { x: 0, y: 0 }
  const outDelta = (isOutOnly || isPush) ? deltaFor(eased) : { x: 0, y: 0 }
  const parents = allParents(sampledDoc)
  const toParentLocal = (nodeId: string, dx: number, dy: number): { x: number; y: number } => {
    if (!dx && !dy) return { x: 0, y: 0 }
    const chain: DesignNode[] = []
    let at = parents.get(nodeId)
    while (at && at !== transition.to && sampledDoc.nodes[at] && chain.length < 128) {
      chain.push(sampledDoc.nodes[at])
      at = parents.get(at)
    }
    if (!chain.length) return { x: dx, y: dy }
    let a = 1, b = 0, c = 0, d = 1
    for (let i = chain.length - 1; i >= 0; i--) {
      const t = chain[i].transform
      const na = a * t[0] + c * t[1], nb = b * t[0] + d * t[1]
      const nc = a * t[2] + c * t[3], nd = b * t[2] + d * t[3]
      a = na; b = nb; c = nc; d = nd
    }
    const det = a * d - b * c
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return { x: dx, y: dy }
    return { x: (d * dx - c * dy) / det, y: (-b * dx + a * dy) / det }
  }
  const nodes: Record<string, DesignNode> = { ...sampledDoc.nodes }
  let changed = false
  const shiftNode = (id: string, delta: { x: number; y: number }, restoreOpacity: boolean) => {
    const current = nodes[id]
    if (!current) return
    const local = toParentLocal(id, delta.x, delta.y)
    const nextOpacity = restoreOpacity ? (settledDoc.nodes[id]?.opacity ?? current.opacity) : current.opacity
    if (!local.x && !local.y && nextOpacity === current.opacity) return
    const transform = current.transform.slice() as DesignNode['transform']
    transform[4] += local.x
    transform[5] += local.y
    nodes[id] = { ...current, transform, opacity: nextOpacity }
    changed = true
  }
  for (const id of transition.dissolveEnd) shiftNode(id, inDelta, true)
  for (const id of transition.dissolveStart) shiftNode(id, outDelta, isOutOnly || isPush)
  if (isSlideIn || isMoveIn) {
    // Kernel Smart Animate appends retired (dissolveStart) nodes to the end of
    // their parent's children. Place them before incoming layers so slide-in /
    // move-in enters cleanly on top.
    const startSet = new Set(transition.dissolveStart)
    const touchedParents = new Set<string>()
    for (const id of transition.dissolveStart) {
      const parentId = parents.get(id)
      if (parentId && nodes[parentId]) touchedParents.add(parentId)
    }
    for (const parentId of touchedParents) {
      const parent = nodes[parentId]
      const retired = parent.children.filter(child => startSet.has(child))
      const others = parent.children.filter(child => !startSet.has(child))
      if (retired.length && others.length) {
        nodes[parentId] = { ...parent, children: [...retired, ...others] }
        changed = true
      }
    }
  }
  return changed ? { ...sampledDoc, nodes } : sampledDoc
}
