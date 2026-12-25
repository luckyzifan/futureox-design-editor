import type { CurveCommand, EllipseArc, Point } from './model'

const QUARTER_CIRCLE_KAPPA = (4 / 3) * Math.tan(Math.PI / 8)

export function clampedRectRadii(
  width: number,
  height: number,
  radii: readonly [number, number, number, number],
): [number, number, number, number] {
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
  const w = Math.max(0.01, width)
  const h = Math.max(0.01, height)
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
  if (!arc) return false
  const full = Math.abs(arc.sweepAngle) >= Math.PI * 2 - 1e-6
  return !full || arc.innerRadius > 1e-6
}

export function isFullDonutArc(arc: EllipseArc | undefined): boolean {
  if (!arc) return false
  return Math.abs(arc.sweepAngle) >= Math.PI * 2 - 1e-6 && arc.innerRadius > 1e-6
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
  if (!Number.isFinite(arc.sweepAngle) || Math.abs(arc.sweepAngle) <= 1e-9) return []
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
  const count = Math.max(3, Math.round(pointsCount ?? (kind === 'star' ? 5 : 3)))
  const inner = kind === 'star' ? (innerRadius ?? (3 - Math.sqrt(5)) / 2) : undefined
  const pts = regularPoints(width, height, count, inner)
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
