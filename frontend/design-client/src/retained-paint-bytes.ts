import type { AnimationClip } from './animation'
import type { DesignSystem } from './design-system'
import {
  hasProjectedNode, projectedChanges, projectedIds, projectedNode, tableIdentity,
} from './immutable-document'
import type { HistoryProjection } from './kernel/history-projection'
import type { DesignDocument, DesignNode, Paint } from './model'

type Visitor = (data: string) => boolean
type Style = DesignSystem['styles'][string]

// Return true on the first excess payload. Shared raster references only
// take space in the workspace model. History charges their table separately.
function paints(fills: unknown, strokes: unknown, visit: Visitor, workspace: boolean) {
  function charge(paint?: Paint) {
    const image = paint?.image
    if (typeof image === 'string' && (workspace || (paint?.kind === 'image' && image.startsWith('data:'))) && visit(image)) return true
    return typeof paint?.video === 'string' && visit(paint.video)
  }
  if (Array.isArray(fills)) for (const fill of fills) if (charge(fill)) return true
  if (Array.isArray(strokes)) for (const stroke of strokes) if (charge(stroke?.paint)) return true
  return false
}

export function nodeMedia(node: DesignNode, visit: Visitor, workspace = false) {
  if (paints(node.fills, node.strokes, visit, workspace)) return true
  const overrides = node.instance?.overrides
  if (overrides) for (const key in overrides) {
    if (!Object.hasOwn(overrides, key)) continue
    const fields = overrides[key]
    if (paints(fields?.fills, fields?.strokes, visit, workspace)) return true
  }
  return false
}

export function styleMedia(style: Style, visit: Visitor, workspace = false) {
  return style?.kind === 'paint' && paints(style.value, style.strokes, visit, workspace)
}

export function clipMedia(clip: AnimationClip, visit: Visitor, workspace = false) {
  for (const track of clip.tracks) {
    for (const frames of [track.keyframes, track.authoredKeyframes]) {
      if (frames) for (const frame of frames) {
        if (paints(frame.value.fills, frame.value.strokes, visit, workspace)) return true
      }
    }
    for (const frame of track.properties?.fills ?? []) {
      if (paints(frame.value, undefined, visit, workspace)) return true
    }
    for (const frame of track.properties?.strokes ?? []) {
      if (paints(undefined, frame.value, visit, workspace)) return true
    }
  }
  return false
}

// Keep the largest occurrence count of each payload on one owner across
// current, undo and redo. Reordering paints or cloning a row for a rename
// must not charge the same media again. Allocate only for rows with media.
function versions<T>(scan: (value: T, visit: Visitor) => boolean) {
  const owners = new Map<string, Map<string, number>>()
  return (id: string, value: T, current: T | undefined, stopAbove: number) => {
    if (value === current) return 0
    let known = owners.get(id)
    let counts: Map<string, number> | undefined
    let bytes = 0
    scan(value, data => {
      if (!known) {
        if (!current && data.length > stopAbove) {
          bytes += data.length
          return true
        }
        const base = new Map<string, number>()
        if (current) scan(current, active => {
          base.set(active, (base.get(active) ?? 0) + 1)
          return false
        })
        known = base
        owners.set(id, base)
      }
      counts ??= new Map()
      const count = (counts.get(data) ?? 0) + 1
      counts.set(data, count)
      if (count > (known.get(data) ?? 0)) {
        bytes += data.length
        if (bytes > stopAbove) return true
        known.set(data, count)
      }
      return false
    })
    return bytes
  }
}

export function historyMediaCounter(current: DesignDocument) {
  const nodes = versions(nodeMedia), styles = versions(styleMedia), clips = versions(clipMedia)
  const tables = new Set<object>([tableIdentity(current)])
  const activeStyles = current.designSystem?.styles
  let activeClips: Map<string, AnimationClip> | undefined
  return (entry: HistoryProjection, stopAbove: number) => {
    const root = 'full' in entry ? entry.full : entry.root
    let bytes = 0
    const catalog = root.designSystem?.styles
    if (catalog && catalog !== activeStyles && !tables.has(catalog)) {
      tables.add(catalog)
      for (const id in catalog) {
        if (!Object.hasOwn(catalog, id)) continue
        const active = activeStyles && Object.hasOwn(activeStyles, id) ? activeStyles[id] : undefined
        bytes += styles(id, catalog[id], active, stopAbove - bytes)
        if (bytes > stopAbove) return bytes
      }
    }
    const animations = root.animations
    if (animations && animations !== current.animations && !tables.has(animations)) {
      tables.add(animations)
      activeClips ??= new Map(current.animations?.map(clip => [clip.id, clip]))
      for (const clip of animations) {
        bytes += clips(clip.id, clip, activeClips.get(clip.id), stopAbove - bytes)
        if (bytes > stopAbove) return bytes
      }
    }
    function row(id: string, value: DesignNode) {
      const active = hasProjectedNode(current, id) ? projectedNode(current, id) : undefined
      if (active && value.fills === active.fills && value.strokes === active.strokes &&
          value.instance?.overrides === active.instance?.overrides) return false
      bytes += nodes(id, value, active, stopAbove - bytes)
      return bytes > stopAbove
    }
    if ('full' in entry) {
      const table = tableIdentity(entry.full)
      if (tables.has(table)) return bytes
      tables.add(table)
      for (const id of projectedChanges(current, entry.full) ?? projectedIds(entry.full)) {
        if (row(id, projectedNode(entry.full, id))) break
      }
    } else {
      // Never dereference the weak shortcut or rebuild a document for a patch.
      for (const [id, value] of entry.rows) if (row(id, value)) break
    }
    return bytes
  }
}
