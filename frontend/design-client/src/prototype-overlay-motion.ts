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
