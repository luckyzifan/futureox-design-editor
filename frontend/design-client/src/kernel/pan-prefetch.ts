import type { CanvasCamera } from '../canvas-camera'
import { TILE_SIDE, type RasterTile } from './tile-cache'

export type PanMomentum = Readonly<{
  vx: number
  vy: number
  lookaheadScale: number
}>

/** Deterministic EMA pan-velocity predictor (Coze FlowGram / Miro style
 * momentum lookahead). Tracks smoothed screen-space displacement across
 * constant-zoom pan frames, flushes stale momentum immediately on axis
 * reversal or zoom change, and stays strictly bounded by the caller's tile
 * and byte budgets. Never mutates or predicts display poses. */
export class PanVelocityPredictor {
  private previous: CanvasCamera | undefined
  private vx = 0
  private vy = 0
  private streak = 0

  reset() {
    this.previous = undefined
    this.vx = 0
    this.vy = 0
    this.streak = 0
  }

  sample(view: CanvasCamera): PanMomentum | undefined {
    const prev = this.previous
    this.previous = { x: view.x, y: view.y, zoom: view.zoom }
    if (!prev || prev.zoom !== view.zoom) {
      this.vx = 0
      this.vy = 0
      this.streak = 0
      return undefined
    }
    const dx = view.x - prev.x
    const dy = view.y - prev.y
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) {
      this.vx = 0
      this.vy = 0
      this.streak = 0
      return undefined
    }
    // Instant flush on directional reversal along either axis so a reversed
    // gesture never warms tiles behind the camera.
    const reversedX = this.vx !== 0 && dx !== 0 && dx * this.vx < 0
    const reversedY = this.vy !== 0 && dy !== 0 && dy * this.vy < 0
    if (reversedX || reversedY) {
      this.vx = reversedX ? dx : dx === 0 ? this.vx * 0.25 : this.vx * 0.4 + dx * 0.6
      this.vy = reversedY ? dy : dy === 0 ? this.vy * 0.25 : this.vy * 0.4 + dy * 0.6
      this.streak = 1
    } else if (this.streak === 0) {
      this.vx = dx
      this.vy = dy
      this.streak = 1
    } else {
      // Smooth minor trackpad jitter while tracking genuine speed-ups quickly.
      this.vx = dx === 0 ? this.vx * 0.35 : this.vx * 0.45 + dx * 0.55
      this.vy = dy === 0 ? this.vy * 0.35 : this.vy * 0.45 + dy * 0.55
      if (Math.abs(this.vx) < 1e-6) this.vx = 0
      if (Math.abs(this.vy) < 1e-6) this.vy = 0
      this.streak = Math.min(8, this.streak + 1)
    }
    // Single-frame pan retains the classic 2x lookahead; sustained unidirectional
    // momentum ramps smoothly up to 3x (still clamped to half a viewport).
    const lookaheadScale = this.streak >= 3 ? 2 + Math.min(1, (this.streak - 2) * 0.25) : 2
    return { vx: this.vx, vy: this.vy, lookaheadScale }
  }
}

/** Reusable numeric scratch for ranking prefetch candidates without per-call
 * `Math.hypot` recomputations or comparator wrapper objects. */
let rankCapacity = 0
let rankScore = new Float64Array(0)
const rankOrder: number[] = []
const byRankScore = (a: number, b: number) => rankScore[a] - rankScore[b] || a - b

function reserveRankScratch(required: number) {
  const capacity = Math.max(required, rankCapacity * 2, 64)
  rankScore = new Float64Array(capacity)
  rankCapacity = capacity
}

const LATTICE_PACK_LIMIT = 4_194_304
const LATTICE_PACK_STRIDE = 8_388_608

function latticeKey(ax: number, ay: number): number | undefined {
  if (Math.abs(ax) < LATTICE_PACK_LIMIT && Math.abs(ay) < LATTICE_PACK_LIMIT) {
    return (ax + LATTICE_PACK_LIMIT) * LATTICE_PACK_STRIDE + (ay + LATTICE_PACK_LIMIT)
  }
  return undefined
}

/** Warm the edge a pan is approaching while its pixels are still offscreen.
 * Keep a small bounded set; zoom changes and directionless frames do not guess.
 * Optional `momentum` refines lookahead priority along a sustained pan vector
 * while preserving exact directionality and count/byte ceilings. */
export function panPrefetch(
  tiles: RasterTile[],
  previous: CanvasCamera | undefined,
  view: CanvasCamera,
  viewport: { x: number; y: number; width: number; height: number },
  budget = { tiles: 8, bytes: 8 * 514 * 514 * 4 },
  momentum?: PanMomentum,
) {
  if (!Number.isSafeInteger(budget.tiles) || budget.tiles < 0 || !Number.isSafeInteger(budget.bytes) || budget.bytes < 0)
    throw Error('Invalid pan prefetch budget')
  if (budget.tiles === 0 || budget.bytes === 0) return []
  if (!previous || previous.zoom !== view.zoom) return []
  const rawDx = view.x - previous.x
  const rawDy = view.y - previous.y
  if (!rawDx && !rawDy) return []
  // Directional edge admission always honours the latest camera delta so a
  // sudden reversal never leaks a trailing-edge tile; momentum refines only
  // lookahead ranking when aligned with the active pan axes.
  const dx = rawDx
  const dy = rawDy
  const right = viewport.x + viewport.width
  const bottom = viewport.y + viewport.height
  const candidates: RasterTile[] = []
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i]
    if (!tile.prefetch) continue
    const g = tile.gutter ?? 1
    const phaseX = tile.phaseX || 0
    const phaseY = tile.phaseY || 0
    const invZoom = 1 / tile.zoom
    const x = (tile.x + g - phaseX) * invZoom
    const y = (tile.y + g - phaseY) * invZoom
    const r = (tile.x + tile.width - g - phaseX) * invZoom
    const b = (tile.y + tile.height - g - phaseY) * invZoom
    const leadingX = dx > 0 ? r <= viewport.x + 1e-7 : dx < 0 && x >= right - 1e-7
    const leadingY = dy > 0 ? b <= viewport.y + 1e-7 : dy < 0 && y >= bottom - 1e-7
    if ((leadingX && b > viewport.y && y < bottom) || (leadingY && r > viewport.x && x < right) || (leadingX && leadingY)) {
      candidates.push(tile)
    }
  }
  if (!candidates.length) return []

  // One more world tile past the rim, on the same lattice. The key has to be
  // the address the viewport planner will request, or the warm pixels never hit.
  const addressStepX = dx > 0 ? -1 : dx < 0 ? 1 : 0
  const addressStepY = dy > 0 ? -1 : dy < 0 ? 1 : 0
  const seenPacked = new Set<number>()
  let seenFallback: Set<string> | undefined
  const recordSeen = (tileZoom: number, tileX: number, tileY: number): boolean => {
    const ax = (tileX + 1) / TILE_SIDE
    const ay = (tileY + 1) / TILE_SIDE
    if (tileZoom === candidates[0].zoom && Number.isInteger(ax) && Number.isInteger(ay)) {
      const packed = latticeKey(ax, ay)
      if (packed !== undefined) {
        if (seenPacked.has(packed)) return false
        seenPacked.add(packed)
        return true
      }
    }
    if (!seenFallback) seenFallback = new Set<string>()
    const id = `${tileZoom}:${tileX}:${tileY}`
    if (seenFallback.has(id)) return false
    seenFallback.add(id)
    return true
  }
  const initialCount = candidates.length
  for (let i = 0; i < initialCount; i++) {
    const tile = candidates[i]
    recordSeen(tile.zoom, tile.x, tile.y)
  }
  const step = (tile: RasterTile, stepX: number, stepY: number) => {
    if (!stepX && !stepY) return
    const ax = (tile.x + 1) / TILE_SIDE
    const ay = (tile.y + 1) / TILE_SIDE
    if (!Number.isInteger(ax) || !Number.isInteger(ay)) return
    const nx = ax + stepX
    const ny = ay + stepY
    const phaseX = tile.phaseX ?? 0
    const phaseY = tile.phaseY ?? 0
    const marker = `${tile.zoom}:${phaseX}:${phaseY}:${ax}:${ay}`
    if (tile.key !== marker && !tile.key.endsWith('/' + marker) && !tile.key.endsWith(marker)) return
    const x = nx * TILE_SIDE - 1
    const y = ny * TILE_SIDE - 1
    if (!recordSeen(tile.zoom, x, y)) return
    const suffix = `${tile.zoom}:${phaseX}:${phaseY}:${nx}:${ny}`
    const key = tile.key.slice(0, tile.key.length - marker.length) + suffix
    candidates.push({ ...tile, key, x, y, prefetch: true })
  }
  for (let i = 0; i < initialCount; i++) {
    const tile = candidates[i]
    if (addressStepX) step(tile, addressStepX, 0)
    if (addressStepY) step(tile, 0, addressStepY)
    if (addressStepX && addressStepY) step(tile, addressStepX, addressStepY)
  }

  // Predict priority inside the existing rim, never a display pose. Clamp the
  // velocity lookahead to half a viewport and retain both count/byte budgets.
  const alignedVx = momentum && Number.isFinite(momentum.vx) && momentum.vx * dx >= 0 ? momentum.vx : dx
  const alignedVy = momentum && Number.isFinite(momentum.vy) && momentum.vy * dy >= 0 ? momentum.vy : dy
  const scale = momentum && Number.isFinite(momentum.lookaheadScale)
    ? Math.max(1, Math.min(3, momentum.lookaheadScale))
    : 2
  const predX = viewport.x + viewport.width / 2 - Math.max(-viewport.width / 2, Math.min(viewport.width / 2, alignedVx * scale / view.zoom))
  const predY = viewport.y + viewport.height / 2 - Math.max(-viewport.height / 2, Math.min(viewport.height / 2, alignedVy * scale / view.zoom))

  const count = candidates.length
  if (count > rankCapacity) reserveRankScratch(count)
  for (let i = 0; i < count; i++) {
    const tile = candidates[i]
    const cx = (tile.x + tile.width * 0.5 - (tile.phaseX || 0)) / tile.zoom - predX
    const cy = (tile.y + tile.height * 0.5 - (tile.phaseY || 0)) / tile.zoom - predY
    rankScore[i] = cx * cx + cy * cy
    rankOrder[i] = i
  }
  rankOrder.length = count
  if (count > 1) rankOrder.sort(byRankScore)

  const selected: RasterTile[] = []
  const maxTiles = Math.min(8, budget.tiles)
  let bytes = 0
  for (let i = 0; i < count; i++) {
    const tile = candidates[rankOrder[i]]
    const cost = tile.width * tile.height * 4
    if (selected.length >= maxTiles) break
    if (bytes + cost > budget.bytes) continue
    selected.push(tile)
    bytes += cost
  }
  return selected
}
