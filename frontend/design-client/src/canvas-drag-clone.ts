import type { DesignNode, Effect, Paint, Stroke } from './model'

/** Targeted shallow-clone helpers for interactive drag `pointermove` handlers.
 * Avoids `structuredClone` over unrelated image fills, effects, or strokes on
 * every 120Hz pointer sample while preserving immutable base arrays/records. */
export function cloneEffectsAt(effects: readonly Effect[], index: number): Effect[] {
  const next = effects.slice()
  const item = next[index]
  if (!item) return next
  const copy: Effect = { ...item }
  if (item.glass) copy.glass = { ...item.glass }
  if (item.gradientBlur) {
    copy.gradientBlur = {
      ...item.gradientBlur,
      start: [...item.gradientBlur.start],
      end: [...item.gradientBlur.end],
      ...(item.gradientBlur.sketch
        ? {
            sketch: {
              ...item.gradientBlur.sketch,
              stops: item.gradientBlur.sketch.stops.map(stop => ({ ...stop })),
            },
          }
        : {}),
    }
  }
  if (item.zoomBlur) {
    copy.zoomBlur = {
      ...item.zoomBlur,
      center: [...item.zoomBlur.center],
    }
  }
  next[index] = copy
  return next
}

function clonePaintForDrag(paint: Paint): Paint {
  const copy: Paint = { ...paint }
  if (paint.stops) copy.stops = paint.stops.map(stop => ({ ...stop }))
  if (paint.transform) copy.transform = [...paint.transform]
  if (paint.mesh) {
    copy.mesh = {
      ...paint.mesh,
      points: paint.mesh.points.map(pt => ({ ...pt })),
    }
  }
  return copy
}

export function cloneFillsAt(fills: readonly Paint[], index: number): Paint[] {
  const next = fills.slice()
  const item = next[index]
  if (item) next[index] = clonePaintForDrag(item)
  return next
}

export function cloneStrokesPaintAt(strokes: readonly Stroke[], index: number): Stroke[] {
  const next = strokes.slice()
  const item = next[index]
  if (item) next[index] = { ...item, paint: clonePaintForDrag(item.paint) }
  return next
}

export function cloneStrokeWidthProfileAt(strokes: readonly Stroke[], index: number): Stroke[] {
  const next = strokes.slice()
  const item = next[index]
  if (item) {
    next[index] = {
      ...item,
      ...(item.widthProfile ? { widthProfile: item.widthProfile.map(pt => ({ ...pt })) } : {}),
    }
  }
  return next
}
