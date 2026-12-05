/** Partial repaint of settled device fragments at ordinary zoom. */
export type PresentFragment = {
  /** Identity of the GPU texture, independent of the document. */
  id: number
  blend: boolean
  constant: boolean
  x: number
  y: number
  width: number
  height: number
  box: readonly [number, number, number, number]
  uv: readonly [number, number, number, number]
}

export type DeviceRect = { x: number; y: number; w: number; h: number }

const MIN_RETAINED = 0.25
const MAX_FRAGMENTS = 512
const MAX_EXPOSED = 64

export function ordinaryZoom(zoom: number) {
  return Number.isFinite(zoom) && zoom >= 0.5 && zoom <= 4
}

function overlaps(a: DeviceRect, b: DeviceRect) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

function include(a: DeviceRect, b: DeviceRect): DeviceRect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x, y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  }
}

/** Return disjoint regions to clear and replay in paint order. A changed
 * camera, viewport or clear value needs a fresh frame at the caller. */
export function dirtyPresentRegions(
  previous: readonly PresentFragment[],
  current: readonly PresentFragment[],
  width: number,
  height: number,
): DeviceRect[] | undefined {
  if (previous.length !== current.length || current.length > MAX_FRAGMENTS) return
  const regions: DeviceRect[] = []
  for (let i = 0; i < current.length; i++) {
    const before = previous[i]
    const after = current[i]
    if (before.x !== after.x || before.y !== after.y ||
      before.width !== after.width || before.height !== after.height ||
      before.blend !== after.blend || before.constant !== after.constant ||
      !before.box.every((value, index) => Object.is(value, after.box[index])) ||
      !before.uv.every((value, index) => Object.is(value, after.uv[index]))) return
    if (before.id === after.id) continue
    const { x, y, width: w, height: h } = after
    if (after.blend || ![x, y, w, h].every(Number.isSafeInteger) ||
      x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) return
    let region = { x, y, w, h }
    for (let j = 0; j < regions.length;) {
      if (!overlaps(region, regions[j])) { j++; continue }
      region = include(region, regions[j])
      regions.splice(j, 1)
      j = 0
    }
    if (regions.length >= MAX_EXPOSED) return
    regions.push(region)
  }
  const pixels = regions.reduce((sum, rect) => sum + rect.w * rect.h, 0)
  if (pixels > width * height * (1 - MIN_RETAINED)) return
  return regions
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
