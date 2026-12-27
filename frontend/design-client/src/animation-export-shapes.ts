import {
  decomposeTransform2d,
  sampleEasing,
  semanticTrackKeyframes,
  type AnimationClip,
  type AnimationTrack,
  type Easing,
  type Pose,
} from './animation'
import { resolveDocumentFontFamily } from './font-family-resolution'
import type { CurveCommand, DesignDocument, DesignNode, EllipseArc, Point } from './model'

const QUARTER_CIRCLE_KAPPA = (4 / 3) * Math.tan(Math.PI / 8)

export function clampedRectRadii(
  width: number,
  height: number,
  radii: readonly [number, number, number, number],
): [number, number, number, number] {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return [0, 0, 0, 0]
  const raw = [0, 1, 2, 3].map((i) => Math.max(0, Number.isFinite(radii[i]) ? radii[i] : 0))
  const w = Math.max(0.01, width)
  const h = Math.max(0.01, height)
  const scale = Math.min(
    1,
    raw[0] + raw[1] > 0 ? w / (raw[0] + raw[1]) : 1,
    raw[2] + raw[3] > 0 ? w / (raw[2] + raw[3]) : 1,
    raw[0] + raw[3] > 0 ? h / (raw[0] + raw[3]) : 1,
    raw[1] + raw[2] > 0 ? h / (raw[1] + raw[2]) : 1,
  )
  return [raw[0] * scale, raw[1] * scale, raw[2] * scale, raw[3] * scale]
}

export function hasUniformRadii(radii: readonly [number, number, number, number]): boolean {
  return (
    Math.abs(radii[0] - radii[1]) <= 1e-4 &&
    Math.abs(radii[0] - radii[2]) <= 1e-4 &&
    Math.abs(radii[0] - radii[3]) <= 1e-4
  )
}

export function roundedRectCurveCommands(
  width: number,
  height: number,
  radii: readonly [number, number, number, number],
): CurveCommand[] {
  const w = Number.isFinite(width) ? Math.max(0.01, width) : 0.01
  const h = Number.isFinite(height) ? Math.max(0.01, height) : 0.01
  const [tl, tr, br, bl] = clampedRectRadii(w, h, radii)
  const k = QUARTER_CIRCLE_KAPPA
  const cmds: CurveCommand[] = []

  const startX = 0
  const startY = tl > 1e-6 ? tl : 0
  cmds.push({ move: [startX, startY] })
  let curX = startX
  let curY = startY

  const lineTo = (x: number, y: number) => {
    if (Math.hypot(x - curX, y - curY) > 1e-6) {
      cmds.push({ line: [x, y] })
      curX = x
      curY = y
    }
  }

  if (tl > 1e-6) {
    cmds.push({ cubic: [0, tl * (1 - k), tl * (1 - k), 0, tl, 0] })
    curX = tl
    curY = 0
  }

  lineTo(w - tr, 0)
  if (tr > 1e-6) {
    cmds.push({ cubic: [w - tr * (1 - k), 0, w, tr * (1 - k), w, tr] })
    curX = w
    curY = tr
  }

  lineTo(w, h - br)
  if (br > 1e-6) {
    cmds.push({ cubic: [w, h - br * (1 - k), w - br * (1 - k), h, w - br, h] })
    curX = w - br
    curY = h
  }

  lineTo(bl, h)
  if (bl > 1e-6) {
    cmds.push({ cubic: [bl * (1 - k), h, 0, h - bl * (1 - k), 0, h - bl] })
    curX = 0
    curY = h - bl
  }

  cmds.push('close')
  return cmds
}

export function hasNonTrivialArc(arc: EllipseArc | undefined): arc is EllipseArc {
  if (!arc || !Number.isFinite(arc.startAngle) || !Number.isFinite(arc.sweepAngle)) return false
  const full = Math.abs(arc.sweepAngle) >= Math.PI * 2 - 1e-6
  return !full || (Number.isFinite(arc.innerRadius) && arc.innerRadius > 1e-6)
}

export function isFullDonutArc(arc: EllipseArc | undefined): boolean {
  if (!arc || !Number.isFinite(arc.startAngle) || !Number.isFinite(arc.sweepAngle)) return false
  return Math.abs(arc.sweepAngle) >= Math.PI * 2 - 1e-6 && Number.isFinite(arc.innerRadius) && arc.innerRadius > 1e-6
}

function appendEllipticalArcCubics(
  cmds: CurveCommand[],
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngle: number,
  sweepAngle: number,
): void {
  const steps = Math.max(1, Math.ceil(Math.abs(sweepAngle) / (Math.PI / 2)))
  const step = sweepAngle / steps
  const k = (4 / 3) * Math.tan(step / 4)
  for (let i = 0; i < steps; i++) {
    const a0 = startAngle + i * step
    const a1 = startAngle + (i + 1) * step
    const cos0 = Math.cos(a0)
    const sin0 = Math.sin(a0)
    const cos1 = Math.cos(a1)
    const sin1 = Math.sin(a1)
    const p0x = cx + cos0 * rx
    const p0y = cy + sin0 * ry
    const p3x = cx + cos1 * rx
    const p3y = cy + sin1 * ry
    const c1x = p0x - k * sin0 * rx
    const c1y = p0y + k * cos0 * ry
    const c2x = p3x + k * sin1 * rx
    const c2y = p3y - k * cos1 * ry
    cmds.push({ cubic: [c1x, c1y, c2x, c2y, p3x, p3y] })
  }
}

export function ellipseArcCurveCommands(
  width: number,
  height: number,
  arc: EllipseArc,
): CurveCommand[] {
  if (
    !Number.isFinite(width) || !Number.isFinite(height) ||
    !Number.isFinite(arc.startAngle) || !Number.isFinite(arc.sweepAngle) ||
    Math.abs(arc.sweepAngle) <= 1e-9
  ) return []
  const cx = Math.max(0.01, width) * 0.5
  const cy = Math.max(0.01, height) * 0.5
  const innerRatio = Math.min(1, Math.max(0, Number.isFinite(arc.innerRadius) ? arc.innerRadius : 0))
  const full = Math.abs(arc.sweepAngle) >= Math.PI * 2 - 1e-6
  const sweep = full ? Math.sign(arc.sweepAngle) * Math.PI * 2 : arc.sweepAngle
  const endAngle = arc.startAngle + sweep
  const pt = (angle: number, scale: number): [number, number] => [
    cx + Math.cos(angle) * cx * scale,
    cy + Math.sin(angle) * cy * scale,
  ]

  const cmds: CurveCommand[] = [{ move: pt(arc.startAngle, 1) }]
  appendEllipticalArcCubics(cmds, cx, cy, cx, cy, arc.startAngle, sweep)

  if (innerRatio > 1e-6) {
    const innerStart = pt(endAngle, innerRatio)
    if (full) {
      cmds.push('close')
      cmds.push({ move: innerStart })
    } else {
      cmds.push({ line: innerStart })
    }
    appendEllipticalArcCubics(cmds, cx, cy, cx * innerRatio, cy * innerRatio, endAngle, -sweep)
  } else if (!full) {
    cmds.push({ line: [cx, cy] })
  }
  cmds.push('close')
  return cmds
}

export function polygonCurveCommands(
  points: readonly Point[],
  cornerRadius = 0,
  smoothing = 0,
): CurveCommand[] {
  if (points.length < 3) return []
  const radius = Number.isFinite(cornerRadius) ? Math.max(0, cornerRadius) : 0
  if (radius <= 1e-6) {
    const cmds: CurveCommand[] = [{ move: [points[0].x, points[0].y] }]
    for (let i = 1; i < points.length; i++) cmds.push({ line: [points[i].x, points[i].y] })
    cmds.push('close')
    return cmds
  }
  const smooth = Math.min(1, Math.max(0, Number.isFinite(smoothing) ? smoothing : 0))
  const spread = 1 + smooth
  const corners: Array<{ entry: Point; exit: Point; cubic?: [number, number, number, number, number, number] }> = []
  for (let i = 0; i < points.length; i++) {
    const at = points[i]
    const before = points[(i + points.length - 1) % points.length]
    const after = points[(i + 1) % points.length]
    const l1 = Math.hypot(before.x - at.x, before.y - at.y)
    const l2 = Math.hypot(after.x - at.x, after.y - at.y)
    if (l1 <= 1e-12 || l2 <= 1e-12) {
      corners.push({ entry: at, exit: at })
      continue
    }
    const ux = (before.x - at.x) / l1
    const uy = (before.y - at.y) / l1
    const vx = (after.x - at.x) / l2
    const vy = (after.y - at.y) / l2
    const cross = ux * vy - uy * vx
    const half = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy))) / 2
    const bisector = Math.hypot(ux + vx, uy + vy)
    if (!Number.isFinite(half) || Math.sin(half) < 1e-12 || bisector < 1e-12 || Math.abs(cross) < 1e-12) {
      corners.push({ entry: at, exit: at })
      continue
    }
    const distance = Math.min((radius * spread) / Math.tan(half), l1 / 2, l2 / 2)
    const r = (distance * Math.tan(half)) / spread
    const entry = { x: at.x + ux * distance, y: at.y + uy * distance }
    const exit = { x: at.x + vx * distance, y: at.y + vy * distance }
    const reach = (r * spread) / Math.sin(half)
    const center = { x: at.x + ((ux + vx) / bisector) * reach, y: at.y + ((uy + vy) / bisector) * reach }
    const sweep = -(Math.PI - 2 * half) * Math.sign(cross)
    const k = (4 / 3) * Math.tan(Math.abs(sweep) / 4) * r * spread
    const sign = Math.sign(sweep)
    const unitTangent = (p: Point): Point => {
      const tx = -(p.y - center.y) * sign
      const ty = (p.x - center.x) * sign
      const len = Math.max(1e-12, Math.hypot(tx, ty))
      return { x: (tx / len) * k, y: (ty / len) * k }
    }
    const tin = unitTangent(entry)
    const tout = unitTangent(exit)
    corners.push({
      entry,
      exit,
      cubic: [entry.x + tin.x, entry.y + tin.y, exit.x - tout.x, exit.y - tout.y, exit.x, exit.y],
    })
  }
  const cmds: CurveCommand[] = [{ move: [corners[0].entry.x, corners[0].entry.y] }]
  let cur = corners[0].entry
  for (let i = 0; i < corners.length; i++) {
    const corner = corners[i]
    if (i > 0 && Math.hypot(corner.entry.x - cur.x, corner.entry.y - cur.y) > 1e-6) {
      cmds.push({ line: [corner.entry.x, corner.entry.y] })
      cur = corner.entry
    }
    if (corner.cubic) {
      cmds.push({ cubic: corner.cubic })
      cur = corner.exit
    } else if (Math.hypot(corner.exit.x - cur.x, corner.exit.y - cur.y) > 1e-6) {
      cmds.push({ line: [corner.exit.x, corner.exit.y] })
      cur = corner.exit
    }
  }
  cmds.push('close')
  return cmds
}

export function regularShapeCornerCommands(
  kind: 'polygon' | 'star',
  width: number,
  height: number,
  pointsCount: number | undefined,
  innerRadius: number | undefined,
  cornerRadius: number,
  smoothing: number,
  regularPoints: (w: number, h: number, count: number, inner?: number) => Point[],
): { points: Point[]; commands: CurveCommand[]; hasCorner: boolean } {
  const defaultCount = kind === 'star' ? 5 : 3
  const count = typeof pointsCount === 'number' && Number.isFinite(pointsCount)
    ? Math.max(3, Math.round(pointsCount))
    : defaultCount
  const defaultInner = (3 - Math.sqrt(5)) / 2
  const inner = kind === 'star'
    ? (typeof innerRadius === 'number' && Number.isFinite(innerRadius) ? innerRadius : defaultInner)
    : undefined
  const w = Number.isFinite(width) ? Math.max(0.01, width) : 0.01
  const h = Number.isFinite(height) ? Math.max(0.01, height) : 0.01
  const pts = regularPoints(w, h, count, inner)
  const hasCorner = Number.isFinite(cornerRadius) && cornerRadius > 1e-6
  return {
    points: pts,
    commands: polygonCurveCommands(pts, hasCorner ? cornerRadius : 0, smoothing),
    hasCorner,
  }
}

export function collectSmilPaintWarnings(
  name: string,
  fills: ReadonlyArray<{ visible: boolean; kind: string }>,
  strokes: ReadonlyArray<{ visible: boolean; paint: { visible: boolean; kind: string } }>,
  warnings: Set<string>,
): void {
  const visibleFills = fills.filter((item) => item.visible)
  if (visibleFills.length > 1) {
    warnings.add(`Multiple visible fills (${visibleFills.length}) on "${name}" are collapsed to the topmost solid fill in SVG SMIL export.`)
  }
  for (const item of visibleFills) {
    if (item.kind !== 'solid') {
      warnings.add(`Non-solid fill (${item.kind}) on "${name}" is omitted from SVG SMIL export.`)
    }
  }
  const visibleStrokes = strokes.filter((item) => item.visible && item.paint.visible)
  if (visibleStrokes.length > 1) {
    warnings.add(`Multiple visible strokes (${visibleStrokes.length}) on "${name}" are collapsed to the topmost solid stroke in SVG SMIL export.`)
  }
  for (const item of visibleStrokes) {
    if (item.paint.kind !== 'solid') {
      warnings.add(`Non-solid stroke (${item.paint.kind}) on "${name}" is omitted from SVG SMIL export.`)
    }
  }
}

function canonicalRotationDeg(transform: Pose['transform']): number {
  const d = decomposeTransform2d(transform)
  return d.sy < 0 ? d.rotationDeg + 180 : d.rotationDeg
}

/** Sample continuous unwrapped rotation degrees for a track at `timeMs`,
 * preserving both `track.properties.rotation` values beyond ±180° and
 * multi-turn `track.rotationTurns` without matrix wraparound reversals. */
export function unwrappedTrackRotationAt(track: AnimationTrack, timeMs: number): number {
  const rotProps = track.properties?.rotation
  const baseKeys = rotProps?.length ? [] : semanticTrackKeyframes(track)
  const keys = rotProps?.length ? rotProps : baseKeys
  if (!keys.length) return 0
  const angles = rotProps?.length
    ? rotProps.map(key => key.value)
    : [canonicalRotationDeg(baseKeys[0].value.transform)]
  for (let i = 0; i < baseKeys.length - 1; i++) {
    const pa = canonicalRotationDeg(baseKeys[i].value.transform)
    const pb = canonicalRotationDeg(baseKeys[i + 1].value.transform)
    let delta = pb - pa
    while (delta > 180) delta -= 360
    while (delta < -180) delta += 360
    angles.push(angles[i] + delta)
  }
  // rotationTurns belongs to the whole track. Distribute it at key times
  // before easing each segment, matching the Lottie keyframe values.
  const first = keys[0].timeMs
  const last = keys[keys.length - 1].timeMs
  if (last > first && typeof track.rotationTurns === 'number' && Number.isFinite(track.rotationTurns) && track.rotationTurns) {
    for (let i = 1; i < keys.length; i++) {
      angles[i] += 360 * track.rotationTurns * ((keys[i].timeMs - first) / (last - first))
    }
  }
  const finiteOrZero = (value: number) => (Number.isFinite(value) ? value : 0)
  if (keys.length === 1 || !Number.isFinite(timeMs) || timeMs <= first) return finiteOrZero(angles[0])
  if (timeMs >= last) return finiteOrZero(angles[angles.length - 1])
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]
    const b = keys[i + 1]
    if (timeMs <= b.timeMs) {
      const span = b.timeMs - a.timeMs
      if (span <= 0) return finiteOrZero(angles[i])
      const eased = sampleEasing(a.easing, (timeMs - a.timeMs) / span, span)
      return finiteOrZero(angles[i] + (angles[i + 1] - angles[i]) * eased)
    }
  }
  return finiteOrZero(angles[angles.length - 1])
}

export function renderSmilTextElement(
  node: DesignNode | undefined,
  initial: { width: number; height: number },
  doc: DesignDocument,
  fmt: (n: number, digits?: number) => string,
  xmlEscape: (text: string) => string,
): string {
  const fontSize = typeof node?.fontSize === 'number' && Number.isFinite(node.fontSize) && node.fontSize > 0
    ? node.fontSize
    : 16
  const style = node?.textStyle
  const family =
    (style?.fontId && doc.fonts?.[style.fontId]?.family) ||
    (style?.fontId && style.fontId !== 'default' ? style.fontId : resolveDocumentFontFamily(doc, style?.fontId))
  const weight = style?.weight ?? 400
  const align = style?.align
  const textAnchor = align === 'center' ? 'middle' : align === 'end' ? 'end' : 'start'
  const anchorX = align === 'center' ? initial.width * 0.5 : align === 'end' ? initial.width : 0
  const lineHeight = typeof style?.lineHeightPixels === 'number' && Number.isFinite(style.lineHeightPixels) && style.lineHeightPixels > 0
    ? style.lineHeightPixels
    : fontSize * (style?.lineHeight && Number.isFinite(style.lineHeight) && style.lineHeight > 0 ? style.lineHeight : 1.2)
  const attrs: string[] = [
    `x="${fmt(anchorX)}"`,
    `y="${fmt(fontSize)}"`,
    `font-family="${xmlEscape(family)}"`,
    `font-size="${fmt(fontSize)}"`,
    `font-weight="${Math.round(weight)}"`,
    ...(style?.italic ? ['font-style="italic"'] : []),
    `text-anchor="${textAnchor}"`,
    ...(style?.letterSpacing && Math.abs(style.letterSpacing) > 1e-4 ? [`letter-spacing="${fmt(style.letterSpacing)}"`] : []),
  ]
  const rawText = node?.text ?? ''
  const lines = rawText.split(/\r?\n/)
  const content = lines.length > 1
    ? lines
        .map((line, idx) => `<tspan x="${fmt(anchorX)}" y="${fmt(fontSize + idx * lineHeight)}">${xmlEscape(line)}</tspan>`)
        .join('')
    : xmlEscape(lines[0] ?? '')
  return `<text ${attrs.join(' ')}>${content}</text>`
}

export function collectMotionTrackWarnings(
  clip: AnimationClip,
  target: 'css' | 'smil' | 'lottie',
  warnings: Set<string>,
  exportedLottieTrimNodeIds?: ReadonlySet<string>,
): void {
  const trims = clip.motion?.pathTrims ?? []
  const textAnims = clip.motion?.textAnimations ?? []
  if (target === 'css') {
    if (trims.length > 0) {
      warnings.add('Path trim tracks (pathTrims) are omitted from CSS @keyframes; use Lottie JSON or video export.')
    }
    if (textAnims.length > 0) {
      warnings.add('Text range animations (textAnimations) are omitted from CSS @keyframes; use native playback or video export.')
    }
    return
  }
  if (target === 'smil') {
    if (trims.length > 0) {
      warnings.add('Path trim tracks (pathTrims) are omitted from SVG SMIL export; use Lottie JSON or video export.')
    }
    if (textAnims.length > 0) {
      warnings.add('Text range animations (textAnimations) are omitted from SVG SMIL export; use native playback or video export.')
    }
    return
  }
  if (textAnims.length > 0) {
    warnings.add('Text range animations (textAnimations) are omitted from Lottie JSON export; use native playback or video export.')
  }
  if (trims.some((pt) => !exportedLottieTrimNodeIds?.has(pt.nodeId))) {
    warnings.add('Path trim tracks (pathTrims) without a matching shape layer track are omitted from Lottie JSON export.')
  }
}

export function buildLottieTextOpacityStops(
  track: AnimationTrack,
  opacityStops: ReadonlyArray<{ timeMs: number; value: number[]; easing: Easing }>,
  clampTime: (timeMs: number) => number,
  sampleLayerOpacity: (timeMs: number) => number,
  sampleFillAlpha: (timeMs: number) => number,
): Array<{ timeMs: number; value: number[]; easing: Easing }> {
  const fillKeys = track.properties?.fills ?? []
  const timeSet = new Set<number>()
  for (const stop of opacityStops) timeSet.add(clampTime(stop.timeMs))
  for (const key of fillKeys) timeSet.add(clampTime(key.timeMs))
  for (const key of semanticTrackKeyframes(track)) timeSet.add(clampTime(key.timeMs))
  const sortedTimes = [...timeSet].sort((a, b) => a - b)
  const easingAt = (stops: ReadonlyArray<{ timeMs: number; easing: Easing }>, tMs: number): Easing => {
    let active: Easing = { kind: 'linear' }
    for (const stop of stops) {
      if (stop.timeMs <= tMs + 1e-6) active = stop.easing
      else break
    }
    return active
  }
  const opacityConstant = opacityStops.length <= 1 ||
    opacityStops.every((stop) => Math.abs(stop.value[0] - opacityStops[0].value[0]) < 1e-4)
  return sortedTimes.map((timeMs) => {
    const easing = opacityConstant && fillKeys.length > 0
      ? easingAt(fillKeys, timeMs)
      : easingAt(opacityStops, timeMs)
    const opacityPct = Math.round(sampleLayerOpacity(timeMs) * sampleFillAlpha(timeMs) * 10000) / 10000
    return { timeMs, value: [opacityPct], easing }
  })
}
