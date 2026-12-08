/**
 * Lightweight divergence-free curl-noise + 4×4 Bayer ordered-dithering
 * pixel-liquid renderer for AI generation / asset loading placeholders.
 *
 * Uses analytical 2D curl noise v = (dψ/dy, -dψ/dx) on Canvas2D CSS pixels
 * rather than spawning WebGL contexts or fluid-solver render targets, so any
 * number of loading cards stay zero-WebGL-context and crisp on HiDPI screens.
 */

export const PIXEL_LIQUID_TARGET_COLS = 14
export const PIXEL_LIQUID_MIN_CELL_PX = 4
export const PIXEL_LIQUID_MAX_PIXELS = 256 * 256

const BAYER_4X4: readonly number[] = [
  0, 136, 34, 170,
  204, 68, 238, 102,
  51, 187, 17, 153,
  255, 119, 221, 85,
].map(v => v / 255)

export type RgbTuple = readonly [number, number, number]

export interface PixelLiquidOptions {
  /** Two-stop palette [highlight, deep] in 0..255 sRGB. */
  palette?: readonly [RgbTuple, RgbTuple]
  /** Optional cell size override; defaults to column-preserving size. */
  cellSize?: number
  /** Deterministic phase offset per surface instance. */
  seed?: number
}

const DEFAULT_PALETTE: readonly [RgbTuple, RgbTuple] = [
  [234, 240, 255],
  [52, 89, 212],
]

/** Preserve visual column density across card sizes while preventing sub-4px noise. */
export function pixelSizeForWidth(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return PIXEL_LIQUID_MIN_CELL_PX
  return Math.max(PIXEL_LIQUID_MIN_CELL_PX, Math.round(width / PIXEL_LIQUID_TARGET_COLS))
}

function scalarPotential(x: number, y: number, t: number, seed: number): number {
  const s = seed * 1.7320508
  return (
    Math.sin(x * 2.1 + t * 0.9 + s) * Math.cos(y * 1.9 - t * 0.7) * 0.55 +
    Math.sin((x + y) * 1.4 - t * 1.15 - s) * 0.30 +
    Math.cos((x * 1.7 - y * 2.3) + t * 0.65) * 0.15
  )
}

/**
 * Evaluate divergence-free curl velocity v = (∂ψ/∂y, -∂ψ/∂x) via central
 * finite differences. Analytical curl guarantees ∇·v ≈ 0 without Poisson solves.
 */
export function curlNoise2D(x: number, y: number, t: number, seed = 0): readonly [number, number] {
  const eps = 1e-3
  const dPsiDy = (scalarPotential(x, y + eps, t, seed) - scalarPotential(x, y - eps, t, seed)) / (2 * eps)
  const dPsiDx = (scalarPotential(x + eps, y, t, seed) - scalarPotential(x - eps, y, t, seed)) / (2 * eps)
  return [dPsiDy, -dPsiDx]
}

/**
 * Render one deterministic RGBA8 pixel-liquid frame into a caller-owned
 * `Uint8ClampedArray` (length = `width * height * 4`).
 */
export function renderPixelLiquidFrame(
  width: number,
  height: number,
  seconds: number,
  options: PixelLiquidOptions = {},
  out?: Uint8ClampedArray,
): Uint8ClampedArray {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Invalid pixel-liquid dimensions: ${width}×${height}`)
  }
  if (width * height > PIXEL_LIQUID_MAX_PIXELS) {
    throw new RangeError(`Pixel-liquid surface ${width}×${height} exceeds ${PIXEL_LIQUID_MAX_PIXELS} pixels`)
  }
  const buffer = out ?? new Uint8ClampedArray(width * height * 4)
  if (buffer.length !== width * height * 4) {
    throw new RangeError('Output pixel buffer length does not match width * height * 4')
  }
  const cell = Math.max(PIXEL_LIQUID_MIN_CELL_PX, Math.round(options.cellSize ?? pixelSizeForWidth(width)))
  const [c0, c1] = options.palette ?? DEFAULT_PALETTE
  const seed = options.seed ?? 0
  const t = Number.isFinite(seconds) ? seconds : 0

  const cols = Math.ceil(width / cell)
  const rows = Math.ceil(height / cell)
  const invCols = 1 / Math.max(1, cols)
  const invRows = 1 / Math.max(1, rows)

  for (let cy = 0; cy < rows; cy++) {
    const ny = (cy + 0.5) * invRows * 2.4
    const y0 = cy * cell
    const y1 = Math.min(height, y0 + cell)
    for (let cx = 0; cx < cols; cx++) {
      const nx = (cx + 0.5) * invCols * 2.4
      const [vx, vy] = curlNoise2D(nx, ny, t, seed)
      const mag = Math.min(1, Math.hypot(vx, vy) * 0.42)
      const wave = 0.5 + 0.5 * Math.sin((nx + vx * 0.35) * 2.0 + (ny + vy * 0.35) * 1.6 - t * 0.8)
      const energy = Math.max(0, Math.min(1, mag * 0.55 + wave * 0.45))

      const bayer = BAYER_4X4[((cy & 3) << 2) | (cx & 3)]
      const active = energy > bayer * 0.88 + 0.06
      const mix = active ? Math.min(1, energy * 1.15) : energy * 0.25

      const r = Math.round(c0[0] + (c1[0] - c0[0]) * mix)
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * mix)
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * mix)
      const a = active ? Math.round(140 + 115 * mix) : Math.round(28 + 48 * energy)

      const x0 = cx * cell
      const x1 = Math.min(width, x0 + cell)
      for (let py = y0; py < y1; py++) {
        let off = (py * width + x0) * 4
        for (let px = x0; px < x1; px++) {
          buffer[off] = r
          buffer[off + 1] = g
          buffer[off + 2] = b
          buffer[off + 3] = a
          off += 4
        }
      }
    }
  }
  return buffer
}
