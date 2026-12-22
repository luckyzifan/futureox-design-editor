import type { ColorSettings } from './color'
import { apply, inverse } from './commands/affine'
import type { Matrix, Point } from './model'
import { resize_mesh_gradient_json } from './generated/design-kernel/design_kernel'
import { resourceLimits } from './resource-budget'

export const MAX_MESH_AXIS = resourceLimits().maxMeshAxis

export type MeshPoint = {
  x: number
  y: number
  color: string
  opacity: number
}

export type MeshGradient = {
  rows: number
  columns: number
  points: MeshPoint[]
}

export type MeshPresetId = 'aurora' | 'sunset' | 'ocean' | 'peach'


/** Canvas and inspector share the mesh vertex interaction bounds. */
export const MESH_COORDINATE_MIN = -0.25
export const MESH_COORDINATE_MAX = 1.25
export function clampMeshCoordinate(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(MESH_COORDINATE_MIN, Math.min(MESH_COORDINATE_MAX, Math.round(value * 1000) / 1000))
}

const PRESET_PALETTES: Record<MeshPresetId, string[][]> = {
  aurora: [
    ['#4f46e5', '#06b6d4', '#10b981'],
    ['#8b5cf6', '#3b82f6', '#34d399'],
    ['#ec4899', '#6366f1', '#14b8a6'],
  ],
  sunset: [
    ['#f97316', '#ef4444', '#a855f7'],
    ['#fbbf24', '#f43f5e', '#8b5cf6'],
    ['#fde047', '#fb7185', '#4f46e5'],
  ],
  ocean: [
    ['#0f172a', '#0284c7', '#2dd4bf'],
    ['#1e3a8a', '#0ea5e9', '#5eead4'],
    ['#312e81', '#38bdf8', '#99f6e4'],
  ],
  peach: [
    ['#fda4af', '#fdba74', '#fde68a'],
    ['#f472b6', '#fb923c', '#fcd34d'],
    ['#c084fc', '#f43f5e', '#fbbf24'],
  ],
}

export function createMeshPreset(id: MeshPresetId = 'aurora'): MeshGradient {
  const grid = PRESET_PALETTES[id]
  const rows = grid.length
  const columns = grid[0].length
  const points: MeshPoint[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      points.push({
        x: Math.round((c / (columns - 1)) * 1000) / 1000,
        y: Math.round((r / (rows - 1)) * 1000) / 1000,
        color: grid[r][c],
        opacity: 1,
      })
    }
  }
  return { rows, columns, points }
}

export function defaultMeshGradient(rows = 3, columns = 3): MeshGradient {
  const base = createMeshPreset('aurora')
  return rows === 3 && columns === 3 ? base : resizeMeshGradient(base, rows, columns)
}

export function validMeshGradient(
  value: unknown,
  validColorFn: (color: string) => boolean,
): value is MeshGradient {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const m = value as MeshGradient
  if (
    Object.keys(m).some(k => !['rows', 'columns', 'points'].includes(k)) ||
    !Number.isInteger(m.rows) ||
    !Number.isInteger(m.columns) ||
    m.rows < 2 ||
    m.rows > MAX_MESH_AXIS ||
    m.columns < 2 ||
    m.columns > MAX_MESH_AXIS ||
    !Array.isArray(m.points) ||
    m.points.length !== m.rows * m.columns
  ) {
    return false
  }
  return m.points.every(pt => {
    if (!pt || typeof pt !== 'object' || Array.isArray(pt)) return false
    const rec = pt as Record<string, unknown>
    if (Object.keys(rec).some(k => !['x', 'y', 'color', 'opacity'].includes(k))) return false
    const opacity = rec.opacity === undefined ? 1 : rec.opacity
    return (
      typeof rec.x === 'number' &&
      Number.isFinite(rec.x) &&
      rec.x >= -2 &&
      rec.x <= 3 &&
      typeof rec.y === 'number' &&
      Number.isFinite(rec.y) &&
      rec.y >= -2 &&
      rec.y <= 3 &&
      typeof opacity === 'number' &&
      Number.isFinite(opacity) &&
      opacity >= 0 &&
      opacity <= 1 &&
      typeof rec.color === 'string' &&
      validColorFn(rec.color)
    )
  })
}

export function resizeMeshGradient(
  mesh: MeshGradient,
  nextRows: number,
  nextColumns: number,
  settings?: ColorSettings,
): MeshGradient {
  const rows = Math.max(2, Math.min(MAX_MESH_AXIS, Math.round(nextRows)))
  const columns = Math.max(2, Math.min(MAX_MESH_AXIS, Math.round(nextColumns)))
  if (rows === mesh.rows && columns === mesh.columns) return mesh
  return JSON.parse(resize_mesh_gradient_json(JSON.stringify(mesh), rows, columns, JSON.stringify(settings)))
}

/** Map a normalized mesh control point into node-local pixel coordinates,
 * honoring `paint.transform` identically to Rust `MeshSampler::sample_uv`. */
export function meshPointToLocal(
  point: { x: number; y: number },
  width: number,
  height: number,
  transform?: Matrix,
): Point {
  const uv = transform ? apply(transform, point) : point
  return { x: uv.x * width, y: uv.y * height }
}

/** Inverse of `meshPointToLocal`: convert a node-local pixel position back into
 * clamped mesh-UV coordinates so canvas dragging stays aligned under transforms. */
export function localToMeshPoint(
  local: Point,
  width: number,
  height: number,
  transform?: Matrix,
): Point {
  const uv = { x: local.x / width, y: local.y / height }
  const invertible = !!transform && Math.abs(transform[0] * transform[3] - transform[1] * transform[2]) > 1e-9
  const meshUv = invertible ? apply(inverse(transform), uv) : uv
  return { x: clampMeshCoordinate(meshUv.x), y: clampMeshCoordinate(meshUv.y) }
}

function meshPointCssColor(color: string, opacity: number): string {
  const alpha = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1
  if (alpha >= 1) return color
  const trimmed = color.trim()
  const hex = /^#([0-9a-f]{6})$/i.exec(trimmed)
  if (hex) {
    const r = parseInt(hex[1].slice(0, 2), 16)
    const g = parseInt(hex[1].slice(2, 4), 16)
    const b = parseInt(hex[1].slice(4, 6), 16)
    return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(4))})`
  }
  if (trimmed.startsWith('color(') && trimmed.endsWith(')')) {
    const parts = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
    if (parts.length >= 4) {
      const existingAlpha = parts.length === 6 && parts[4] === '/' ? Number(parts[5]) : 1
      const combined = Number.isFinite(existingAlpha) ? Math.max(0, Math.min(1, existingAlpha * alpha)) : alpha
      return `color(${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]} / ${Number(combined.toFixed(4))})`
    }
  }
  if (alpha <= 0) return 'transparent'
  return `color-mix(in srgb, ${trimmed} ${Math.round(alpha * 1000) / 10}%, transparent)`
}

export function meshCssPreviewStyle(mesh: MeshGradient): { backgroundImage: string; backgroundColor: string } {
  const layers = mesh.points.map(pt => {
    const x = Math.round(Math.max(0, Math.min(1, pt.x)) * 100)
    const y = Math.round(Math.max(0, Math.min(1, pt.y)) * 100)
    const color = meshPointCssColor(pt.color, pt.opacity ?? 1)
    return `radial-gradient(circle at ${x}% ${y}%, ${color} 0%, transparent 68%)`
  })
  const allOpaque = mesh.points.every(pt => (pt.opacity ?? 1) >= 1)
  return {
    backgroundImage: layers.join(', '),
    backgroundColor: allOpaque ? (mesh.points[0]?.color || '#4f46e5') : 'transparent',
  }
}

export function meshCssPreviewBackground(mesh: MeshGradient): string {
  const { backgroundImage, backgroundColor } = meshCssPreviewStyle(mesh)
  if (backgroundColor === 'transparent') return backgroundImage
  return `${backgroundImage}, ${backgroundColor}`
}
