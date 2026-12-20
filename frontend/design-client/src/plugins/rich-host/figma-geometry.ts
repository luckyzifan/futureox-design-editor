import type { EllipseArc, ExportSetting, Matrix } from '../../model'
import { PluginApiError } from './errors'
import { finite, record } from './value-guards'

/** Figma rotation pivots around the node's top-left (x, y) origin, preserving tx and ty. */
export function withRotation(matrix: Matrix, degrees: number): Matrix {
  const [a, b, c, d, tx, ty] = matrix
  const sx = Math.hypot(a, b) || 1
  const sy = Math.hypot(c, d) || 1
  const sign = a * d - b * c < 0 ? -1 : 1
  const rad = degrees * Math.PI / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const na = sx * cos
  const nb = -sx * sin
  const nc = sy * sin * sign
  const nd = sy * cos * sign
  return [na, nb, nc, nd, tx, ty]
}
export function rotationOf(matrix: Matrix): number {
  const degrees = Math.atan2(-matrix[1], matrix[0]) * 180 / Math.PI
  if (!Number.isFinite(degrees)) return 0
  const rounded = Math.round(degrees * 1000) / 1000
  return rounded === 0 ? 0 : rounded
}

export function relativeMatrix(value: unknown): Matrix {
  if (!Array.isArray(value) || value.length !== 2 || !Array.isArray(value[0]) || !Array.isArray(value[1]) || value[0].length < 3 || value[1].length < 3)
    throw new PluginApiError('invalid_value', 'relativeTransform must be a 2×3 matrix')
  const matrix = [value[0][0], value[1][0], value[0][1], value[1][1], value[0][2], value[1][2]]
  if (matrix.some(item => typeof item !== 'number' || !Number.isFinite(item)))
    throw new PluginApiError('invalid_value', 'relativeTransform must be finite')
  const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (Math.abs(determinant) < 1e-8) throw new PluginApiError('invalid_value', 'relativeTransform is singular')
  return matrix as Matrix
}

export function parseEllipseArc(value: unknown): EllipseArc {
  const spec = record(value, 'arcData')
  const start = finite(spec.startingAngle, 'arcData.startingAngle', -Number.MAX_VALUE, Number.MAX_VALUE)
  const end = finite(spec.endingAngle, 'arcData.endingAngle', -Number.MAX_VALUE, Number.MAX_VALUE)
  const innerRadius = finite(spec.innerRadius, 'arcData.innerRadius', 0, 1)
  const turn = 2 * Math.PI
  const sweep = end - start
  const tolerance = Math.min(1e-9, 2 * Number.EPSILON * Math.max(1, Math.abs(start), Math.abs(end)))
  if (!Number.isFinite(sweep) || Math.abs(sweep) > turn + tolerance)
    throw new PluginApiError('invalid_value', 'arcData sweep must be within one turn')
  return { startAngle: start, sweepAngle: Math.max(-turn, Math.min(turn, sweep)), innerRadius }
}

type FigmaPreset =
  | { format: 'SVG' | 'PDF'; suffix: string }
  | { format: 'JPG' | 'PNG'; suffix: string; constraint: { type: 'SCALE'; value: number } }

/** Project the formats the local Figma guest can represent, not local-only presets. */
export function figmaExportSettings(settings?: readonly ExportSetting[]): FigmaPreset[] {
  return (settings ?? []).flatMap((setting): FigmaPreset[] => {
    const { format, scale, suffix } = setting
    if (format === 'svg' || format === 'pdf') return [{ format: format === 'svg' ? 'SVG' : 'PDF', suffix }]
    if (format === 'png' || format === 'jpg' || format === 'jpeg')
      return [{ format: format === 'png' ? 'PNG' : 'JPG', suffix, constraint: { type: 'SCALE', value: scale } }]
    return []
  })
}
