import type { Matrix } from './model'

/** Pick a resize cursor from a local direction transformed by the node matrix.
 * Keeps crop/text-path handles honest when the layer is rotated. */
export function rotatedResizeCursor(dx: number, dy: number, matrix: Matrix): string {
  const x = matrix[0] * dx + matrix[2] * dy
  const y = matrix[1] * dx + matrix[3] * dy
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return 'default'
  const angle = ((Math.atan2(y, x) * 180 / Math.PI) % 180 + 180) % 180
  if (angle < 22.5 || angle >= 157.5) return 'ew-resize'
  if (angle < 67.5) return 'nwse-resize'
  if (angle < 112.5) return 'ns-resize'
  return 'nesw-resize'
}
