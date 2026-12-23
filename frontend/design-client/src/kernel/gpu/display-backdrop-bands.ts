import { prefixSamplingGeometry } from './prefix-sampling-geometry'
import type { Rect } from './types'

/** Prove actual scalar/prefix texel indices before replacing a whole filter
 * by row outputs or by a saved vertical column. This is an address proof,
 * not a color/kernel or display-quality certificate. */
export function planDisplayBackdropBands(input: Rect, radius: number, clampEdges: boolean) {
  if (!Number.isFinite(radius) || radius < 1 || radius > 2048 ||
      !Number.isFinite(input.x) || Math.abs(input.x) > 1048576 ||
      !Number.isFinite(input.y) || Math.abs(input.y) > 1048576 ||
      !Number.isSafeInteger(input.w) || input.w <= 0 || input.w > 8192 ||
      !Number.isSafeInteger(input.h) || input.h <= 0 || input.h > 8192 ||
      input.w * input.h > 16777216) return
  const source = { ...input }, rows: Rect[] = [], columns: Rect[] = []
  const u = new Float32Array(256)
  const prove = (output: Rect, from: Rect, axis: 0 | 1, along: number, cross: number) => {
    u.fill(0)
    u[0] = output.x; u[1] = output.y; u[2] = output.w; u[3] = output.h
    u[4] = from.x; u[5] = from.y; u[6] = from.w; u[7] = from.h
    u[8] = output.x; u[9] = output.y; u[10] = output.w; u[11] = output.h
    u[12] = output.x; u[13] = output.y; u[14] = output.w; u[15] = output.h
    u[37] = axis; u[38] = clampEdges ? 1 : 0
    const geometry = prefixSamplingGeometry(u, radius, true)
    return !!geometry && geometry.offset === along + geometry.padding && geometry.crossOffset === cross
  }
  // A whole-output control also proves the original non-rebased address lane.
  if (!prove(source, source, 0, 0, 0) || !prove(source, source, 1, 0, 0)) return
  for (let row = 0; row < source.h; row += 64) {
    const output = { ...source, y: source.y + row, h: Math.min(64, source.h - row) }
    if (!prove(output, source, 0, 0, row)) return
    rows.push(output)
  }
  for (let column = 0; column < source.w; column += 64) {
    const output = { ...source, x: source.x + column, w: Math.min(64, source.w - column) }
    if (!prove(output, source, 1, 0, column) || !prove(output, output, 1, 0, 0)) return
    columns.push(output)
  }
  return { source, rows, columns }
}
