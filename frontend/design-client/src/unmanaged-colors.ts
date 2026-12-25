import { downgradeColorForDocument } from './color-field'
import type { DesignDocument } from './model'

type RecordLike = Record<string, unknown>

function isRecord(value: unknown): value is RecordLike {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Rewrite bounded-display colors in one color-string field in place. */
function colorField(record: RecordLike, key: string, managed: boolean): void {
  const value = record[key]
  if (managed || typeof value !== 'string') return
  record[key] = downgradeColorForDocument(value, false)
}

function stopList(record: RecordLike, key: string, managed: boolean): void {
  const stops = record[key]
  if (managed || !Array.isArray(stops)) return
  for (const stop of stops) if (isRecord(stop)) colorField(stop, 'color', false)
}

function meshColors(record: RecordLike, managed: boolean): void {
  const mesh = record.mesh
  if (managed || !isRecord(mesh) || !Array.isArray(mesh.points)) return
  for (const point of mesh.points) if (isRecord(point)) colorField(point, 'color', false)
}

export function sanitizePaintValueForUnmanaged(value: unknown, managed: boolean): void {
  if (managed || !isRecord(value)) return
  colorField(value, 'color', false)
  stopList(value, 'stops', false)
  meshColors(value, false)
}

export function sanitizeStrokeValueForUnmanaged(value: unknown, managed: boolean): void {
  if (managed || !isRecord(value)) return
  sanitizePaintValueForUnmanaged(value.paint, false)
}

export function sanitizeEffectValueForUnmanaged(value: unknown, managed: boolean): void {
  if (managed || !isRecord(value)) return
  colorField(value, 'color', false)
  if (isRecord(value.glass)) colorField(value.glass, 'tintColor', false)
  if (isRecord(value.noise)) colorField(value.noise, 'secondaryColor', false)
}

function sanitizeTextRuns(value: unknown, managed: boolean): void {
  if (managed || !Array.isArray(value)) return
  for (const run of value) if (isRecord(run)) colorField(run, 'color', false)
}

function sanitizeLayoutGrid(value: unknown, managed: boolean): void {
  if (managed || !isRecord(value)) return
  colorField(value, 'color', false)
}

function sanitizeNodeFields(value: unknown, managed: boolean): void {
  if (managed || !isRecord(value)) return
  if (Array.isArray(value.fills)) for (const paint of value.fills) sanitizePaintValueForUnmanaged(paint, false)
  if (Array.isArray(value.strokes)) for (const stroke of value.strokes) sanitizeStrokeValueForUnmanaged(stroke, false)
  if (Array.isArray(value.effects)) for (const effect of value.effects) sanitizeEffectValueForUnmanaged(effect, false)
  sanitizeTextRuns(value.textRuns, false)
  sanitizeLayoutGrid(value.layoutGrid, false)
  if (Array.isArray(value.layoutGrids)) for (const grid of value.layoutGrids) sanitizeLayoutGrid(grid, false)
}

/** Convert invalid wide-gamut colors on a node and its instance overrides to
 * bounded sRGB so pasting into an unmanaged document remains admissible. */
export function sanitizeNodeForUnmanaged(node: unknown, managed: boolean): void {
  if (managed || !isRecord(node)) return
  sanitizeNodeFields(node, false)
  if (isRecord(node.instance) && isRecord(node.instance.overrides)) {
    for (const override of Object.values(node.instance.overrides)) sanitizeNodeFields(override, false)
  }
}

export function sanitizeDesignSystemForUnmanaged(system: unknown, managed: boolean): void {
  if (managed || !isRecord(system)) return
  if (isRecord(system.variables)) {
    for (const variable of Object.values(system.variables)) {
      if (!isRecord(variable) || variable.kind !== 'color' || !isRecord(variable.values)) continue
      for (const mode of Object.keys(variable.values)) {
        const value = variable.values[mode]
        if (typeof value === 'string') variable.values[mode] = downgradeColorForDocument(value, false)
      }
    }
  }
  if (isRecord(system.collections)) {
    for (const collection of Object.values(system.collections)) {
      if (!isRecord(collection) || !isRecord(collection.overrides)) continue
      for (const modes of Object.values(collection.overrides)) {
        if (!isRecord(modes)) continue
        for (const mode of Object.keys(modes)) {
          const value = modes[mode]
          if (typeof value === 'string') modes[mode] = downgradeColorForDocument(value, false)
        }
      }
    }
  }
  if (isRecord(system.styles)) {
    for (const style of Object.values(system.styles)) {
      if (!isRecord(style)) continue
      if (style.kind === 'paint') {
        if (Array.isArray(style.value)) for (const paint of style.value) sanitizePaintValueForUnmanaged(paint, false)
        if (Array.isArray(style.strokes)) for (const stroke of style.strokes) sanitizeStrokeValueForUnmanaged(stroke, false)
        if (Array.isArray(style.effects)) for (const effect of style.effects) sanitizeEffectValueForUnmanaged(effect, false)
      } else if (style.kind === 'effect') {
        if (Array.isArray(style.value)) for (const effect of style.value) sanitizeEffectValueForUnmanaged(effect, false)
      } else if (style.kind === 'text') {
        if (isRecord(style.value)) colorField(style.value, 'color', false)
      } else if (style.kind === 'grid') {
        if (Array.isArray(style.value)) for (const grid of style.value) sanitizeLayoutGrid(grid, false)
      }
    }
  }
  if (Array.isArray(system.annotationCategories)) {
    for (const category of system.annotationCategories) if (isRecord(category)) colorField(category, 'color', false)
  }
}

/** Sanitize every authored color field a paste can introduce into a document
 * that has no color-management profile. */
export function sanitizeDocumentColorsForUnmanaged(doc: DesignDocument, managed: boolean): void {
  if (managed) return
  if (isRecord(doc.nodes)) for (const node of Object.values(doc.nodes)) sanitizeNodeForUnmanaged(node, false)
  if (Array.isArray(doc.pages)) for (const page of doc.pages) if (isRecord(page)) colorField(page, 'background', false)
  sanitizeDesignSystemForUnmanaged(doc.designSystem, false)
  if (Array.isArray(doc.reviews)) {
    for (const review of doc.reviews) {
      if (!isRecord(review) || !isRecord(review.category)) continue
      colorField(review.category, 'color', false)
    }
  }
  if (Array.isArray(doc.animations)) {
    for (const clip of doc.animations) {
      if (!isRecord(clip) || !Array.isArray(clip.tracks)) continue
      for (const track of clip.tracks) {
        if (!isRecord(track)) continue
        if (Array.isArray(track.keyframes)) {
          for (const keyframe of track.keyframes) if (isRecord(keyframe)) sanitizeNodeFields(keyframe.value, false)
        }
        if (Array.isArray(track.authoredKeyframes)) {
          for (const keyframe of track.authoredKeyframes) if (isRecord(keyframe)) sanitizeNodeFields(keyframe.value, false)
        }
        if (isRecord(track.properties)) {
          if (Array.isArray(track.properties.fills)) {
            for (const kf of track.properties.fills) {
              if (isRecord(kf) && Array.isArray(kf.value)) {
                for (const paint of kf.value) sanitizePaintValueForUnmanaged(paint, false)
              }
            }
          }
          if (Array.isArray(track.properties.strokes)) {
            for (const kf of track.properties.strokes) {
              if (isRecord(kf) && Array.isArray(kf.value)) {
                for (const stroke of kf.value) sanitizeStrokeValueForUnmanaged(stroke, false)
              }
            }
          }
          if (Array.isArray(track.properties.effects)) {
            for (const kf of track.properties.effects) {
              if (isRecord(kf) && Array.isArray(kf.value)) {
                for (const effect of kf.value) sanitizeEffectValueForUnmanaged(effect, false)
              }
            }
          }
        }
      }
    }
  }
}
