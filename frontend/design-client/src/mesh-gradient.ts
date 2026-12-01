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
    m.rows > 8 ||
    m.columns < 2 ||
    m.columns > 8 ||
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

function parseHexRgba(color: string, opacity = 1): [number, number, number, number] {
  const clean = color.trim()
  if (/^#[\da-f]{6}$/i.test(clean)) {
    const n = Number.parseInt(clean.slice(1), 16)
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, opacity]
  }
  if (/^#[\da-f]{8}$/i.test(clean)) {
    const n = Number.parseInt(clean.slice(1), 16)
    return [
      ((n >>> 24) & 255) / 255,
      ((n >>> 16) & 255) / 255,
      ((n >>> 8) & 255) / 255,
      ((n & 255) / 255) * opacity,
    ]
  }
  return [0.5, 0.5, 0.95, opacity]
}

function toHex(rgb: [number, number, number]): string {
  const byte = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${byte(rgb[0])}${byte(rgb[1])}${byte(rgb[2])}`
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

export function sampleMeshRgba(
  mesh: MeshGradient,
  u: number,
  v: number,
): [number, number, number, number] {
  const { rows, columns, points } = mesh
  if (rows < 2 || columns < 2 || points.length !== rows * columns) return [0, 0, 0, 1]
  const sc = Math.max(0, Math.min(columns - 1.000001, u * (columns - 1)))
  const sr = Math.max(0, Math.min(rows - 1.000001, v * (rows - 1)))
  const c0 = Math.floor(sc)
  const r0 = Math.floor(sr)
  const hs = smoothstep(sc - c0)
  const ht = smoothstep(sr - r0)
  const p00 = points[r0 * columns + c0]
  const p10 = points[r0 * columns + c0 + 1]
  const p01 = points[(r0 + 1) * columns + c0]
  const p11 = points[(r0 + 1) * columns + c0 + 1]
  const c00 = parseHexRgba(p00.color, p00.opacity ?? 1)
  const c10 = parseHexRgba(p10.color, p10.opacity ?? 1)
  const c01 = parseHexRgba(p01.color, p01.opacity ?? 1)
  const c11 = parseHexRgba(p11.color, p11.opacity ?? 1)
  const mix = (i: 0 | 1 | 2 | 3) => {
    const top = c00[i] + (c10[i] - c00[i]) * hs
    const bot = c01[i] + (c11[i] - c01[i]) * hs
    return top + (bot - top) * ht
  }
  return [mix(0), mix(1), mix(2), mix(3)]
}

export function resizeMeshGradient(
  mesh: MeshGradient,
  nextRows: number,
  nextColumns: number,
): MeshGradient {
  const rows = Math.max(2, Math.min(8, Math.round(nextRows)))
  const columns = Math.max(2, Math.min(8, Math.round(nextColumns)))
  if (rows === mesh.rows && columns === mesh.columns) return mesh
  const points: MeshPoint[] = []
  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1)
    for (let c = 0; c < columns; c++) {
      const u = c / (columns - 1)
      const [cr, cg, cb, ca] = sampleMeshRgba(mesh, u, v)
      points.push({
        x: Math.round(u * 1000) / 1000,
        y: Math.round(v * 1000) / 1000,
        color: toHex([cr, cg, cb]),
        opacity: Math.round(ca * 1000) / 1000,
      })
    }
  }
  return { rows, columns, points }
}

export function meshCssPreviewBackground(mesh: MeshGradient): string {
  const layers = mesh.points.map(pt => {
    const x = Math.round(Math.max(0, Math.min(1, pt.x)) * 100)
    const y = Math.round(Math.max(0, Math.min(1, pt.y)) * 100)
    return `radial-gradient(circle at ${x}% ${y}%, ${pt.color} 0%, transparent 68%)`
  })
  const base = mesh.points[0]?.color || '#4f46e5'
  return `${layers.join(', ')}, ${base}`
}
