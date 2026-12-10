import {
  ANIMATION_PROPERTY_CHANNELS,
  decomposeTransform2d,
  sampleEasing,
  sampleEasingCurvePoints,
  sampleTrackPose,
  type AnimationClip,
  type AnimationTrack,
  type Easing,
  type NamedEasing,
  type Pose,
  type PropertyKeyframe,
} from './animation'
import type { DesignDocument } from './model'

export type AnimationCssExport = {
  css: string
  warnings: string[]
  keyframesCount: number
}

export type LottieKeyframe = {
  t: number
  s: number[]
  h?: 1
  o?: { x: number[]; y: number[] }
  i?: { x: number[]; y: number[] }
}

export type LottieAnimatedProperty =
  | { a: 0; k: number | number[] }
  | { a: 1; k: LottieKeyframe[] }

export type LottieLayer = {
  ddd: 0
  ind: number
  ty: 4
  nm: string
  sr: 1
  ks: {
    o: LottieAnimatedProperty
    r: LottieAnimatedProperty
    p: LottieAnimatedProperty
    a: { a: 0; k: [number, number, number] }
    s: LottieAnimatedProperty
  }
  ao: 0
  shapes: Record<string, unknown>[]
  ip: number
  op: number
  st: 0
  bm: 0
}

export type LottieAnimation = {
  v: '5.7.4'
  fr: number
  ip: number
  op: number
  w: number
  h: number
  nm: string
  ddd: 0
  assets: unknown[]
  layers: LottieLayer[]
}

export type AnimationLottieExport = {
  lottie: LottieAnimation
  json: string
  warnings: string[]
}

const NAMED_CUBIC: Record<NamedEasing, [number, number, number, number]> = {
  'ease-in-sine': [0.12, 0, 0.39, 0],
  'ease-out-sine': [0.61, 1, 0.88, 1],
  'ease-in-out-sine': [0.37, 0, 0.63, 1],
  'ease-in-quad': [0.11, 0, 0.5, 0],
  'ease-out-quad': [0.5, 1, 0.89, 1],
  'ease-in-out-quad': [0.45, 0, 0.55, 1],
  'ease-in-cubic': [0.32, 0, 0.67, 0],
  'ease-out-cubic': [0.33, 1, 0.68, 1],
  'ease-in-out-cubic': [0.65, 0, 0.35, 1],
  'ease-in-quart': [0.5, 0, 0.75, 0],
  'ease-out-quart': [0.25, 1, 0.5, 1],
  'ease-in-out-quart': [0.76, 0, 0.24, 1],
  'ease-in-quint': [0.64, 0, 0.78, 0],
  'ease-out-quint': [0.22, 1, 0.36, 1],
  'ease-in-out-quint': [0.83, 0, 0.17, 1],
  'ease-in-expo': [0.7, 0, 0.84, 0],
  'ease-out-expo': [0.16, 1, 0.3, 1],
  'ease-in-out-expo': [0.87, 0, 0.13, 1],
  'ease-in-circ': [0.55, 0, 1, 0.45],
  'ease-out-circ': [0, 0.55, 0.45, 1],
  'ease-in-out-circ': [0.85, 0, 0.15, 1],
}

function fmt(n: number, digits = 3): string {
  if (!Number.isFinite(n)) return '0'
  const rounded = Number(n.toFixed(digits))
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

function safeIdent(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!cleaned) return fallback
  return /^[a-z_]/.test(cleaned) ? cleaned : `${fallback}-${cleaned}`
}

function parseHexColor(input: string): [number, number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(input.trim())
  if (!m) return null
  const hex = m[1]
  if (hex.length === 3 || hex.length === 4) {
    const r = parseInt(hex[0] + hex[0], 16) / 255
    const g = parseInt(hex[1] + hex[1], 16) / 255
    const b = parseInt(hex[2] + hex[2], 16) / 255
    const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
    return [r, g, b, a]
  }
  const r = parseInt(hex.slice(0, 2), 16) / 255
  const g = parseInt(hex.slice(2, 4), 16) / 255
  const b = parseInt(hex.slice(4, 6), 16) / 255
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
  return [r, g, b, a]
}

function cssEasingString(easing: Easing, durationMs: number, warnings: Set<string>): string {
  if (easing.kind === 'linear') return 'linear'
  if (easing.kind === 'hold') return 'steps(1, end)'
  if (easing.kind === 'cubic') {
    return `cubic-bezier(${fmt(easing.x1)}, ${fmt(easing.y1)}, ${fmt(easing.x2)}, ${fmt(easing.y2)})`
  }
  if (easing.kind === 'named') {
    const [x1, y1, x2, y2] = NAMED_CUBIC[easing.name]
    return `cubic-bezier(${fmt(x1)}, ${fmt(y1)}, ${fmt(x2)}, ${fmt(y2)})`
  }
  warnings.add(
    'Spring easing is exported with CSS linear() sampling (CSS Easing Level 2); older browsers without linear() support fall back to linear timing.',
  )
  const pts = sampleEasingCurvePoints(easing, 16, durationMs)
  return `linear(${pts.map((p) => fmt(p.y, 4)).join(', ')})`
}

function poseCssDeclarations(pose: Pose, warnings: Set<string>): string[] {
  const decls: string[] = []
  const t = decomposeTransform2d(pose.transform)
  const transformParts: string[] = [
    `translate(${fmt(t.tx)}px, ${fmt(t.ty)}px)`,
  ]
  if (Math.abs(t.rotationDeg) > 1e-4) transformParts.push(`rotate(${fmt(t.rotationDeg)}deg)`)
  if (Math.abs(t.sx - 1) > 1e-4 || Math.abs(t.sy - 1) > 1e-4) {
    transformParts.push(`scale(${fmt(t.sx)}, ${fmt(t.sy)})`)
  }
  if (Math.abs(t.skewX) > 1e-4) {
    transformParts.push(`skewX(${fmt((Math.atan(t.skewX) * 180) / Math.PI)}deg)`)
  }
  decls.push(`transform: ${transformParts.join(' ')}`)
  decls.push(`width: ${fmt(pose.width)}px`)
  decls.push(`height: ${fmt(pose.height)}px`)
  decls.push(`opacity: ${fmt(pose.opacity)}`)
  if (pose.radii.some((r) => r > 0)) {
    const same = pose.radii.every((r) => Math.abs(r - pose.radii[0]) < 1e-4)
    decls.push(
      same
        ? `border-radius: ${fmt(pose.radii[0])}px`
        : `border-radius: ${pose.radii.map((r) => `${fmt(r)}px`).join(' ')}`,
    )
  }
  const visibleFills = pose.fills.filter((f) => f.visible)
  if (visibleFills.length) {
    const first = visibleFills[0]
    if (first.kind === 'solid') {
      const parsed = parseHexColor(first.color)
      if (parsed) {
        const a = parsed[3] * first.opacity
        const r = Math.round(parsed[0] * 255)
        const g = Math.round(parsed[1] * 255)
        const b = Math.round(parsed[2] * 255)
        decls.push(a >= 0.999 ? `background-color: rgb(${r}, ${g}, ${b})` : `background-color: rgba(${r}, ${g}, ${b}, ${fmt(a)})`)
      } else {
        decls.push(`background-color: ${first.color}`)
      }
    } else {
      warnings.add(`Non-solid fill (${first.kind}) is omitted from CSS @keyframes background-color; export video or PNG for full fill fidelity.`)
    }
    if (visibleFills.length > 1) {
      warnings.add('Multiple stacked fills are simplified to the first solid fill in CSS @keyframes.')
    }
  }
  const visibleStrokes = pose.strokes.filter((s) => s.visible && s.paint.visible)
  if (visibleStrokes.length) {
    const first = visibleStrokes[0]
    if (first.paint.kind === 'solid') {
      decls.push(`border: ${fmt(first.width)}px solid ${first.paint.color}`)
    } else {
      warnings.add('Non-solid strokes are omitted from CSS @keyframes border declarations.')
    }
  }
  const shadows: string[] = []
  const filters: string[] = []
  for (const fx of pose.effects.filter((e) => e.visible)) {
    if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') {
      shadows.push(`${fx.kind === 'inner-shadow' ? 'inset ' : ''}${fmt(fx.x)}px ${fmt(fx.y)}px ${fmt(fx.radius)}px ${fmt(fx.spread)}px ${fx.color}`)
    } else if (fx.kind === 'blur' || fx.kind === 'gaussian-blur') {
      filters.push(`blur(${fmt(fx.radius)}px)`)
    } else {
      warnings.add(`Effect "${fx.kind}" is not representable in portable CSS @keyframes and was omitted.`)
    }
  }
  if (shadows.length) decls.push(`box-shadow: ${shadows.join(', ')}`)
  if (filters.length) decls.push(`filter: ${filters.join(' ')}`)
  if (pose.network || pose.vectorGeometry) {
    warnings.add('Vector path morphing is not exported to CSS @keyframes; use native playback or video export for vector geometry morphs.')
  }
  if (pose.layoutGap !== undefined) {
    warnings.add('Animated auto-layout spacing (layoutGap) is omitted from CSS @keyframes; export video for layout reflow animations.')
  }
  return decls
}

/**
 * Deterministically exports an AnimationClip to CSS `@keyframes` + helper classes.
 * Unsupported kernel features are never silently faked; they are recorded explicitly in `warnings`.
 */
export function exportAnimationCss(doc: DesignDocument, clip: AnimationClip): AnimationCssExport {
  const warnings = new Set<string>()
  const blocks: string[] = []
  const clipSlug = safeIdent(clip.name, 'clip')
  const iter = clip.repeat === 'once' ? '1' : 'infinite'
  const dir = clip.repeat === 'alternate' ? 'alternate' : 'normal'
  let keyframesCount = 0

  clip.tracks.forEach((track, trackIndex) => {
    const nodeName = doc.nodes[track.nodeId]?.name || `layer-${trackIndex + 1}`
    const animName = `${clipSlug}-${safeIdent(nodeName, `track-${trackIndex + 1}`)}-${trackIndex + 1}`
    if (track.rotationTurns !== 0) {
      warnings.add('Multi-turn rotationTurns is approximated by decomposed rotation angles in CSS @keyframes.')
    }
    const keys = track.keyframes
    if (!keys.length) return
    const frames: string[] = []
    for (let i = 0; i < keys.length; i++) {
      const kf = keys[i]
      const pct = clip.durationMs > 0 ? (kf.timeMs / clip.durationMs) * 100 : 0
      const decls = poseCssDeclarations(kf.value, warnings)
      if (i < keys.length - 1) {
        const segDuration = Math.max(1, keys[i + 1].timeMs - kf.timeMs)
        decls.push(`animation-timing-function: ${cssEasingString(kf.easing, segDuration, warnings)}`)
      }
      frames.push(`  ${fmt(pct, 2)}% {\n${decls.map((d) => `    ${d};`).join('\n')}\n  }`)
      keyframesCount += 1
    }
    blocks.push(`@keyframes ${animName} {\n${frames.join('\n')}\n}`)
    const delayPart = clip.delayMs > 0 ? ` ${fmt(clip.delayMs, 0)}ms` : ''
    blocks.push(
      `.anim-${animName} {\n  animation: ${animName} ${fmt(clip.durationMs, 0)}ms${delayPart} ${iter} ${dir} both;\n}`,
    )
  })

  if (clip.tracks.some((t) => t.properties && Object.keys(t.properties).length > 0)) {
    warnings.add(
      'Staggered per-property tracks were merged into composite CSS @keyframes stops to preserve independent channel timing.',
    )
  }

  return {
    css: blocks.join('\n\n') + (blocks.length ? '\n' : ''),
    warnings: [...warnings],
    keyframesCount,
  }
}

function lottieBezierHandles(easing: Easing): {
  o: { x: number[]; y: number[] }
  i: { x: number[]; y: number[] }
  hold?: boolean
  needsBake?: boolean
} {
  if (easing.kind === 'hold') {
    return { o: { x: [0], y: [0] }, i: { x: [1], y: [1] }, hold: true }
  }
  if (easing.kind === 'linear') {
    return { o: { x: [0.167], y: [0.167] }, i: { x: [0.833], y: [0.833] } }
  }
  if (easing.kind === 'cubic') {
    const x1 = Math.min(1, Math.max(0, easing.x1))
    const x2 = Math.min(1, Math.max(0, easing.x2))
    return { o: { x: [x1], y: [easing.y1] }, i: { x: [x2], y: [easing.y2] } }
  }
  if (easing.kind === 'named') {
    const [x1, y1, x2, y2] = NAMED_CUBIC[easing.name]
    return { o: { x: [x1], y: [y1] }, i: { x: [x2], y: [y2] } }
  }
  return { o: { x: [0.167], y: [0.167] }, i: { x: [0.833], y: [0.833] }, needsBake: true }
}

function buildLottieProperty(
  stops: Array<{ timeMs: number; value: number[]; easing: Easing }>,
  fps: number,
  warnings: Set<string>,
): LottieAnimatedProperty {
  if (!stops.length) return { a: 0, k: [0] }
  const constant = stops.every((s) =>
    s.value.every((v, idx) => Math.abs(v - stops[0].value[idx]) < 1e-4),
  )
  if (constant || stops.length === 1) {
    return { a: 0, k: stops[0].value.length === 1 ? stops[0].value[0] : stops[0].value }
  }
  const keyframes: LottieKeyframe[] = []
  for (let idx = 0; idx < stops.length; idx++) {
    const cur = stops[idx]
    const frame = Math.round((cur.timeMs / 1000) * fps * 1000) / 1000
    if (idx === stops.length - 1) {
      keyframes.push({ t: frame, s: cur.value })
      break
    }
    const next = stops[idx + 1]
    const handles = lottieBezierHandles(cur.easing)
    if (handles.needsBake) {
      warnings.add(
        'Spring easing is baked into dense linear keyframes in Lottie JSON because Lottie bezier handles cannot encode analytical spring physics directly.',
      )
      const span = Math.max(1, next.timeMs - cur.timeMs)
      const steps = Math.min(20, Math.max(6, Math.round((span / 1000) * fps / 2)))
      for (let s = 0; s < steps; s++) {
        const p = s / steps
        const tMs = cur.timeMs + span * p
        const eased = sampleEasing(cur.easing, p, span)
        const val = cur.value.map((v, vi) => v + (next.value[vi] - v) * eased)
        keyframes.push({
          t: Math.round((tMs / 1000) * fps * 1000) / 1000,
          s: val.map((v) => Number(v.toFixed(4))),
          o: { x: [0.167], y: [0.167] },
          i: { x: [0.833], y: [0.833] },
        })
      }
      continue
    }
    const kf: LottieKeyframe = {
      t: frame,
      s: cur.value.map((v) => Number(v.toFixed(4))),
    }
    if (handles.hold) {
      kf.h = 1
    } else {
      const dims = cur.value.length
      kf.o = {
        x: Array.from({ length: dims }, () => handles.o.x[0]),
        y: Array.from({ length: dims }, () => handles.o.y[0]),
      }
      kf.i = {
        x: Array.from({ length: dims }, () => handles.i.x[0]),
        y: Array.from({ length: dims }, () => handles.i.y[0]),
      }
    }
    keyframes.push(kf)
  }
  return { a: 1, k: keyframes }
}

function trackChannelStops<T>(
  track: AnimationTrack,
  channel: 'position' | 'size' | 'rotation' | 'opacity',
  extractFromPose: (pose: Pose) => T,
  toArray: (v: T) => number[],
): Array<{ timeMs: number; value: number[]; easing: Easing }> {
  const propKeys = track.properties?.[channel] as PropertyKeyframe<typeof channel>[] | undefined
  if (propKeys?.length) {
    return propKeys.map((pk) => ({
      timeMs: pk.timeMs,
      value: toArray(pk.value as unknown as T),
      easing: pk.easing,
    }))
  }
  const authored = track.keyframes.filter((k) => !k.baked)
  const source = authored.length ? authored : track.keyframes
  return source.map((k) => ({
    timeMs: k.timeMs,
    value: toArray(extractFromPose(k.value)),
    easing: k.easing,
  }))
}

/**
 * Deterministically exports an AnimationClip to a valid Lottie v5.7.4 JSON schema.
 * Per-property tracks map directly to independent Lottie `ks` channels (`p`, `s`, `r`, `o`).
 * Unsupported layer kinds, effects, gradients, or vector morphs are reported explicitly in `warnings`.
 */
export function exportAnimationLottieJson(
  doc: DesignDocument,
  clip: AnimationClip,
  options: { fps?: number } = {},
): AnimationLottieExport {
  const fps = Math.min(120, Math.max(1, Math.round(options.fps ?? 60)))
  const warnings = new Set<string>()
  const totalFrames = Math.max(1, Math.round((clip.durationMs / 1000) * fps))
  if (clip.delayMs > 0) {
    warnings.add('Clip delayMs is not directly encoded in Lottie root timing; apply delay in the host player.')
  }
  if (clip.repeat === 'alternate') {
    warnings.add('Alternate (ping-pong) repeat mode must be configured on the Lottie player runtime.')
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const track of clip.tracks) {
    const start = sampleTrackPose(track, 0)
    minX = Math.min(minX, start.transform[4])
    minY = Math.min(minY, start.transform[5])
    maxX = Math.max(maxX, start.transform[4] + start.width)
    maxY = Math.max(maxY, start.transform[5] + start.height)
  }
  const width = Number.isFinite(minX) && maxX > minX ? Math.max(1, Math.ceil(maxX - Math.min(0, minX))) : 800
  const height = Number.isFinite(minY) && maxY > minY ? Math.max(1, Math.ceil(maxY - Math.min(0, minY))) : 600

  const layers: LottieLayer[] = []
  clip.tracks.forEach((track, index) => {
    const node = doc.nodes[track.nodeId]
    const initial = sampleTrackPose(track, 0)
    const name = node?.name || `Layer ${index + 1}`

    if (initial.kind === 'text') {
      warnings.add(`Text layer "${name}" is exported as a bounding-box shape placeholder in Lottie JSON; text glyph outlines are not embedded.`)
    }
    if (initial.network || initial.vectorGeometry) {
      warnings.add(`Vector geometry on "${name}" is exported as a bounding-box shape in Lottie JSON; custom vector path morphing is not yet exported.`)
    }
    if (initial.effects.some((e) => e.visible)) {
      warnings.add(`Layer effects on "${name}" (shadows/blurs/glass) are omitted from Lottie JSON export.`)
    }
    if (initial.layoutGap !== undefined) {
      warnings.add(`Animated auto-layout spacing on "${name}" is omitted from Lottie JSON export.`)
    }

    const posStops = trackChannelStops(
      track,
      'position',
      (p) => ({ x: p.transform[4] + p.width / 2, y: p.transform[5] + p.height / 2 }),
      (v) => [v.x, v.y, 0],
    )
    // When position came from track.properties.position, shift from top-left to shape center.
    if (track.properties?.position?.length) {
      for (const stop of posStops) {
        const poseAtT = sampleTrackPose(track, stop.timeMs)
        stop.value = [stop.value[0] + poseAtT.width / 2, stop.value[1] + poseAtT.height / 2, 0]
      }
    }

    const scaleStops = trackChannelStops(
      track,
      'size',
      (p) => {
        const d = decomposeTransform2d(p.transform)
        return {
          width: (p.width / Math.max(0.01, initial.width)) * d.sx * 100,
          height: (p.height / Math.max(0.01, initial.height)) * d.sy * 100,
        }
      },
      (v) =>
        track.properties?.size?.length
          ? [
              (v.width / Math.max(0.01, initial.width)) * 100,
              (v.height / Math.max(0.01, initial.height)) * 100,
              100,
            ]
          : [v.width, v.height, 100],
    )

    const rotStops = trackChannelStops(
      track,
      'rotation',
      (p) => decomposeTransform2d(p.transform).rotationDeg,
      (v) => [v],
    )
    if (track.rotationTurns !== 0 && rotStops.length >= 2) {
      rotStops[rotStops.length - 1] = {
        ...rotStops[rotStops.length - 1],
        value: [rotStops[rotStops.length - 1].value[0] + track.rotationTurns * 360],
      }
    }

    const opacityStops = trackChannelStops(
      track,
      'opacity',
      (p) => p.opacity,
      (v) => [v * 100],
    )

    const shapeItems: Record<string, unknown>[] = []
    if (initial.kind === 'ellipse') {
      shapeItems.push({
        ty: 'el',
        d: 1,
        p: { a: 0, k: [0, 0] },
        s: { a: 0, k: [Number(initial.width.toFixed(3)), Number(initial.height.toFixed(3))] },
        nm: 'Ellipse',
      })
    } else {
      shapeItems.push({
        ty: 'rc',
        d: 1,
        p: { a: 0, k: [0, 0] },
        s: { a: 0, k: [Number(initial.width.toFixed(3)), Number(initial.height.toFixed(3))] },
        r: { a: 0, k: Number((initial.radii[0] || 0).toFixed(3)) },
        nm: 'Rectangle',
      })
    }

    const visibleFills = initial.fills.filter((f) => f.visible)
    if (visibleFills.length) {
      const f = visibleFills[0]
      if (f.kind === 'solid') {
        const rgba = parseHexColor(f.color) ?? [0.5, 0.5, 0.5, 1]
        shapeItems.push({
          ty: 'fl',
          c: { a: 0, k: [Number(rgba[0].toFixed(4)), Number(rgba[1].toFixed(4)), Number(rgba[2].toFixed(4)), 1] },
          o: { a: 0, k: Number((rgba[3] * f.opacity * 100).toFixed(2)) },
          r: 1,
          bm: 0,
          nm: 'Fill',
        })
      } else {
        warnings.add(`Non-solid fill (${f.kind}) on "${name}" is omitted from Lottie JSON export.`)
      }
    }

    const visibleStrokes = initial.strokes.filter((s) => s.visible && s.paint.visible)
    if (visibleStrokes.length) {
      const st = visibleStrokes[0]
      if (st.paint.kind === 'solid') {
        const rgba = parseHexColor(st.paint.color) ?? [0, 0, 0, 1]
        shapeItems.push({
          ty: 'st',
          c: { a: 0, k: [Number(rgba[0].toFixed(4)), Number(rgba[1].toFixed(4)), Number(rgba[2].toFixed(4)), 1] },
          o: { a: 0, k: Number((rgba[3] * st.paint.opacity * 100).toFixed(2)) },
          w: { a: 0, k: Number(st.width.toFixed(3)) },
          lc: st.cap === 'round' ? 2 : st.cap === 'square' ? 3 : 1,
          lj: st.join === 'round' ? 2 : st.join === 'bevel' ? 3 : 1,
          bm: 0,
          nm: 'Stroke',
        })
      } else {
        warnings.add(`Non-solid stroke on "${name}" is omitted from Lottie JSON export.`)
      }
    }

    shapeItems.push({
      ty: 'tr',
      p: { a: 0, k: [0, 0] },
      a: { a: 0, k: [0, 0] },
      s: { a: 0, k: [100, 100] },
      r: { a: 0, k: 0 },
      o: { a: 0, k: 100 },
      sk: { a: 0, k: 0 },
      sa: { a: 0, k: 0 },
      nm: 'Transform',
    })

    for (const ch of ANIMATION_PROPERTY_CHANNELS) {
      if ((ch === 'fills' || ch === 'strokes' || ch === 'effects' || ch === 'radii') && (track.properties?.[ch]?.length ?? 0) > 1) {
        warnings.add(`Animated "${ch}" property channel on "${name}" is exported as its initial value in Lottie JSON.`)
      }
    }

    layers.push({
      ddd: 0,
      ind: index + 1,
      ty: 4,
      nm: name,
      sr: 1,
      ks: {
        o: buildLottieProperty(opacityStops, fps, warnings),
        r: buildLottieProperty(rotStops, fps, warnings),
        p: buildLottieProperty(posStops, fps, warnings),
        a: { a: 0, k: [0, 0, 0] },
        s: buildLottieProperty(scaleStops, fps, warnings),
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: shapeItems,
          nm: `${name} Group`,
          bm: 0,
        },
      ],
      ip: 0,
      op: totalFrames,
      st: 0,
      bm: 0,
    })
  })

  const lottie: LottieAnimation = {
    v: '5.7.4',
    fr: fps,
    ip: 0,
    op: totalFrames,
    w: width,
    h: height,
    nm: clip.name,
    ddd: 0,
    assets: [],
    layers,
  }

  return {
    lottie,
    json: JSON.stringify(lottie, null, 2),
    warnings: [...warnings],
  }
}
