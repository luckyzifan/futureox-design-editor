import { cubicAt, networkD, strokeWalks, vertexIndex } from './geometry'
import type { Network, Point } from './model'
import { parseOpenTypeFeature } from './opentype-features'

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
      { tag: 'clig', zh: '上下文连字', en: 'Contextual', sample: 'ct', defaultOn: true },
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
      { tag: 'case', zh: '大写敏感标点', en: 'Case-sensitive forms', sample: '(A)' },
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
  return parseOpenTypeFeature(entry.trim())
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

/** Sets a single OpenType feature tag to an explicit enabled/disabled state
 * while preserving unrelated tags, mutually exclusive groups, and the 16-tag cap. */
export function setOpenTypeFeature(
  features: readonly string[] | undefined,
  spec: OpenTypeFeatureSpec,
  nextEnabled: boolean,
): string[] | undefined {
  const groupTags = spec.exclusiveGroup
    ? new Set(ALL_OPENTYPE_SPECS.filter(s => s.exclusiveGroup === spec.exclusiveGroup).map(s => s.tag))
    : new Set([spec.tag])

  const deduped = new Map<string, string>()
  for (const raw of features ?? []) {
    const trimmed = raw.trim()
    const parsed = parseFeatureEntry(trimmed)
    if (!parsed) continue
    if (parsed.tag === spec.tag) continue
    if (nextEnabled && groupTags.has(parsed.tag)) continue
    if (deduped.has(parsed.tag)) deduped.delete(parsed.tag)
    deduped.set(parsed.tag, trimmed)
  }
  const filtered = [...deduped.values()].slice(0, MAX_OPENTYPE_FEATURES)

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

/** Toggles an OpenType feature tag cleanly while preserving custom tags,
 * respecting mutually exclusive groups (e.g. tnum/pnum, lnum/onum, sups/subs)
 * and the 16-tag kernel validation limit. */
export function toggleOpenTypeFeature(
  features: readonly string[] | undefined,
  spec: OpenTypeFeatureSpec,
): string[] | undefined {
  const current = openTypeFeatureState(features, spec.tag, !!spec.defaultOn)
  return setOpenTypeFeature(features, spec, !current)
}

const BULLET_MARKERS = ['•', '◦', '▪', '▸', '–'] as const
const ORDERED_MARKERS = ['1.', 'a.', 'i.', '(1)', '(a)'] as const
const CHECKLIST_MARKERS = ['☐', '☐', '☐', '☐', '☐'] as const

export function clampListLevel(level: number): number {
  if (!Number.isFinite(level)) return 0
  return Math.max(0, Math.min(MAX_LIST_LEVEL, Math.round(level)))
}

export function listLevelPreviewMarker(kind: 'bullet' | 'ordered' | 'checklist', level: number): string {
  const clamped = clampListLevel(level)
  return kind === 'ordered' ? ORDERED_MARKERS[clamped] : kind === 'checklist' ? CHECKLIST_MARKERS[clamped] : BULLET_MARKERS[clamped]
}

const STATIC_SPECS = new Map(ALL_OPENTYPE_SPECS.map(spec => [spec.tag, spec]))
const ADDITIONAL_SPECS: readonly OpenTypeFeatureSpec[] = [
  { tag: 'calt', zh: '上下文替代', en: 'Contextual alternates', sample: '->', defaultOn: true },
  { tag: 'ordn', zh: '序数', en: 'Ordinals', sample: '1º' },
  { tag: 'hlig', zh: '历史连字', en: 'Historical ligatures', sample: 'ſt' },
  { tag: 'salt', zh: '风格替代', en: 'Stylistic alternates', sample: 'a' },
  { tag: 'titl', zh: '标题替代', en: 'Titling alternates', sample: 'Ag' },
]
/** Build the OpenType chip groups for the active font's real GSUB table.
 * With no readable GSUB table (the bundled/default resource has no bytes in
 * pure unit tests), keep the historical static panel so offline editing stays
 * deterministic. */
const PANEL_TAGS = new Set<string>([
  ...ALL_OPENTYPE_SPECS.map(spec => spec.tag),
  'calt', 'ordn', 'hlig', 'salt', 'titl',
  ...Array.from({ length: 20 }, (_, index) => `ss${String(index + 1).padStart(2, '0')}`),
  ...Array.from({ length: 99 }, (_, index) => `cv${String(index + 1).padStart(2, '0')}`),
])
export function openTypeGroupsForFont(features: readonly { tag: string; uiName?: string }[], _locale: 'zh-CN' | 'en' = 'zh-CN'): readonly OpenTypeGroup[] {
  if (!features.length) return OPENTYPE_GROUPS
  const supported = new Map<string, string | undefined>()
  for (const feature of features) {
    if (!PANEL_TAGS.has(feature.tag)) continue
    const trimmed = typeof feature.uiName === 'string' ? feature.uiName.trim() : ''
    const normalized = trimmed || undefined
    if (!supported.has(feature.tag) || (normalized && !supported.get(feature.tag))) {
      supported.set(feature.tag, normalized)
    }
  }
  if (!supported.size) return []
  const dynamicName = (tag: string): string => supported.get(tag) ?? ''
  const makeSpec = (tag: string): OpenTypeFeatureSpec => {
    const existing = STATIC_SPECS.get(tag)
    if (existing) {
      const custom = dynamicName(tag)
      return custom ? { ...existing, zh: custom, en: custom } : existing
    }
    const extra = ADDITIONAL_SPECS.find(spec => spec.tag === tag)
    if (extra) {
      const custom = dynamicName(tag)
      return custom ? { ...extra, zh: custom, en: custom } : extra
    }
    const ss = /^ss(0[1-9]|1[0-9]|20)$/.exec(tag)
    if (ss) {
      const n = Number(ss[1])
      const custom = dynamicName(tag)
      return { tag, zh: custom || `风格集 ${n}`, en: custom || `Set ${String(n).padStart(2, '0')}`, sample: tag }
    }
    const cv = /^cv([0-9]{2}|[1-9][0-9]?)$/.exec(tag)
    if (cv) {
      const n = Number(cv[1])
      const custom = dynamicName(tag)
      return { tag, zh: custom || `字符变体 ${n}`, en: custom || `Variant ${String(n).padStart(2, '0')}`, sample: tag }
    }
    return { tag, zh: tag, en: tag, sample: tag }
  }
  const base = OPENTYPE_GROUPS.map(group => ({
    ...group,
    items: group.items.map(item => item.tag).filter(tag => supported.has(tag)).map(makeSpec),
  })).filter(group => group.items.length > 0)
  const known = new Set(base.flatMap(group => group.items.map(item => item.tag)))
  const extras = [...supported.keys()].filter(tag => !known.has(tag)).map(makeSpec)
  const ligatureExtras = extras.filter(spec => ['calt', 'hlig', 'ordn'].includes(spec.tag))
  const variants = extras.filter(spec => spec.tag.startsWith('cv') || spec.tag.startsWith('ss') || ['salt', 'titl'].includes(spec.tag))
  const others = extras.filter(spec => !ligatureExtras.includes(spec) && !variants.includes(spec))
  const result: OpenTypeGroup[] = base.map(group => ({ ...group, items: [...group.items] }))
  const push = (id: string, zh: string, en: string, items: OpenTypeFeatureSpec[]) => {
    if (items.length) result.push({ id, zh, en, items })
  }
  push('contextual', '上下文与序数', 'Contextual & ordinals', ligatureExtras)
  push('variants', '风格与字符变体', 'Sets & variants', variants)
  push('other', '其他特性', 'Other features', others)
  return result
}

export type TextPathPolyline = {
  points: Point[]
  distances: number[]
  totalLength: number
  closed?: boolean
}

export function isSingleContinuousTextPath(network: Network): boolean {
  if (!network || network.vertices.length > 10000 || network.edges.length === 0 || network.edges.length > 10000) {
    return false
  }
  const poly = buildTextPathPolyline(network, false)
  return poly.points.length >= 2 && poly.totalLength > 1e-6
}

const MAX_TEXT_PATH_SUBDIVISIONS = 256
const isFinitePoint = (point: Point | undefined): point is Point =>
  !!point && Number.isFinite(point.x) && Number.isFinite(point.y)

export function buildTextPathPolyline(
  network: Network,
  reverse: boolean,
  subdivisions = 24,
): TextPathPolyline {
  const steps = Number.isNaN(subdivisions)
    ? 24
    : Math.max(1, Math.min(MAX_TEXT_PATH_SUBDIVISIONS, Math.round(subdivisions)))
  const verts = vertexIndex(network)
  const walks = strokeWalks(network)
  const points: Point[] = []
  if (walks.length !== 1) return { points, distances: [], totalLength: 0, closed: false }
  const closed = walks[0].closed
  const chain = walks[0].edges
  // The kernel orients the stroke so the first authored edge runs forward.
  if (chain.find(step => step.edge === network.edges[0])?.reverse) {
    chain.reverse()
    for (const step of chain) step.reverse = !step.reverse
  }
  for (const { edge, reverse: reversed } of chain) {
    const start = verts.get(reversed ? edge.to : edge.from)
    const end = verts.get(reversed ? edge.from : edge.to)
    if (!isFinitePoint(start) || !isFinitePoint(end)) return { points: [], distances: [], totalLength: 0, closed: false }
    if (!points.length) points.push(start)
    if (!edge.c1 && !edge.c2) {
      if (start.x !== end.x || start.y !== end.y) points.push(end)
      continue
    }
    const c1 = (reversed ? edge.c2 : edge.c1) ?? start
    const c2 = (reversed ? edge.c1 : edge.c2) ?? end
    if (!isFinitePoint(c1) || !isFinitePoint(c2)) return { points: [], distances: [], totalLength: 0, closed: false }
    for (let i = 1; i <= steps; i++) points.push(cubicAt(start, c1, c2, end, i / steps))
  }
  if (reverse) points.reverse()
  const distances: number[] = points.length ? [0] : []
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
    if (!Number.isFinite(total)) return { points: [], distances: [], totalLength: 0, closed: false }
    distances.push(total)
  }
  return { points, distances, totalLength: total, closed }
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
  poly = buildTextPathPolyline(network, reverse),
): TextPathSample | null {
  if (
    poly.points.length < 2 ||
    poly.distances.length < poly.points.length ||
    !Number.isFinite(poly.totalLength) ||
    poly.totalLength <= 1e-6
  ) return null
  const rawOffset = Number.isFinite(offset) ? offset : 0
  const isClosed =
    poly.closed ??
    (poly.points.length >= 3 &&
      Math.hypot(
        poly.points[0].x - poly.points[poly.points.length - 1].x,
        poly.points[0].y - poly.points[poly.points.length - 1].y,
      ) <= 1e-6)
  const clamped = isClosed
    ? ((rawOffset % poly.totalLength) + poly.totalLength) % poly.totalLength
    : Math.max(0, Math.min(poly.totalLength, rawOffset))
  let idx = 0
  while (idx < poly.distances.length - 2 && poly.distances[idx + 1] < clamped) idx++
  const segLengthAt = (i: number) => {
    const a = poly.points[i]
    const b = poly.points[i + 1]
    if (!isFinitePoint(a) || !isFinitePoint(b)) return 0
    return Math.hypot(b.x - a.x, b.y - a.y)
  }
  let dirIdx = idx
  if (segLengthAt(dirIdx) <= 1e-9) {
    let found = -1
    for (let next = idx + 1; next < poly.points.length - 1; next++) {
      if (segLengthAt(next) > 1e-9) { found = next; break }
    }
    if (found === -1) {
      for (let prev = idx - 1; prev >= 0; prev--) {
        if (segLengthAt(prev) > 1e-9) { found = prev; break }
      }
    }
    if (found === -1) return null
    dirIdx = found
    if (Math.abs(poly.distances[dirIdx] - clamped) <= 1e-9) idx = dirIdx
  }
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
  const t0 = poly.points[dirIdx]
  const t1 = poly.points[dirIdx + 1]
  const dx = t1.x - t0.x
  const dy = t1.y - t0.y
  const len = Math.hypot(dx, dy)
  if (!Number.isFinite(len) || len <= 1e-9) return null
  const tangent: Point = { x: dx / len, y: dy / len }
  const normalVec: Point = { x: -tangent.y || 0, y: tangent.x || 0 }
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
  return projectPointOntoTextPathPolyline(buildTextPathPolyline(network, reverse), localPoint)
}

export function projectPointOntoTextPathPolyline(
  poly: TextPathPolyline,
  localPoint: Point,
): { offset: number; normal: number; distance: number } | null {
  if (
    poly.points.length < 2 ||
    poly.distances.length < poly.points.length ||
    !Number.isFinite(localPoint.x) ||
    !Number.isFinite(localPoint.y)
  ) {
    return null
  }
  let bestDist = Infinity
  let bestOffset = 0
  let bestNormal = 0
  for (let i = 0; i < poly.points.length - 1; i++) {
    const a = poly.points[i]
    const b = poly.points[i + 1]
    if (!isFinitePoint(a) || !isFinitePoint(b)) continue
    const abx = b.x - a.x
    const aby = b.y - a.y
    const segLenSq = abx * abx + aby * aby
    if (!Number.isFinite(segLenSq) || segLenSq <= 1e-10) continue
    const t = Math.max(0, Math.min(1, ((localPoint.x - a.x) * abx + (localPoint.y - a.y) * aby) / segLenSq))
    const px = a.x + abx * t
    const py = a.y + aby * t
    const dist = Math.hypot(localPoint.x - px, localPoint.y - py)
    if (Number.isFinite(dist) && dist < bestDist) {
      bestDist = dist
      const segLen = Math.sqrt(segLenSq)
      bestOffset = poly.distances[i] + segLen * t
      const tx = abx / segLen
      const ty = aby / segLen
      const nx = -ty
      const ny = tx
      bestNormal = (localPoint.x - px) * nx + (localPoint.y - py) * ny
    }
  }
  if (!Number.isFinite(bestDist)) return null
  return {
    offset: Math.round(bestOffset * 10) / 10,
    normal: Math.round(bestNormal * 10) / 10,
    distance: bestDist,
  }
}
