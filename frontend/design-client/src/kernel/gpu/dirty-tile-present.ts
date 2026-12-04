/** Incremental GPU present at ordinary zoom (50%–400%).
 *
 * A settled full redraw stays the source of truth. This planner only accepts a
 * reuse when the overlap is a pure integer-device-pixel translation of the
 * previous fragments, or when the same non-blended rectangles changed texture
 * and can be replaced in place. Anything else, including high zoom, returns
 * undefined and the presenter clears and redraws the whole viewport. */

export type PresentFragment = {
  /** Identity of the GPU texture, not a document or node id. */
  id: number
  blend: boolean
  constant: boolean
  x: number
  y: number
  width: number
  height: number
  uv: readonly [number, number, number, number]
}

export type DeviceRect = { x: number; y: number; w: number; h: number }

export type DirtyTilePresent = {
  dx: number
  dy: number
  sourceX: number
  sourceY: number
  destX: number
  destY: number
  overlapW: number
  overlapH: number
  /** Disjoint device rectangles that still have to be cleared and redrawn. */
  exposed: DeviceRect[]
}

const ORDINARY_MIN = 0.5
const ORDINARY_MAX = 4
/** Below this retained fraction a full clear is the smaller, simpler draw. */
const MIN_RETAINED = 0.25
const MAX_FRAGMENTS = 512
const MAX_EXPOSED = 64

export function ordinaryZoom(zoom: number) {
  return Number.isFinite(zoom) && zoom >= ORDINARY_MIN && zoom <= ORDINARY_MAX
}

/** Device-pixel camera delta. A real fractional pan stays on the full redraw.
 * Only float noise around an integer counts: the fragment proof still has to
 * match that integer translation. */
export function deviceShift(previous: number, next: number, dpr: number) {
  if (!Number.isFinite(previous) || !Number.isFinite(next) || !(dpr > 0) || !Number.isFinite(dpr)) return
  const delta = (next - previous) * dpr
  const nearest = Math.round(delta)
  if (!Number.isSafeInteger(nearest) || Math.abs(delta - nearest) > 1e-6) return
  return nearest
}

function area(rect: DeviceRect) {
  return rect.w * rect.h
}

function shiftOverlap(dx: number, dy: number, width: number, height: number): DirtyTilePresent | undefined {
  const overlapW = width - Math.abs(dx)
  const overlapH = height - Math.abs(dy)
  if (overlapW <= 0 || overlapH <= 0) return
  const destX = dx > 0 ? dx : 0
  const destY = dy > 0 ? dy : 0
  const sourceX = dx > 0 ? 0 : -dx
  const sourceY = dy > 0 ? 0 : -dy
  const exposed: DeviceRect[] = []
  if (dx > 0) exposed.push({ x: 0, y: 0, w: dx, h: height })
  else if (dx < 0) exposed.push({ x: width + dx, y: 0, w: -dx, h: height })
  const horizontalX = destX
  const horizontalW = overlapW
  if (dy > 0) exposed.push({ x: horizontalX, y: 0, w: horizontalW, h: dy })
  else if (dy < 0) exposed.push({ x: horizontalX, y: height + dy, w: horizontalW, h: -dy })
  const retained = overlapW * overlapH
  if (retained < width * height * MIN_RETAINED) return
  return { dx, dy, sourceX, sourceY, destX, destY, overlapW, overlapH, exposed }
}

function fragmentKey(fragment: PresentFragment, dx = 0, dy = 0) {
  return [fragment.id, Number(fragment.blend), Number(fragment.constant), fragment.x + dx, fragment.y + dy,
    fragment.width, fragment.height, ...fragment.uv.map(floatKey)].join('|')
}

/** Rectangles whose pixels are not an exact integer translation of one previous
 * fragment. Those pixels are cleared and shaded; the copied overlap is not. */
function unstableRects(previous: readonly PresentFragment[], current: readonly PresentFragment[], dx: number, dy: number, width: number, height: number) {
  const previousAtDest = new Set(previous.map(fragment => fragmentKey(fragment, dx, dy)))
  const currentKeys = new Set(current.map(fragment => fragmentKey(fragment)))
  const dirty: DeviceRect[] = []
  for (const fragment of current) {
    if (previousAtDest.has(fragmentKey(fragment))) continue
    dirty.push({ x: fragment.x, y: fragment.y, w: fragment.width, h: fragment.height })
  }
  for (const fragment of previous) {
    if (currentKeys.has(fragmentKey(fragment, dx, dy))) continue
    const moved = { x: fragment.x + dx, y: fragment.y + dy, w: fragment.width, h: fragment.height }
    const x = Math.max(0, moved.x)
    const y = Math.max(0, moved.y)
    const right = Math.min(width, moved.x + moved.w)
    const bottom = Math.min(height, moved.y + moved.h)
    if (right > x && bottom > y) dirty.push({ x, y, w: right - x, h: bottom - y })
  }
  return dirty
}

function floatKey(value: number) {
  return Object.is(value, -0) ? '-0' : String(value)
}

function geometryKey(fragment: PresentFragment) {
  return [fragment.x, fragment.y, fragment.width, fragment.height, Number(fragment.blend), Number(fragment.constant),
    ...fragment.uv.map(floatKey)].join(',')
}

function patchSameGeometry(previous: readonly PresentFragment[], current: readonly PresentFragment[], width: number, height: number): DirtyTilePresent | undefined {
  if (previous.length !== current.length) return
  const seen = new Map<string, PresentFragment>()
  for (const fragment of previous) {
    const key = geometryKey(fragment)
    if (seen.has(key)) return
    seen.set(key, fragment)
  }
  const dirty: DeviceRect[] = []
  for (const fragment of current) {
    const before = seen.get(geometryKey(fragment))
    if (!before) return
    seen.delete(geometryKey(fragment))
    if (before.id === fragment.id) continue
    // Blended samples depend on the destination underneath the rectangle.
    if (fragment.blend || before.blend) return
    dirty.push({ x: fragment.x, y: fragment.y, w: fragment.width, h: fragment.height })
  }
  if (seen.size) return
  if (!dirty.length) {
    return { dx: 0, dy: 0, sourceX: 0, sourceY: 0, destX: 0, destY: 0, overlapW: width, overlapH: height, exposed: [] }
  }
  const exposed = coalesce(dirty, width, height)
  if (!exposed) return
  return { dx: 0, dy: 0, sourceX: 0, sourceY: 0, destX: 0, destY: 0, overlapW: width, overlapH: height, exposed }
}

function overlaps(a: DeviceRect, b: DeviceRect) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

function coalesce(rects: DeviceRect[], width: number, height: number): DeviceRect[] | undefined {
  const frame = width * height
  let list = rects.filter(rect => rect.w > 0 && rect.h > 0 && rect.x >= 0 && rect.y >= 0 &&
    rect.x + rect.w <= width && rect.y + rect.h <= height)
  if (!list.length) return
  if (list.length > MAX_EXPOSED) {
    const box = bounds(list)
    if (!box || area(box) >= frame || area(box) > frame * (1 - MIN_RETAINED)) return
    return [box]
  }
  let merged = true
  while (merged) {
    merged = false
    for (let i = 0; i < list.length && !merged; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (!overlaps(list[i], list[j])) continue
        const box = bounds([list[i], list[j]])!
        list = [...list.slice(0, i), ...list.slice(i + 1, j), ...list.slice(j + 1), box]
        merged = true
        break
      }
    }
  }
  const covered = list.reduce((sum, rect) => sum + area(rect), 0)
  if (covered <= 0 || covered >= frame || covered > frame * (1 - MIN_RETAINED)) return
  return list
}

function bounds(rects: DeviceRect[]): DeviceRect | undefined {
  if (!rects.length) return
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const rect of rects) {
    x0 = Math.min(x0, rect.x)
    y0 = Math.min(y0, rect.y)
    x1 = Math.max(x1, rect.x + rect.w)
    y1 = Math.max(y1, rect.y + rect.h)
  }
  if (!(x1 > x0) || !(y1 > y0)) return
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export function scissorIntersection(
  raster: { x: number; y: number; width: number; height: number },
  rect: DeviceRect,
) {
  const x = Math.max(raster.x, rect.x)
  const y = Math.max(raster.y, rect.y)
  const right = Math.min(raster.x + raster.width, rect.x + rect.w)
  const bottom = Math.min(raster.y + raster.height, rect.y + rect.h)
  if (right <= x || bottom <= y) return
  return { x, y, width: right - x, height: bottom - y }
}

/** CSS quad that covers exactly these device pixels under the presenter's viewport scale. */
export function deviceClearBox(rect: DeviceRect, width: number, height: number, w: number, h: number) {
  const sx = w / width
  const sy = h / height
  return [rect.x / sx, rect.y / sy, rect.w / sx, rect.h / sy] as const
}

export function planDirtyTilePresent(
  previous: readonly PresentFragment[],
  current: readonly PresentFragment[],
  dx: number,
  dy: number,
  width: number,
  height: number,
): DirtyTilePresent | undefined {
  if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy) ||
    !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
    width < 1 || height < 1 || previous.length > MAX_FRAGMENTS || current.length > MAX_FRAGMENTS)
    return
  if (dx === 0 && dy === 0) return patchSameGeometry(previous, current, width, height)
  const plan = shiftOverlap(dx, dy, width, height)
  if (!plan) return
  const exposed = coalesce(
    [...plan.exposed, ...unstableRects(previous, current, dx, dy, width, height)],
    width, height,
  )
  if (!exposed) return
  return { ...plan, exposed }
}
