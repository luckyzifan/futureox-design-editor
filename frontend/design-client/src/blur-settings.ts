import { MAX_BLUR_STOPS, type BlurStop, type DesignNode, type Effect, type GradientBlur, type SketchBlurRamp } from './model'
import { unbindNodeProperties } from './node-bindings'

export function radToDeg(radians: number): number {
  const degrees = (radians * 180) / Math.PI
  const rounded = Math.round(degrees * 100) / 100
  return Object.is(rounded, -0) ? 0 : Math.max(-180, Math.min(180, rounded))
}

export function degToRad(degrees: number): number {
  return (Math.max(-180, Math.min(180, degrees)) * Math.PI) / 180
}

export function isMotionZoomBlur(kind: Effect['kind']): kind is 'motion-blur' | 'zoom-blur' {
  return kind === 'motion-blur' || kind === 'zoom-blur'
}

export type SketchEffectNode = Pick<DesignNode, 'kind'> & Partial<Pick<DesignNode,
  'booleanOperation' | 'instance' | 'instanceOrigin' | 'graphic'>>

const SKETCH_BLUR_EFFECTS = new Set<Effect['kind']>([
  'blur', 'gaussian-blur', 'motion-blur', 'zoom-blur', 'background-blur', 'glass',
])

/** Official Sketch effect availability for a concrete layer:
 * - Background Blur and Glass need a painted surface, not a plain Group.
 * - Component instances cannot take Blur or Glass effects. */
export function sketchEffectAllowedOnNode(kind: Effect['kind'], node?: SketchEffectNode): boolean {
  if (!node) return true
  const plainGroup = node.kind === 'group' && !node.booleanOperation && !node.instance && !node.instanceOrigin && !node.graphic
  if (plainGroup && (kind === 'background-blur' || kind === 'glass')) return false
  if ((node.instance || node.instanceOrigin) && SKETCH_BLUR_EFFECTS.has(kind)) return false
  return true
}

/** Sketch 2026.4.2 supports stacked blur layers (layer, motion/zoom, background
 * and glass) where the selected layer allows them. Multiple blurs ride the
 * modern `style.blurs[]` array; only the per-layer effect count cap remains. */
export function canAddSketchEffect(kind: Effect['kind'], effects: readonly Effect[], node?: SketchEffectNode): boolean {
  return effects.length < 16 && sketchEffectAllowedOnNode(kind, node)
}

export function setMotionZoomMode(effect: Effect, mode: 'motion-blur' | 'zoom-blur') {
  if (!isMotionZoomBlur(effect.kind) || effect.kind === mode) return
  if (mode === 'zoom-blur') {
    effect.zoomBlur = { amount: effect.radius, center: effect.motionZoomOrigin ?? [0.5, 0.5] }
    effect.radius = 0
    delete effect.motionZoomOrigin
  } else if (effect.zoomBlur) {
    const { amount, center } = effect.zoomBlur
    effect.radius = amount
    if (center[0] !== 0.5 || center[1] !== 0.5) effect.motionZoomOrigin = center
    delete effect.zoomBlur
  }
  effect.kind = mode
}

export function progressiveExceedsUniformMax(effect: Pick<Effect, 'radius' | 'gradientBlur'>): boolean {
  const gradient = effect.gradientBlur
  if (!gradient) return false
  return Math.max(gradient.startCount, gradient.endCount) * effect.radius > 1000
}

export function setProgressiveMode(effect: Effect, progressive: boolean, width: number, height: number) {
  if (progressive) {
    if (effect.gradientBlur) return
    const saved = effect.inactiveGradientBlur
    const uniform = effect.radius
    effect.gradientBlur = saved?.parameters ?? {
      start: [width / 2, 0], end: [width / 2, height], startCount: 0, endCount: 0, smooth: true,
    }
    effect.radius = saved?.baseRadius ?? 1
    delete effect.inactiveGradientBlur
    delete effect.sketchBackdrop
    if (!saved || uniform !== effect.radius * Math.max(effect.gradientBlur.startCount, effect.gradientBlur.endCount)) {
      setProgressiveRadius(effect, 'endCount', uniform)
    }
  } else if (effect.gradientBlur) {
    if (progressiveExceedsUniformMax(effect)) return
    const start = effect.radius * effect.gradientBlur.startCount
    const end = effect.radius * effect.gradientBlur.endCount
    const uniform = Math.max(start, end)
    effect.inactiveGradientBlur = { baseRadius: effect.radius, parameters: effect.gradientBlur }
    effect.radius = uniform
    delete effect.gradientBlur
  }
}

export function setProgressiveRadius(effect: Effect, endpoint: 'startCount' | 'endCount', radius: number) {
  const ramp = effect.gradientBlur
  if (!ramp) return
  const start = Math.max(0, endpoint === 'startCount' ? radius : ramp.startCount * effect.radius)
  const end = Math.max(0, endpoint === 'endCount' ? radius : ramp.endCount * effect.radius)
  // Recompute the sampling base from the active pair so lowering a large
  // progressive radius (e.g. 1000 -> 15px) shrinks `effect.radius` back down
  // instead of stranding `endCount < 1` in the sharp plateau.
  const preserved = effect.radius > 0 && effect.radius < 1 ? effect.radius : 1
  const base = Math.max(preserved, start / 64, end / 64)
  effect.radius = base
  ramp.startCount = Math.min(start / base, 64)
  ramp.endCount = Math.min(end / base, 64)
}

export function isSketchProgressiveBlur(kind: Effect['kind']) {
  return kind === 'gaussian-blur' || kind === 'background-blur'
}

export function setSketchBlurMode(effect: Effect, mode: 'uniform' | SketchBlurRamp['shape'], width: number, height: number) {
  // A Figma layer blur may carry a Figma gradient ramp. The kernel only admits
  // a Sketch ramp on gaussian/background blurs, so promote it before attaching.
  if (mode !== 'uniform' && effect.kind === 'blur') effect.kind = 'gaussian-blur'
  if (mode === 'uniform') {
    const gradient = effect.gradientBlur
    if (!gradient) return
    effect.inactiveGradientBlur = { baseRadius: effect.radius, parameters: gradient }
    if (!gradient.sketch) {
      effect.radius = Math.min(1000, Math.max(gradient.startCount, gradient.endCount) * effect.radius)
    } else {
      const strongest = gradient.sketch.stops.reduce((max, stop) => Math.max(max, stop.strength), 0)
      effect.radius = Math.min(1000, effect.radius * strongest)
    }
    delete effect.gradientBlur
  } else {
    const saved = effect.inactiveGradientBlur
    const previous = effect.gradientBlur ?? saved?.parameters
    const base = effect.gradientBlur ? effect.radius : saved?.baseRadius ?? effect.radius
    let gradient: GradientBlur
    if (previous?.sketch) {
      gradient = previous
      if (!effect.gradientBlur) {
        const strongest = gradient.sketch!.stops.reduce((max, stop) => Math.max(max, stop.strength), 0)
        effect.radius = strongest > 0 ? Math.min(1000, effect.radius / strongest) : base
      }
    } else if (previous) {
      const start = base * previous.startCount
      const end = base * previous.endCount
      const radius = Math.min(1000, Math.max(start, end))
      const strength = (value: number) => radius === 0 ? 0 : Math.min(1, value / radius)
      effect.radius = radius
      gradient = { ...previous, startCount: 1, endCount: 1,
        sketch: { shape: 'linear', ellipse: 0, stops: [{ offset: 0, strength: strength(start) }, { offset: 1, strength: strength(end) }] } }
    } else {
      gradient = { start: [width / 2, mode === 'radial' ? height / 2 : 0], end: [width / 2, height],
        startCount: 1, endCount: 1, smooth: true,
        sketch: { shape: mode, ellipse: 0, stops: [{ offset: 0, strength: 0 }, { offset: 1, strength: 1 }] } }
    }
    const ramp = gradient.sketch!
    if (ramp.shape !== mode) {
      // A radial ramp's first point is its centre. Linear ramps retain the
      // same centre and outer edge when crossing between these modes.
      const factor = mode === 'radial' ? 0.5 : -1
      const [x, y] = gradient.start
      const [endX, endY] = gradient.end
      gradient.start = [x + factor * (endX - x), y + factor * (endY - y)]
      ramp.shape = mode
    }
    effect.gradientBlur = gradient
    delete effect.inactiveGradientBlur
  }
  if (effect.kind === 'background-blur') effect.sketchBackdrop = true
}

/** Switch a Sketch blur row without leaving a kernel-invalid effect model.
 * Gaussian blur accepts only the Sketch ramp; animated and glass fields are
 * dropped exactly like the historical UI path. */
export function switchSketchBlurKind(
  target: Effect,
  nextKind: 'gaussian-blur' | 'motion-blur' | 'zoom-blur' | 'background-blur',
) {
  if (target.kind === nextKind) return
  if ((target.kind === 'motion-blur' || target.kind === 'zoom-blur') &&
      (nextKind === 'motion-blur' || nextKind === 'zoom-blur')) {
    setMotionZoomMode(target, nextKind)
    return
  }
  const radius = target.kind === 'zoom-blur' ? (target.zoomBlur?.amount ?? 10) : (target.radius || 10)
  delete target.glass
  delete target.texture
  delete target.sketchBackdrop
  if (nextKind === 'zoom-blur') {
    delete target.gradientBlur
    delete target.inactiveGradientBlur
    delete target.colorControls
    target.kind = 'zoom-blur'
    target.zoomBlur = { amount: radius, center: target.motionZoomOrigin ?? [0.5, 0.5] }
    target.radius = 0
    delete target.motionZoomOrigin
    return
  }
  delete target.zoomBlur
  if (nextKind === 'motion-blur') {
    delete target.gradientBlur
    delete target.inactiveGradientBlur
    delete target.colorControls
    target.kind = 'motion-blur'
    target.radius = radius
    target.motionAngle ??= 0
    return
  }
  delete target.motionAngle
  delete target.motionZoomOrigin
  target.kind = nextKind
  target.radius = radius
  if (nextKind === 'gaussian-blur') {
    delete target.colorControls
    // Figma gradient ramps are only valid on Figma blur/background-blur.
    if (target.gradientBlur && !target.gradientBlur.sketch) delete target.gradientBlur
    if (target.inactiveGradientBlur && !target.inactiveGradientBlur.parameters.sketch) delete target.inactiveGradientBlur
  } else if (nextKind === 'background-blur') {
    target.sketchBackdrop = true
  }
}

export function blurStopOffset(gradient: GradientBlur, point: { x: number; y: number }): number {
  const [x, y] = gradient.start
  const dx = gradient.end[0] - x, dy = gradient.end[1] - y
  const square = dx * dx + dy * dy
  return square ? Math.min(1, Math.max(0, ((point.x - x) * dx + (point.y - y) * dy) / square)) : 0
}

export function insertBlurStop(stops: BlurStop[], offset: number): number | undefined {
  if (stops.length >= MAX_BLUR_STOPS) return
  const after = stops.findIndex(stop => stop.offset > offset)
  const index = after < 0 ? stops.length : after
  const from = stops[index - 1], to = stops[index]
  const strength = from && to
    ? from.strength + (to.strength - from.strength) * (offset - from.offset) / (to.offset - from.offset)
    : (from ?? to).strength
  stops.splice(index, 0, { offset, strength })
  return index
}

export function changeBlurStopRadius(effect: Effect, index: number, radius: number) {
  const stops = effect.gradientBlur?.sketch?.stops
  if (!stops?.[index]) return
  const clamped = Math.max(0, radius)
  const radii = stops.map((stop, i) => (i === index ? clamped : stop.strength * effect.radius))
  const nextMax = radii.reduce((max, value) => Math.max(max, value), 0)
  effect.radius = nextMax
  stops.forEach((stop, i) => {
    stop.strength = nextMax === 0 ? 0 : radii[i] / nextMax
  })
}

export function removeBlurStop(effect: Effect, index: number): boolean {
  const stops = effect.gradientBlur?.sketch?.stops
  if (!stops || stops.length <= 2 || index < 0 || index >= stops.length) return false
  stops.splice(index, 1)
  const radii = stops.map(stop => Math.max(0, stop.strength * effect.radius))
  const nextMax = radii.reduce((max, value) => Math.max(max, value), 0)
  effect.radius = nextMax
  stops.forEach((stop, i) => {
    stop.strength = nextMax === 0 ? 0 : radii[i] / nextMax
  })
  return true
}

/** Apply a blur-panel edit to one effect slot and clear `effects.<i>.radius`
 * whenever the edit writes a manual radius or transitions into/out of a
 * progressive or motion/zoom ramp, so variable resolution cannot revert manual
 * edits or multiply a bound uniform radius by progressive pass counts. */
export function applyBlurEffectEdit(
  node: DesignNode,
  effectId: string,
  apply: (effect: Effect) => void,
  options?: { unbindRadius?: boolean; promoteBlurToGaussian?: boolean },
): Effect | undefined {
  const index = node.effects.findIndex(item => item.id === effectId)
  if (index < 0) return undefined
  const current = node.effects[index]
  if (options?.promoteBlurToGaussian && current.kind === 'blur') current.kind = 'gaussian-blur'
  const prevRadius = current.radius
  const prevKind = current.kind
  const prevGradient = Boolean(current.gradientBlur)
  const prevSketchShape = current.gradientBlur?.sketch?.shape
  apply(current)
  const radiusChanged = !Object.is(current.radius, prevRadius)
  const modeChanged = current.kind !== prevKind
    || Boolean(current.gradientBlur) !== prevGradient
    || current.gradientBlur?.sketch?.shape !== prevSketchShape
  if (options?.unbindRadius || radiusChanged || modeChanged) {
    unbindNodeProperties(node, [`effects.${index}.radius`])
  }
  return current
}
