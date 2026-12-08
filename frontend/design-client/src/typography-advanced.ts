import { networkD } from './geometry'
import type { Edge, Network, Point } from './model'

export const MAX_OPENTYPE_FEATURES = 16
export const MAX_LIST_LEVEL = 4

export type OpenTypeFeatureSpec = {
  tag: string
  zh: string
  en: string
  sample: string
  defaultOn?: boolean
  exclusiveGroup?: 'numWidth' | 'numStyle' | 'verticalPos'
}

export type OpenTypeGroup = {
  id: string
  zh: string
  en: string
  items: readonly OpenTypeFeatureSpec[]
}

export const OPENTYPE_GROUPS: readonly OpenTypeGroup[] = [
  {
    id: 'ligatures',
    zh: '连字',
    en: 'Ligatures',
    items: [
      { tag: 'liga', zh: '标准连字', en: 'Standard', sample: 'fi', defaultOn: true },
      { tag: 'dlig', zh: '自由连字', en: 'Discretionary', sample: 'st' },
      { tag: 'clig', zh: '上下文连字', en: 'Contextual', sample: 'ct' },
    ],
  },
  {
    id: 'figures',
    zh: '数字样式',
    en: 'Numbers',
    items: [
      { tag: 'tnum', zh: '等宽数字', en: 'Tabular', sample: '012', exclusiveGroup: 'numWidth' },
      { tag: 'pnum', zh: '比例数字', en: 'Proportional', sample: '123', exclusiveGroup: 'numWidth' },
      { tag: 'lnum', zh: '等高数字', en: 'Lining', sample: '123', exclusiveGroup: 'numStyle' },
      { tag: 'onum', zh: '旧式数字', en: 'Oldstyle', sample: '123', exclusiveGroup: 'numStyle' },
      { tag: 'zero', zh: '斜线零', en: 'Slashed 0', sample: '0' },
      { tag: 'frac', zh: '分数', en: 'Fractions', sample: '½' },
    ],
  },
  {
    id: 'letterforms',
    zh: '字母与上下标',
    en: 'Letter forms',
    items: [
      { tag: 'smcp', zh: '小型大写', en: 'Small caps', sample: 'Abc' },
      { tag: 'c2sc', zh: '大写转小型', en: 'All small caps', sample: 'ABC' },
      { tag: 'sups', zh: '上标', en: 'Superscript', sample: 'x²', exclusiveGroup: 'verticalPos' },
      { tag: 'subs', zh: '下标', en: 'Subscript', sample: 'H₂', exclusiveGroup: 'verticalPos' },
    ],
  },
  {
    id: 'stylistic',
    zh: '字偶与风格集',
    en: 'Kerning & stylistic sets',
    items: [
      { tag: 'kern', zh: '字偶微调', en: 'Kerning', sample: 'AV', defaultOn: true },
      { tag: 'ss01', zh: '风格集 1', en: 'Set 01', sample: 'ss01' },
      { tag: 'ss02', zh: '风格集 2', en: 'Set 02', sample: 'ss02' },
      { tag: 'ss03', zh: '风格集 3', en: 'Set 03', sample: 'ss03' },
      { tag: 'ss04', zh: '风格集 4', en: 'Set 04', sample: 'ss04' },
    ],
  },
]

const ALL_OPENTYPE_SPECS: readonly OpenTypeFeatureSpec[] = OPENTYPE_GROUPS.flatMap(g => g.items)

function parseFeatureEntry(entry: string): { tag: string; enabled: boolean } | null {
  const trimmed = entry.trim()
  const match = /^(-)?([a-z0-9]{4})(?:=([01]))?$/.exec(trimmed)
  if (!match) return null
  const [, minus, tag, flag] = match
  const enabled = minus ? false : flag === '0' ? false : true
  return { tag, enabled }
}

export function openTypeFeatureState(
  features: readonly string[] | undefined,
  tag: string,
  defaultOn = false,
): boolean {
  let state = defaultOn
  for (const raw of features ?? []) {
    const parsed = parseFeatureEntry(raw)
    if (parsed && parsed.tag === tag) state = parsed.enabled
  }
  return state
}

/** Toggles an OpenType feature tag cleanly while preserving custom tags,
 * respecting mutually exclusive groups (e.g. tnum/pnum, lnum/onum, sups/subs)
 * and the 16-tag kernel validation limit. */
export function toggleOpenTypeFeature(
  features: readonly string[] | undefined,
  spec: OpenTypeFeatureSpec,
): string[] | undefined {
  const current = openTypeFeatureState(features, spec.tag, !!spec.defaultOn)
  const nextEnabled = !current
  const groupTags = spec.exclusiveGroup
    ? new Set(ALL_OPENTYPE_SPECS.filter(s => s.exclusiveGroup === spec.exclusiveGroup).map(s => s.tag))
    : new Set([spec.tag])

  const filtered = (features ?? []).filter(raw => {
    const parsed = parseFeatureEntry(raw)
    if (!parsed) return true
    if (parsed.tag === spec.tag) return false
    if (nextEnabled && groupTags.has(parsed.tag)) return false
    return true
  })

  if (spec.defaultOn) {
    if (!nextEnabled) {
      if (filtered.length < MAX_OPENTYPE_FEATURES) filtered.push(`-${spec.tag}`)
    }
  } else {
    if (nextEnabled) {
      if (filtered.length < MAX_OPENTYPE_FEATURES) filtered.push(spec.tag)
    }
  }
  return filtered.length ? filtered : undefined
}

const BULLET_MARKERS = ['•', '◦', '▪', '▸', '–'] as const
const ORDERED_MARKERS = ['1.', 'a.', 'i.', '(1)', '(a)'] as const

export function clampListLevel(level: number): number {
  if (!Number.isFinite(level)) return 0
  return Math.max(0, Math.min(MAX_LIST_LEVEL, Math.round(level)))
}

export function listLevelPreviewMarker(kind: 'bullet' | 'ordered', level: number): string {
  const clamped = clampListLevel(level)
  return kind === 'ordered' ? ORDERED_MARKERS[clamped] : BULLET_MARKERS[clamped]
}

function cubicAt(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const s = 1 - t
  return {
    x: s * s * s * a.x + 3 * s * s * t * b.x + 3 * s * t * t * c.x + t * t * t * d.x,
    y: s * s * s * a.y + 3 * s * s * t * b.y + 3 * s * t * t * c.y + t * t * t * d.y,
  }
}

export type TextPathPolyline = {
  points: Point[]
  distances: number[]
  totalLength: number
}

function orderNetworkEdges(network: Network): { edge: Edge; reversed: boolean }[] {
  if (!network.edges.length) return []
  const degree = new Map<string, number>()
  for (const e of network.edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1)
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1)
  }
  const used = new Set<string>()
  const ordered: { edge: Edge; reversed: boolean }[] = []
  const startVertex =
    network.vertices.find(v => (degree.get(v.id) ?? 0) === 1)?.id ?? network.edges[0].from

  let current = startVertex
  while (ordered.length < network.edges.length) {
    const nextEdge = network.edges.find(
      e => !used.has(e.id) && (e.from === current || e.to === current),
    )
    if (nextEdge) {
      used.add(nextEdge.id)
      const reversed = nextEdge.to === current && nextEdge.from !== current
      ordered.push({ edge: nextEdge, reversed })
      current = reversed ? nextEdge.from : nextEdge.to
    } else {
      const remaining = network.edges.find(e => !used.has(e.id))
      if (!remaining) break
      used.add(remaining.id)
      ordered.push({ edge: remaining, reversed: false })
      current = remaining.to
    }
  }
  return ordered
}

export function buildTextPathPolyline(
  network: Network,
  reverse: boolean,
  subdivisions = 24,
): TextPathPolyline {
  const verts = new Map(network.vertices.map(v => [v.id, v]))
  const chain = orderNetworkEdges(network)
  const points: Point[] = []
  for (const { edge, reversed } of chain) {
    const start = verts.get(reversed ? edge.to : edge.from)
    const end = verts.get(reversed ? edge.from : edge.to)
    if (!start || !end) continue
    const c1 = reversed ? (edge.c2 || start) : (edge.c1 || start)
    const c2 = reversed ? (edge.c1 || end) : (edge.c2 || end)
    const firstStep = points.length === 0 ? 0 : 1
    for (let i = firstStep; i <= subdivisions; i++) {
      points.push(cubicAt(start, c1, c2, end, i / subdivisions))
    }
  }
  if (reverse) points.reverse()
  const distances: number[] = points.length ? [0] : []
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
    distances.push(total)
  }
  return { points, distances, totalLength: total }
}

export type TextPathSample = {
  anchor: Point
  tangent: Point
  normalVec: Point
  baselinePoint: Point
  endPoint: Point
  totalLength: number
  spineD: string
}

export function sampleTextPathAtDistance(
  network: Network,
  offset: number,
  normal: number,
  reverse: boolean,
): TextPathSample | null {
  const poly = buildTextPathPolyline(network, reverse)
  if (poly.points.length < 2 || poly.totalLength <= 1e-6) return null
  const clamped = Math.max(0, Math.min(poly.totalLength, Number.isFinite(offset) ? offset : 0))
  let idx = 0
  while (idx < poly.distances.length - 2 && poly.distances[idx + 1] < clamped) idx++
  const d0 = poly.distances[idx]
  const d1 = poly.distances[idx + 1]
  const segLen = Math.max(d1 - d0, 1e-6)
  const t = Math.max(0, Math.min(1, (clamped - d0) / segLen))
  const p0 = poly.points[idx]
  const p1 = poly.points[idx + 1]
  const anchor: Point = {
    x: p0.x + (p1.x - p0.x) * t,
    y: p0.y + (p1.y - p0.y) * t,
  }
  const dx = p1.x - p0.x
  const dy = p1.y - p0.y
  const len = Math.hypot(dx, dy) || 1
  const tangent: Point = { x: dx / len, y: dy / len }
  // Outward/upward normal perpendicular to tangent
  const normalVec: Point = { x: tangent.y, y: -tangent.x }
  const safeNormal = Number.isFinite(normal) ? normal : 0
  const baselinePoint: Point = {
    x: anchor.x + normalVec.x * safeNormal,
    y: anchor.y + normalVec.y * safeNormal,
  }
  return {
    anchor,
    tangent,
    normalVec,
    baselinePoint,
    endPoint: poly.points[poly.points.length - 1],
    totalLength: poly.totalLength,
    spineD: networkD(network),
  }
}

export function projectPointOntoTextPath(
  network: Network,
  localPoint: Point,
  reverse: boolean,
): { offset: number; normal: number; distance: number } | null {
  const poly = buildTextPathPolyline(network, reverse)
  if (poly.points.length < 2 || !Number.isFinite(localPoint.x) || !Number.isFinite(localPoint.y)) {
    return null
  }
  let bestDist = Infinity
  let bestOffset = 0
  let bestNormal = 0
  for (let i = 0; i < poly.points.length - 1; i++) {
    const a = poly.points[i]
    const b = poly.points[i + 1]
    const abx = b.x - a.x
    const aby = b.y - a.y
    const segLenSq = abx * abx + aby * aby
    if (segLenSq <= 1e-10) continue
    const t = Math.max(0, Math.min(1, ((localPoint.x - a.x) * abx + (localPoint.y - a.y) * aby) / segLenSq))
    const px = a.x + abx * t
    const py = a.y + aby * t
    const dist = Math.hypot(localPoint.x - px, localPoint.y - py)
    if (dist < bestDist) {
      bestDist = dist
      const segLen = Math.sqrt(segLenSq)
      bestOffset = poly.distances[i] + segLen * t
      const tx = abx / segLen
      const ty = aby / segLen
      const nx = ty
      const ny = -tx
      bestNormal = (localPoint.x - px) * nx + (localPoint.y - py) * ny
    }
  }
  return {
    offset: Math.round(bestOffset * 10) / 10,
    normal: Math.round(bestNormal * 10) / 10,
    distance: bestDist,
  }
}
