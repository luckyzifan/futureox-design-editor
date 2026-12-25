import { prototypeEase, type PrototypeEasing, type PrototypeTransitionStyle, type SpringParams } from './prototype'

export type OverlayMotionOffsets = {
  left: number
  right: number
  top: number
  bottom: number
}

export type OverlayMotionFrame = {
  opacity?: number
  transform?: string
}

const OVERLAY_MOTION_SAMPLES = 60

/** Build deterministic Web Animations keyframes for every overlay transition
 * style. `left`/`right`/`top`/`bottom` are the off-screen offsets measured from
 * the overlay host; directional enter styles start there, while `*-out-*`
 * styles enter from the opposite edge (the canonical Figma mapping where the
 * old surface leaves toward the named direction). */
export function overlayMotionFrames(input: {
  style: PrototypeTransitionStyle | undefined
  easing?: PrototypeEasing
  springParams?: SpringParams
  durationMs?: number
  offsets: OverlayMotionOffsets
  samples?: number
}): OverlayMotionFrame[] {
  const { style, easing, springParams, durationMs, offsets } = input
  if (!style || style === 'none') return []
  const samples = Math.max(1, Math.min(240, input.samples ?? OVERLAY_MOTION_SAMPLES))
  if (style === 'dissolve') {
    return Array.from({ length: samples + 1 }, (_, index) => {
      const progress = prototypeEase(easing, index / samples, springParams, durationMs)
      return { opacity: Math.max(0, Math.min(1, progress)) }
    })
  }
  const direction = style.endsWith('-left') ? 'left'
    : style.endsWith('-right') ? 'right'
    : style.endsWith('-top') ? 'top'
    : style.endsWith('-bottom') ? 'bottom'
    : undefined
  if (!direction) {
    return Array.from({ length: samples + 1 }, (_, index) => {
      const progress = prototypeEase(easing, index / samples, springParams, durationMs)
      return { opacity: Math.max(0, Math.min(1, progress)) }
    })
  }
  const opposite = direction === 'left' ? 'right'
    : direction === 'right' ? 'left'
    : direction === 'top' ? 'bottom' : 'top'
  const from = style.startsWith('slide-') && !style.startsWith('slide-out-') ? direction : opposite
  const x = from === 'left' ? offsets.left : from === 'right' ? offsets.right : 0
  const y = from === 'top' ? offsets.top : from === 'bottom' ? offsets.bottom : 0
  return Array.from({ length: samples + 1 }, (_, index) => {
    const progress = prototypeEase(easing, index / samples, springParams, durationMs)
    return { transform: `translate(${x * (1 - progress)}px, ${y * (1 - progress)}px)` }
  })
}

/** Deterministic Web Animations exit keyframes for closing or swapping an
 * overlay:
 * - `mode: 'close'` reverses the overlay's entrance motion (dissolve fades 1->0;
 *   directional slide/move/push translates back off-screen to its entry edge).
 * - `mode: 'swap'` animates the departing overlay out while the replacement
 *   enters (`push-*`, `move-out-*`, `slide-out-*` exit toward the named edge;
 *   `dissolve` cross-fades 1->0; `move-in-*`/`slide-*` fade gently out). */
export function overlayExitMotionFrames(input: {
  style: PrototypeTransitionStyle | undefined
  easing?: PrototypeEasing
  springParams?: SpringParams
  durationMs?: number
  offsets: OverlayMotionOffsets
  mode: 'close' | 'swap'
  samples?: number
}): OverlayMotionFrame[] {
  const { style, easing, springParams, durationMs, offsets, mode } = input
  if (!style || style === 'none') return []
  const samples = Math.max(1, Math.min(240, input.samples ?? OVERLAY_MOTION_SAMPLES))
  const fadeOut = () => Array.from({ length: samples + 1 }, (_, index) => {
    const progress = prototypeEase(easing, index / samples, springParams, durationMs)
    return { opacity: Math.max(0, Math.min(1, 1 - progress)) }
  })
  if (style === 'dissolve') return fadeOut()
  const direction = style.endsWith('-left') ? 'left'
    : style.endsWith('-right') ? 'right'
    : style.endsWith('-top') ? 'top'
    : style.endsWith('-bottom') ? 'bottom'
    : undefined
  if (!direction) return fadeOut()
  if (mode === 'swap') {
    const movesOut = style.startsWith('push-') || style.startsWith('move-out-') || style.startsWith('slide-out-')
    if (!movesOut) return fadeOut()
    const x = direction === 'left' ? offsets.left : direction === 'right' ? offsets.right : 0
    const y = direction === 'top' ? offsets.top : direction === 'bottom' ? offsets.bottom : 0
    return Array.from({ length: samples + 1 }, (_, index) => {
      const progress = prototypeEase(easing, index / samples, springParams, durationMs)
      return { transform: `translate(${x * progress}px, ${y * progress}px)` }
    })
  }
  const opposite = direction === 'left' ? 'right'
    : direction === 'right' ? 'left'
    : direction === 'top' ? 'bottom' : 'top'
  const exitEdge = style.startsWith('slide-') && !style.startsWith('slide-out-') ? direction : opposite
  const x = exitEdge === 'left' ? offsets.left : exitEdge === 'right' ? offsets.right : 0
  const y = exitEdge === 'top' ? offsets.top : exitEdge === 'bottom' ? offsets.bottom : 0
  return Array.from({ length: samples + 1 }, (_, index) => {
    const progress = prototypeEase(easing, index / samples, springParams, durationMs)
    return { transform: `translate(${x * progress}px, ${y * progress}px)` }
  })
}
