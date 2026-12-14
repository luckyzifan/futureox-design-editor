import type { Matrix, Point } from './model'

/** Figma/Sketch shadows keep a canvas-space light direction: rotating or
 * flipping the layer must not rotate or mirror the offset. Unrotated,
 * unflipped matrices retain the exact historical axis-aligned projection. */
export function shadowWorldOffset(matrix: Matrix, x: number, y: number): Point {
  const [a, b, c, d] = matrix
  if (b === 0 && c === 0 && a > 0 && d > 0) return { x: a * x, y: d * y }
  const determinant = a * d - b * c
  const scale = Number.isFinite(determinant) ? Math.sqrt(Math.abs(determinant)) : 0
  if (!Number.isFinite(scale) || scale === 0) return { x: 0, y: 0 }
  return { x: x * scale, y: y * scale }
}

/** Rotated layer-space offset. Native Sketch rotates an outer shadow's
 * authored offset with the layer, unlike the canvas-space light direction
 * above. */
export function shadowLayerOffset(matrix: Matrix, x: number, y: number): Point {
  const [a, b, c, d] = matrix
  return { x: a * x + c * y, y: b * x + d * y }
}

/** Local-space offset that reproduces `shadowWorldOffset` inside a transformed
 * SVG group. For pure rotations/uniform scales this is the authored offset. */
export function shadowLocalOffset(matrix: Matrix, x: number, y: number): Point {
  const [a, b, c, d] = matrix
  const world = shadowWorldOffset(matrix, x, y)
  const determinant = a * d - b * c
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return { x: 0, y: 0 }
  return {
    x: (d * world.x - c * world.y) / determinant,
    y: (-b * world.x + a * world.y) / determinant,
  }
}
