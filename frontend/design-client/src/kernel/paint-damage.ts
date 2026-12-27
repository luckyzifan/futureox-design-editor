export type PaintRect = [number, number, number, number]
export type PaintDamage = {
  full: boolean; translationOnly?: boolean; bounds?: PaintRect; rects?: PaintRect[]; reason?: string
  nativeDisplay?: { x: number; y: number; zoom: number; rects: PaintRect[]; poseSplit?: number }
}
export type AnalyticBackdropRead = { bounds: PaintRect; reach: number }
export type NativeDisplayProof = {
  direct: PaintRect[]
  reads: AnalyticBackdropRead[]
  repairBlockers?: PaintRect[]
  strokeParts?: PaintRect[][]
}

/** Propagate the native leaf's two footprints through stationary Gaussian
 * readers in painter order. The shareable world certificate remains intact.
 * Eight device texels cover box-radius rounding and adjacent sample reads. */
export function analyticDisplayDamage(direct: PaintRect[], reads: AnalyticBackdropRead[],
  view: { x: number; y: number; zoom: number }): PaintDamage['nativeDisplay'] {
  if (direct.length !== 2 || direct.some(r => !finitePaintRect(r)) || reads.length > 12 ||
      ![view.x, view.y, view.zoom].every(Number.isFinite) || view.zoom < .5 || view.zoom > 64) return
  const rects = [...direct]
  for (const { bounds: b, reach } of reads) {
    if (!finitePaintRect(b) || !Number.isFinite(reach) || reach < 0 || reach > 128) return
    const support = reach + 8 / view.zoom
    const before = rects.length
    for (let i = 0; i < before; i++) {
      const [x, y, w, h] = rects[i]
      const px = Math.max(x - support, b[0]), py = Math.max(y - support, b[1])
      const right = Math.min(x + w + support, b[0] + b[2])
      const bottom = Math.min(y + h + support, b[1] + b[3])
      if (right <= px || bottom <= py) continue
      if (rects.length >= 64) return
      rects.push([px, py, right - px, bottom - py])
    }
  }
  return { ...view, rects }
}

function finitePaintRect(r: PaintRect) {
  return Array.isArray(r) && r.length === 4 && r.every(v => Number.isFinite(v) && Math.abs(v) <= 1_000_000) &&
    r[2] >= 0 && r[3] >= 0
}

/** A native local raster can borrow the stationary old pixels when the
 * edited ink cannot change or overlap any sampled/filtered paint output. */
export function disjointNativeRepair(damage: PaintDamage['nativeDisplay'], blockers: PaintRect[] | undefined) {
  if (!damage || damage.rects.length !== 2 || !Array.isArray(blockers) || blockers.length > 128 ||
      blockers.some(rect => !finitePaintRect(rect))) return false
  const guard = 4 / damage.zoom
  const stationary: PaintDamage = { full: false, rects: blockers }
  return damage.rects.every(([x, y, w, h]) =>
    !paintDamageIntersects(stationary, [x - guard, y - guard, w + guard * 2, h + guard * 2]))
}

type NativeDamage = NonNullable<PaintDamage['nativeDisplay']>

/** Only refine a pair already proven disjoint from optical readers. Keep
 * the full pair if either expanded outline is missing or out of bounds. */
export function strokeDisplayDamage(damage: NativeDamage, parts: PaintRect[][] | undefined): NativeDamage {
  if (damage.rects.length !== 2 || damage.zoom < 32 || damage.zoom > 64 ||
      !Array.isArray(parts) || parts.length !== 2) return damage
  for (const i of [0, 1]) {
    const [x, y, w, h] = damage.rects[i], pose = parts[i]
    if (!Array.isArray(pose) || !pose.length || pose.length > 16) return damage
    for (const rect of pose) {
      if (!finitePaintRect(rect)) return damage
      const [a, b, width, height] = rect
      if (width <= 0 || height <= 0 || a < x || b < y || a + width > x + w || b + height > y + h) return damage
    }
  }
  return { ...damage, rects: [...parts[0], ...parts[1]], poseSplit: parts[0].length }
}

/** The exact copy and compile contracts accept at most two regions. Form
 * one union per pose from only the polygons touching this tile, including
 * the neighbours used by viewportDamage. Never bridge two separate poses. */
export function tileRepairRects(damage: NativeDamage, camera: { x:number; y:number; zoom:number },
  width: number, height: number): PaintRect[] {
  const split = damage.poseSplit
  if (split === undefined) return damage.rects
  const result: PaintRect[] = []
  for (const [start, end] of [[0, split], [split, damage.rects.length]]) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (let i = start; i < end; i++) {
      const [x, y, w, h] = damage.rects[i]
      if ((x + w) * camera.zoom + camera.x < -2 || (y + h) * camera.zoom + camera.y < -2 ||
          x * camera.zoom + camera.x > width + 2 || y * camera.zoom + camera.y > height + 2) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + w)
      bottom = Math.max(bottom, y + h)
    }
    if (right > left && bottom > top) result.push([left, top, right - left, bottom - top])
  }
  return result
}

/** Project the same certified repair for inline delivery, queued preparation
 * and consumption. A large or empty intersection needs the ordinary tile. */
export function tileRepairWindow(damage: NativeDamage, camera: { x:number; y:number; zoom:number },
  width: number, height: number) {
  const rects = tileRepairRects(damage, camera, width, height)
  const region = viewportDamage({ full: false, rects }, camera, width, height)
  if (!region) return
  const parts = rects.flatMap(rect => {
    const part = viewportDamage({ full: false, rects: [rect] }, camera, width, height)
    return part ? [part] : []
  })
  return parts.length ? { region, parts } : undefined
}

/** Rectangles are the kernel's conservative paint certificate. The legacy
 * union remains a fallback for older kernels, never a replacement for gaps. */
export function paintDamageRects(damage: PaintDamage): PaintRect[] {
  return damage.rects ?? (damage.bounds ? [damage.bounds] : [])
}
export function paintDamageIntersects(damage: PaintDamage, bounds: PaintRect): boolean {
  return damage.full || paintDamageRects(damage).some(r =>
    bounds[0] <= r[0]+r[2] && bounds[0]+bounds[2] >= r[0] &&
    bounds[1] <= r[1]+r[3] && bounds[1]+bounds[3] >= r[1])
}

/** Physical demand for an ordinary, same-camera SDR presentation. Round both
 * edges out and include the neighbours used by integer-centre sampling. */
export function viewportDamage(damage: PaintDamage, view: { x:number; y:number; zoom:number }, width:number, height:number, rectangleLimit = 32) {
  if (damage.full || !(view.zoom > 0) || ![view.x, view.y, view.zoom].every(Number.isFinite) ||
      ![width, height].every(n => Number.isSafeInteger(n) && n > 0) || width * height > 16_777_216) return
  const rects = paintDamageRects(damage)
  if (!rects.length || rects.length > rectangleLimit) return
  let left = width, top = height, right = 0, bottom = 0
  for (const [x,y,w,h] of rects) {
    if (![x,y,w,h].every(Number.isFinite) || w < 0 || h < 0) return
    // Intersect each certified footprint separately, *after* expanding
    // sampling support. An entirely offscreen old pose must not bridge two
    // visible islands into an unnecessarily full viewport repair.
    const l = Math.max(0, Math.floor(x * view.zoom + view.x) - 2)
    const t = Math.max(0, Math.floor(y * view.zoom + view.y) - 2)
    const r = Math.min(width, Math.ceil((x+w) * view.zoom + view.x) + 2)
    const b = Math.min(height, Math.ceil((y+h) * view.zoom + view.y) + 2)
    if (l >= r || t >= b) continue
    left = Math.min(left, l)
    top = Math.min(top, t)
    right = Math.max(right, r)
    bottom = Math.max(bottom, b)
  }
  const w = right - left, h = bottom - top
  if (w <= 0 || h <= 0 || w*h > width*height*.75) return
  return { x:left, y:top, w, h }
}
