import type { DesignDocument, Paint } from './model'

export type GradientInterpolationPreference = 'classic' | 'oklab' | 'oklch'
export type GradientPreset = {
  id: string
  name: string
  scope: 'global' | 'document' | 'library'
  kind: 'linear' | 'radial' | 'angular' | 'diamond'
  angle: number
  stops: { offset: number; color: string }[]
  colorInterpolation?: 'rgb' | 'oklab' | 'oklch'
}

export const GRADIENT_INTERPOLATION_STORAGE_KEY = 'forma.gradient-interpolation.v1'

export function rememberedGradientInterpolation(): GradientInterpolationPreference {
  try {
    if (typeof localStorage === 'undefined') return 'classic'
    const raw = localStorage.getItem(GRADIENT_INTERPOLATION_STORAGE_KEY)
    return raw === 'oklab' || raw === 'oklch' || raw === 'classic' ? raw : 'classic'
  } catch { return 'classic' }
}

export function rememberGradientInterpolation(mode: GradientInterpolationPreference) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(GRADIENT_INTERPOLATION_STORAGE_KEY, mode) } catch (error) { void error }
}

const builtin = (
  id: string, name: string, kind: GradientPreset['kind'], angle: number,
  stops: [number, string][], colorInterpolation?: GradientPreset['colorInterpolation'],
): GradientPreset => ({
  id: `global:${id}`, name, scope: 'global', kind, angle,
  stops: stops.map(([offset, color]) => ({ offset, color })),
  ...(colorInterpolation ? { colorInterpolation } : {}),
})

export const builtinGradientPresets: readonly GradientPreset[] = [
  builtin('sky-blue', 'Sky Blue', 'linear', 90, [[0, '#4facfe'], [1, '#00f2fe']]),
  builtin('sunset', 'Sunset', 'linear', 90, [[0, '#ff9966'], [1, '#ff5e62']]),
  builtin('ocean', 'Ocean', 'linear', 90, [[0, '#2e3192'], [1, '#1bffff']]),
  builtin('aurora', 'Aurora', 'linear', 45, [[0, '#00c9ff'], [1, '#92fe9d']], 'oklab'),
  builtin('peach', 'Peach', 'linear', 90, [[0, '#ffecd2'], [1, '#fcb69f']]),
  builtin('violet', 'Violet', 'linear', 135, [[0, '#8e2de2'], [1, '#4a00e0']]),
  builtin('glow', 'Radial Glow', 'radial', 0, [[0, '#ffffff'], [1, '#4f46e5']]),
  builtin('conic', 'Color Wheel', 'angular', 0, [[0, '#ff3b30'], [0.33, '#34c759'], [0.66, '#007aff'], [1, '#ff3b30']]),
  builtin('diamond', 'Diamond', 'diamond', 0, [[0, '#fde68a'], [1, '#b45309']]),
]

function signature(paint: { kind?: string; angle?: number; stops?: readonly { offset: number; color: string }[]; colorInterpolation?: string }) {
  return JSON.stringify([paint.kind, paint.angle, paint.colorInterpolation, paint.stops?.map(stop => [stop.offset, stop.color])])
}

function gradientFromPaint(paint: Paint): Omit<GradientPreset, 'id' | 'name' | 'scope'> | undefined {
  if (!['linear', 'radial', 'angular', 'diamond'].includes(paint.kind) || !paint.stops?.length) return undefined
  return {
    kind: paint.kind as GradientPreset['kind'],
    angle: Number.isFinite(paint.angle) ? paint.angle : 0,
    stops: paint.stops.map(stop => ({ offset: stop.offset, color: stop.color })),
    ...(paint.colorInterpolation ? { colorInterpolation: paint.colorInterpolation } : {}),
  }
}

/** Collect reusable local and installed-library gradient presets from this
 * document's gradient paints and shared styles. No cloud or network source. */
export function collectDocumentGradientPresets(doc: DesignDocument | undefined): GradientPreset[] {
  if (!doc) return []
  const rows: GradientPreset[] = []
  const seen = new Set(builtinGradientPresets.map(item => signature(item)))
  const libraryIds = Object.keys(doc.designSystem?.libraries ?? {}).sort((a, b) => b.length - a.length)
  const libraryFor = (name: string) => libraryIds.find(id => name.startsWith(`${id}/`))
  const push = (name: string, paint: Paint, sourceName = name) => {
    const gradient = gradientFromPaint(paint)
    if (!gradient) return
    const key = signature(gradient)
    if (seen.has(key)) return
    seen.add(key)
    const library = libraryFor(sourceName)
    rows.push({
      ...gradient,
      id: `doc:${rows.length}:${key.slice(0, 48)}`,
      name,
      scope: library ? 'library' : 'document',
    })
  }
  for (const [id, style] of Object.entries(doc.designSystem?.styles ?? {})) {
    if (style.kind !== 'paint') continue
    if (Array.isArray(style.value)) {
      for (const paint of style.value as Paint[]) push(style.name || id, paint, id)
    }
    for (const stroke of style.strokes ?? []) push(style.name || id, stroke.paint, id)
  }
  for (const node of Object.values(doc.nodes)) {
    for (const paint of node.fills) push(node.name || 'Gradient', paint)
    for (const stroke of node.strokes) push(node.name || 'Gradient', stroke.paint)
    if (rows.length >= 24) return rows
  }
  return rows
}

export function presetPreviewCss(preset: Pick<GradientPreset, 'kind' | 'angle' | 'stops' | 'colorInterpolation'>): string {
  const list = preset.stops.map(stop => `${stop.color} ${Math.round(stop.offset * 1000) / 10}%`).join(',')
  const interpolation = preset.colorInterpolation === 'oklab' || preset.colorInterpolation === 'oklch' ? ` in ${preset.colorInterpolation}` : ''
  if (preset.kind === 'radial' || preset.kind === 'diamond') return `radial-gradient(circle${interpolation},${list})`
  const cssAngle = Math.round((((preset.angle ?? 0) + 90) % 360 + 360) % 360 * 100) / 100
  if (preset.kind === 'angular') return `conic-gradient(from ${cssAngle}deg${interpolation},${list})`
  return `linear-gradient(${cssAngle}deg${interpolation},${list})`
}

export function applyGradientPreset(paint: Paint, preset: GradientPreset): Paint {
  const stops = preset.stops.map(stop => ({ ...stop }))
  const next: Paint = {
    ...paint, kind: preset.kind, angle: preset.angle, color: stops[0]?.color ?? paint.color,
    stops, visible: true,
  }
  if (preset.colorInterpolation) next.colorInterpolation = preset.colorInterpolation
  else delete next.colorInterpolation
  delete next.transform
  delete next.spreadMethod
  return next
}
