/**
 * Deterministic local bitmap tracing for the image assistant.
 *
 * This is intentionally small and bounded: it quantizes the visible pixels to
 * a few solid colors, follows the pixel-region boundary, and returns editable
 * contours. It never calls a model, never mutates the document, and never
 * substitutes a screenshot for vector geometry.
 */
export type VectorizeMode = 'color' | 'grayscale' | 'mono'

export type VectorizeImage = { width: number; height: number; data: ArrayLike<number> }

export type VectorizeGroup = {
  color: string
  /** Direct pixel area, used only for ordering and preview labels. */
  count: number
  contours: Array<Array<{ x: number; y: number }>>
}

export type VectorizeResult = {
  width: number
  height: number
  mode: VectorizeMode
  palette: Array<{ color: string; count: number; pathCount: number }>
  groups: VectorizeGroup[]
  pathCount: number
  svg: string
  /** True when a photographic/gradient source was reduced to solid contours. */
  approximation?: boolean
}

export type VectorizeOptions = { mode?: VectorizeMode; maxColors?: number; tolerance?: number }

type Bucket = { r: number; g: number; b: number; count: number }

const MAX_COLORS = 8
const MIN_CONTOUR_AREA = 1.5

const hex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map(value => (Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(value))) : 0).toString(16).padStart(2, '0')).join('')}`

function readVisiblePixel(data: ArrayLike<number>, offset: number): { r: number; g: number; b: number; weight: number } | null {
  const r = data[offset]
  const g = data[offset + 1]
  const b = data[offset + 2]
  const a = data[offset + 3]
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a) || a <= 0) {
    return null
  }
  const clamp = (value: number) => Math.max(0, Math.min(255, value))
  return {
    r: clamp(r),
    g: clamp(g),
    b: clamp(b),
    weight: clamp(a) / 255,
  }
}

function quantizedBuckets(image: VectorizeImage, mode: VectorizeMode) {
  const buckets = new Map<string, Bucket>()
  const { data } = image
  const limit = Math.min(data.length, image.width * image.height * 4)
  for (let i = 0; i + 3 < limit; i += 4) {
    // Anti-aliased and semi-transparent pixels weight their colour instead of
    // contributing a full sample; fully transparent or non-finite pixels carry
    // no visible material.
    const sample = readVisiblePixel(data, i)
    if (!sample) continue
    const { r, g, b, weight } = sample
    let key: string
    let bucket: Bucket
    let addR = r, addG = g, addB = b
    if (mode === 'mono') {
      const value = 0.2126 * r + 0.7152 * g + 0.0722 * b >= 128 ? 255 : 0
      key = `${value}`
      bucket = { r: value, g: value, b: value, count: 0 }
      addR = addG = addB = value
    } else if (mode === 'grayscale') {
      const l = Math.min(255, Math.round((0.2126 * r + 0.7152 * g + 0.0722 * b) / 32) * 32)
      key = `${l}`
      bucket = { r: l, g: l, b: l, count: 0 }
      addR = addG = addB = l
    } else {
      key = `${r >> 4},${g >> 4},${b >> 4}`
      bucket = { r: 0, g: 0, b: 0, count: 0 }
    }
    const existing = buckets.get(key)
    if (existing) {
      existing.r += addR * weight
      existing.g += addG * weight
      existing.b += addB * weight
      existing.count += weight
    } else buckets.set(key, { r: addR * weight, g: addG * weight, b: addB * weight, count: weight })
  }
  return [...buckets.values()]
    .map(bucket => ({ r: bucket.r / bucket.count, g: bucket.g / bucket.count, b: bucket.b / bucket.count, count: bucket.count }))
    .sort((a, b) => b.count - a.count)
}

function nearest(palette: Bucket[], r: number, g: number, b: number, mode: VectorizeMode) {
  let best = 0
  let distance = Number.POSITIVE_INFINITY
  for (let index = 0; index < palette.length; index += 1) {
    const item = palette[index]
    const next = mode === 'color'
      ? (item.r - r) ** 2 + (item.g - g) ** 2 + (item.b - b) ** 2
      : (0.2126 * (item.r - r) + 0.7152 * (item.g - g) + 0.0722 * (item.b - b)) ** 2
    if (next < distance) { distance = next; best = index }
  }
  return best
}

/** Deterministic two-pass palette refinement. Solid artwork is unchanged (the
 * buckets already equal their colours); photographs and gradients gain a few
 * usable bands instead of one arbitrary bucket average. */
function refinePalette(image: VectorizeImage, palette: Bucket[], mode: VectorizeMode) {
  if (mode !== 'color' || palette.length < 2) return palette
  const { data } = image
  const limit = Math.min(data.length, image.width * image.height * 4)
  let current = palette
  for (let pass = 0; pass < 2; pass += 1) {
    const sums = current.map(() => ({ r: 0, g: 0, b: 0, count: 0 }))
    for (let i = 0; i + 3 < limit; i += 4) {
      const sample = readVisiblePixel(data, i)
      if (!sample) continue
      const { r, g, b, weight } = sample
      const index = nearest(current, r, g, b, mode)
      const slot = sums[index]
      slot.r += r * weight
      slot.g += g * weight
      slot.b += b * weight
      slot.count += weight
    }
    const next = current.map((bucket, index) => sums[index].count > 0
      ? { r: sums[index].r / sums[index].count, g: sums[index].g / sums[index].count, b: sums[index].b / sums[index].count, count: bucket.count }
      : bucket)
    current = next
  }
  return current
}

function stripClosingDuplicate(points: Array<{ x: number; y: number }>) {
  if (points.length > 1) {
    const first = points[0]
    const last = points[points.length - 1]
    if (first.x === last.x && first.y === last.y) {
      return points.slice(0, -1)
    }
  }
  return points
}

function chaikin(points: Array<{ x: number; y: number }>, iterations: number) {
  let current = stripClosingDuplicate(points)
  if (current.length < 3) return current
  for (let pass = 0; pass < iterations; pass += 1) {
    const next: Array<{ x: number; y: number }> = []
    for (let i = 0; i < current.length; i += 1) {
      const a = current[i], b = current[(i + 1) % current.length]
      next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 })
      next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 })
    }
    current = next
  }
  return current
}

type Edge = { x1: number; y1: number; x2: number; y2: number }

function traceMask(mask: Uint8Array, width: number, height: number, tolerance: number) {
  const byStart = new Map<string, Edge[]>()
  const add = (edge: Edge) => {
    const key = `${edge.x1},${edge.y1}`
    const list = byStart.get(key)
    if (list) list.push(edge)
    else byStart.set(key, [edge])
  }
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!inside(x, y)) continue
      if (!inside(x, y - 1)) add({ x1: x, y1: y, x2: x + 1, y2: y })
      if (!inside(x + 1, y)) add({ x1: x + 1, y1: y, x2: x + 1, y2: y + 1 })
      if (!inside(x, y + 1)) add({ x1: x + 1, y1: y + 1, x2: x, y2: y + 1 })
      if (!inside(x - 1, y)) add({ x1: x, y1: y + 1, x2: x, y2: y })
    }
  }
  const loops: Array<Array<{ x: number; y: number }>> = []
  const used = new Set<Edge>()
  for (const list of byStart.values()) {
    for (const first of list) {
      if (used.has(first)) continue
      const points: Array<{ x: number; y: number }> = [{ x: first.x1, y: first.y1 }]
      let edge: Edge | undefined = first
      for (let guard = 0; edge && guard < width * height * 8; guard += 1) {
        used.add(edge)
        points.push({ x: edge.x2, y: edge.y2 })
        const nextList = byStart.get(`${edge.x2},${edge.y2}`)
        const next = nextList?.find(item => !used.has(item))
        if (!next) break
        edge = next
      }
      if (points.length > 1) {
        const firstPoint = points[0]
        const lastPoint = points[points.length - 1]
        if (firstPoint.x === lastPoint.x && firstPoint.y === lastPoint.y) {
          points.pop()
        }
      }
      // Dense pixel staircases (circles, photos, anti-aliased diagonals) get one
      // Chaikin pass before RDP. Rectangles/triangles stay sharp.
      const smoothed = points.length > 12 && tolerance > 0 ? chaikin(points, 1) : points
      const cleaned = simplifyClosed(smoothed, tolerance)
      if (cleaned.length >= 3 && Math.abs(polygonArea(cleaned)) >= MIN_CONTOUR_AREA) loops.push(cleaned)
    }
  }
  return loops
}

function polygonArea(points: Array<{ x: number; y: number }>) {
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index], b = points[(index + 1) % points.length]
    area += a.x * b.y - b.x * a.y
  }
  return area / 2
}

function farthestVertexIndex(points: readonly { x: number; y: number }[], fromIndex: number): number {
  const origin = points[fromIndex]
  let bestIndex = fromIndex
  let bestDistSq = -1
  for (let i = 0; i < points.length; i += 1) {
    const dx = points[i].x - origin.x
    const dy = points[i].y - origin.y
    const distSq = dx * dx + dy * dy
    if (distSq > bestDistSq) {
      bestDistSq = distSq
      bestIndex = i
    }
  }
  return bestIndex
}

function farthestFromSegment(
  chain: readonly { x: number; y: number }[],
): { point: { x: number; y: number }; distance: number } | null {
  if (chain.length <= 2) return null
  const first = chain[0]
  const last = chain[chain.length - 1]
  let bestPoint: { x: number; y: number } | null = null
  let bestDist = -1
  for (let i = 1; i < chain.length - 1; i += 1) {
    const dist = pointSegmentDistance(chain[i], first, last)
    if (dist > bestDist) {
      bestDist = dist
      bestPoint = chain[i]
    }
  }
  return bestPoint ? { point: bestPoint, distance: bestDist } : null
}

function simplifyClosed(points: Array<{ x: number; y: number }>, tolerance: number): Array<{ x: number; y: number }> {
  const unique: Array<{ x: number; y: number }> = []
  for (const point of points) {
    const last = unique.at(-1)
    if (!last || last.x !== point.x || last.y !== point.y) unique.push(point)
  }
  if (unique.length > 1 && unique[0].x === unique.at(-1)!.x && unique[0].y === unique.at(-1)!.y) unique.pop()
  const collapsed: Array<{ x: number; y: number }> = []
  for (let index = 0; index < unique.length; index += 1) {
    const previous = collapsed.at(-1)
    const next = unique[(index + 1) % unique.length]
    const current = unique[index]
    if (previous && next && (previous.x === current.x && current.x === next.x || previous.y === current.y && current.y === next.y)) continue
    collapsed.push(current)
  }
  if (collapsed.length <= 4 || tolerance <= 0) return collapsed

  // Split closed ring at an antipodal vertex pair so RDP never collapses the
  // entire closed shape against a single adjacent edge segment.
  const idxA = farthestVertexIndex(collapsed, 0)
  const idxB = farthestVertexIndex(collapsed, idxA)
  if (idxA === idxB) return collapsed
  const ring = [...collapsed.slice(idxA), ...collapsed.slice(0, idxA)]
  const split = (idxB - idxA + collapsed.length) % collapsed.length
  const chain1 = ring.slice(0, split + 1)
  const chain2 = [...ring.slice(split), ring[0]]
  const s1 = simplifyOpen(chain1, tolerance)
  const s2 = simplifyOpen(chain2, tolerance)
  const simplified = [...s1.slice(0, -1), ...s2.slice(0, -1)]
  if (simplified.length >= 3 && Math.abs(polygonArea(simplified)) >= MIN_CONTOUR_AREA) {
    return simplified
  }
  // Large tolerances must never drop a valid closed polygon below 3 vertices:
  // retain the antipodal anchors plus the farthest off-chord vertex on each side.
  const c1 = farthestFromSegment(chain1)
  const c2 = farthestFromSegment(chain2)
  const preserved: Array<{ x: number; y: number }> = [ring[0]]
  if (c1 && c1.distance > 0) preserved.push(c1.point)
  preserved.push(ring[split])
  if (c2 && c2.distance > 0) preserved.push(c2.point)
  if (preserved.length >= 3 && Math.abs(polygonArea(preserved)) >= MIN_CONTOUR_AREA) {
    return preserved
  }
  return collapsed
}

function simplifyOpen(points: Array<{ x: number; y: number }>, tolerance: number): Array<{ x: number; y: number }> {
  if (points.length <= 2) return points
  const first = points[0], last = points.at(-1)!
  let maxDistance = 0
  let split = 0
  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = pointSegmentDistance(points[index], first, last)
    if (distance > maxDistance) { maxDistance = distance; split = index }
  }
  if (maxDistance <= tolerance) return [first, last]
  const left = simplifyOpen(points.slice(0, split + 1), tolerance)
  const right = simplifyOpen(points.slice(split), tolerance)
  return [...left.slice(0, -1), ...right]
}

function pointSegmentDistance(point: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y
  if (dx === 0 && dy === 0) return Math.hypot(point.x - a.x, point.y - a.y)
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
}

export function vectorizeBitmap(image: VectorizeImage, options: VectorizeOptions = {}): VectorizeResult {
  if (
    !image ||
    typeof image.width !== 'number' ||
    typeof image.height !== 'number' ||
    !Number.isSafeInteger(image.width) ||
    !Number.isSafeInteger(image.height) ||
    image.width < 1 ||
    image.height < 1 ||
    !image.data ||
    typeof image.data.length !== 'number' ||
    image.data.length < image.width * image.height * 4
  ) {
    throw new Error('位图数据不完整，无法矢量化。')
  }
  const mode = options.mode ?? 'color'
  if (mode !== 'color' && mode !== 'grayscale' && mode !== 'mono') {
    throw new RangeError('不支持的矢量化模式。')
  }
  const rawTolerance = options.tolerance ?? 0.75
  const tolerance = Number.isFinite(rawTolerance) ? Math.max(0, Math.min(8, rawTolerance)) : 0.75
  const width = image.width
  const height = image.height
  const allBuckets = quantizedBuckets(image, mode)
  // Photos keep more bands (up to the renderer's 8-colour budget); flat art
  // keeps the historical 3-colour result instead of shredding into noise.
  const defaultColors = mode === 'mono' ? 2 : mode === 'color'
    ? (allBuckets.length > 16 ? 6 : allBuckets.length > 6 ? 4 : 3)
    : 3
  const rawMaxColors = options.maxColors ?? defaultColors
  const maxColors = Number.isFinite(rawMaxColors)
    ? Math.max(2, Math.min(MAX_COLORS, Math.floor(rawMaxColors)))
    : defaultColors
  const palette = refinePalette(image, allBuckets.slice(0, maxColors), mode)
  if (!palette.length) return { width, height, mode, palette: [], groups: [], pathCount: 0, svg: '' }

  const masks = palette.map(() => new Uint8Array(width * height))
  for (let pixel = 0, offset = 0; pixel < width * height; pixel += 1, offset += 4) {
    const sample = readVisiblePixel(image.data, offset)
    if (!sample) continue
    const index = nearest(palette, sample.r, sample.g, sample.b, mode)
    masks[index][pixel] = 1
  }
  const rawGroups: VectorizeGroup[] = palette.map((bucket, index) => ({
    color: hex(bucket.r, bucket.g, bucket.b),
    count: bucket.count,
    contours: traceMask(masks[index], width, height, tolerance),
  }))
  const groups: VectorizeGroup[] = rawGroups
    .filter(group => group.contours.length > 0)
    .sort((a, b) => b.count - a.count)
  const paletteOut = rawGroups.map(group => ({
    color: group.color,
    count: group.count,
    pathCount: group.contours.length,
  }))
  const pathCount = groups.reduce((sum, group) => sum + group.contours.length, 0)
  // All loops of one color must share a compound path: even-odd fill
  // cancels interior holes within that path, not across separate elements.
  const svg = groups.map(group => {
    const d = group.contours.map(points => `M${points.map(point => `${round(point.x)},${round(point.y)}`).join('L')}Z`).join(' ')
    return `<path fill="${group.color}" fill-rule="evenodd" d="${d}"/>`
  }).join('')
  return {
    width,
    height,
    mode,
    palette: paletteOut,
    groups,
    pathCount,
    svg: svg ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${svg}</svg>` : '',
    ...(mode === 'color' && allBuckets.length > 16 ? { approximation: true } : {}),
  }
}

const round = (value: number) => Math.round(value * 100) / 100
