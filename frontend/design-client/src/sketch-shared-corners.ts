import type { CornerStyle, DesignNode } from './model'

export type SharedCorners = {
  enabled: boolean
  radii: DesignNode['radii']
  style: 0 | 1 | 2 | 3 | 4
  smoothing: number
  prefersConcentric: boolean
}
const fields = new Set(['enabled', 'radii', 'style', 'smoothing', 'prefersConcentric'])
const cuts: (CornerStyle | undefined)[] = [undefined, undefined, 'angled', 'inside-square', 'inside-arc']
export function validSharedCorners(c: SharedCorners) {
  return c != null && !Array.isArray(c) && Object.keys(c).every(key => fields.has(key)) &&
    typeof c.enabled === 'boolean' && typeof c.prefersConcentric === 'boolean' &&
    Number.isInteger(c.style) && c.style >= 0 && c.style <= 4 &&
    Number.isFinite(c.smoothing) && c.smoothing >= 0 && c.smoothing <= 1 &&
    Array.isArray(c.radii) && c.radii.length === 4 &&
    [0, 1, 2, 3].every(i => Number.isFinite(c.radii[i]) && c.radii[i] >= 0 && c.radii[i] <= 1e7)
}

export function defaultSharedCorners(): SharedCorners {
  return { enabled: true, radii: [0, 0, 0, 0], style: 0, smoothing: .6, prefersConcentric: false }
}

export function applySharedCorners(layer: DesignNode, corners?: SharedCorners) {
  if (!corners?.enabled || !['rectangle', 'frame'].includes(layer.kind)) return
  layer.radii = [...corners.radii]
  layer.smoothing = corners.style === 1 ? corners.smoothing : 0
  if (corners.prefersConcentric) layer.autoCorners = true
  else delete layer.autoCorners
  if (cuts[corners.style]) layer.cornerStyle = cuts[corners.style]
  else delete layer.cornerStyle
  delete layer.cornerStyles
}

/** A shared style only has one corner type. Do not flatten a rectangle
 * with different point styles into a common, active profile. */
export function captureSharedCorners(layer: DesignNode, retained?: SharedCorners): SharedCorners | undefined {
  if (!['rectangle', 'frame'].includes(layer.kind) || layer.cornerStyles) return
  const code = layer.cornerStyle
    ? (layer.cornerStyle === 'rounded' ? 0 : cuts.indexOf(layer.cornerStyle))
    : layer.smoothing > 0 ? 1 : 0
  return {
    enabled: true, radii: [...layer.radii], style: code as SharedCorners['style'],
    smoothing: code === 1 ? layer.smoothing : retained?.smoothing ?? .6,
    prefersConcentric: !!layer.autoCorners,
  }
}
