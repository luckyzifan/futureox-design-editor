import type { Driver, GpuScene, PathMesh, Rect, Texture } from './types'
import { parameters } from './types'
import { integerRectangle } from './windows-glsl'
import { WINDOWS_SOLID } from './windows-paint'

// The raster program encodes a binary64 remainder as four little-endian
// limbs relative to the nearest integer. Accept only exact multiples of
// 2^-12: each clipped axis is then an integer / 4096 and the product fits
// in binary32 (at most 24 fractional bits). Never round a coordinate to fit.
const exactGrid = 4096
function endpoint(words: Float32Array, base: number, k: number, bits: DataView) {
  const p = base + 4 + 4 * (k >> 1) + (k & 1)
  const cell = words[p], up = words[p + 2]
  if (!Number.isInteger(cell) || cell < 0 || cell > 1048576 || (up !== 0 && up !== 1)) return NaN
  for (let i = 0; i < 4; i++) {
    const limb = words[base + 12 + k * 4 + i]
    if (!Number.isInteger(limb) || limb < 0 || limb > 65535) return NaN
    bits.setUint16(i * 2, limb, true)
  }
  const delta = bits.getFloat64(0, true)
  if (delta < -0.5 || delta >= 0.5 || (delta < 0) !== (up === 1) ||
      !Number.isInteger(delta * exactGrid)) return NaN
  return cell + up + delta
}

function rectangle(words: Float32Array, i: number): Rect | undefined {
  if (integerRectangle(words, i)) {
    const x = words[i + 4], y = words[i + 8]
    return { x, y, w: words[i + 5] - x, h: words[i + 9] - y }
  }
  if (i < 0 || i + 28 > words.length || words[i] !== 1 || words[i + 1] !== 0) return
  const bits = new DataView(new ArrayBuffer(8))
  const x = endpoint(words, i, 0, bits), right = endpoint(words, i, 1, bits)
  const y = endpoint(words, i, 2, bits), bottom = endpoint(words, i, 3, bits)
  if (right > x && bottom > y && right <= words[i + 2] && bottom <= words[i + 3])
    return { x, y, w: right - x, h: bottom - y }
}

// Keep only the coordinates. Bound the extra scissor work for edge strips:
// at most 16 fractional masks, each adding up to eight draws.
export function windowsRectangleMasks(scene: GpuScene, paths: readonly PathMesh[]) {
  const words = scene.curves
  if (!(words instanceof Float32Array) || !paths.length || paths.length > 4096 ||
      scene.densePaint || scene.shadowSpreadPaths || scene.zoomFocusNode) return
  const masks = new Map<number, Rect>()
  let fractional = 0
  for (const path of paths) {
    if (!path.area || path.area.count !== 7 || !Number.isSafeInteger(path.area.first) ||
        path.analytic || path.sampleCount || !path.count) return
    const base = path.area.first * 4
    const r = rectangle(words, base)
    if (!r || words[base + 2] !== path.rect.w || words[base + 3] !== path.rect.h ||
        !Number.isSafeInteger(path.rect.w) || !Number.isSafeInteger(path.rect.h)) return
    if (![r.x, r.y, r.w, r.h].every(Number.isInteger) && ++fractional > 16) return
    masks.set(path.area.first, r)
  }
  return masks
}

/** Pipeline creation can yield. Revalidate the words being uploaded before
 * encoding anything, just as for other prepared geometry. */
export function checkRectangleMasks(masks: ReadonlyMap<number, Rect>, curves: Float32Array) {
  for (const [first, r] of masks) {
    const now = rectangle(curves, first * 4)
    if (!now || now.x !== r.x || now.y !== r.y || now.w !== r.w || now.h !== r.h)
      throw Error('Rectangle coverage inputs changed')
  }
}

// Don't mutate an immutable scene's cached demand. A subsequent image or
// gradient frame must still request the regular pair on the very same device.
export function windowsRectangleModes(scene: GpuScene, modes: Set<number>) {
  if (!modes.has(2) || !Object.values(scene.nodes).every(n => !n.shaderEffects?.length &&
    !n.textureReplay && !n.tint && !n.tints?.length && !n.sourceFilterField && !n.clip &&
    !n.children.length && !n.strokes.length && n.fills.length && n.fills.every(p => p.kind === 'solid'))) return modes
  const result = new Set(modes)
  result.delete(2)
  return result.add(WINDOWS_SOLID)
}

// At most two partial pixels and one run of full pixels per axis.
function spans(lo: number, hi: number) {
  const first = Math.floor(lo), end = Math.ceil(hi)
  if (end === first + 1) return [[first, 1, hi - lo]]
  const result: number[][] = []
  if (lo > first) result.push([first, 1, first + 1 - lo])
  if (Math.floor(hi) > Math.ceil(lo)) result.push([Math.ceil(lo), Math.floor(hi) - Math.ceil(lo), 1])
  if (hi < end) result.push([end - 1, 1, hi - (end - 1)])
  return result
}

export function drawWindowsRectangleMask(driver: Pick<Driver, 'pass' | 'clear'>, mask: Rect | undefined,
  path: PathMesh, target: Texture, region: Rect) {
  const dx = path.rect.x - region.x, dy = path.rect.y - region.y
  if (!mask || !Number.isSafeInteger(dx) || !Number.isSafeInteger(dy) ||
      target.width !== region.w || target.height !== region.h) throw Error('Rectangle coverage plan mismatch')
  const x = Math.max(0, mask.x + dx), y = Math.max(0, mask.y + dy)
  const w = Math.min(target.width, mask.x + dx + mask.w) - x
  const h = Math.min(target.height, mask.y + dy + mask.h) - y
  if (w <= 0 || h <= 0) { driver.clear(target); return 0 }
  const xs = spans(x, x + w), ys = spans(y, y + h)
  let draws = 0
  for (const [left, width, a] of xs) for (const [top, height, b] of ys) {
    const u = parameters(region)
    u[16] = 12
    u.set([1, 1, 1, a * b], 48)
    // White premultiplies to the same coverage in every channel. Clear
    // pooled margins on the first draw, retaining earlier strips thereafter.
    driver.pass(target, u, [], { x: left, y: top, w: width, h: height }, 15, undefined, draws === 0)
    draws++
  }
  return draws
}
