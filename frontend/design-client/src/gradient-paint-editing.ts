import type { Paint } from './model'
import { rememberedGradientInterpolation } from './gradient-presets'

/** Sketch classic gradients switch to straight sRGB whenever any stop carries
 * alpha; perceptual interpolation would otherwise blend semi-transparent stops
 * differently from the authored classic ramp. */
export function sketchClassicInterpolation(stops: Paint['stops']): 'rgb' | undefined {
  const alpha = (value: string) => Number(value.match(/\/\s*([^)]*)\)$/)?.[1] ?? 1)
  return stops.some(stop => alpha(stop.color) !== alpha(stops[0].color)) ? 'rgb' : undefined
}

/** Shared stop write for the inline Inspector and the gradient popover so both
 * keep `paint.color` and the Sketch alpha interpolation rule in lockstep. */
export function applyGradientStops(paint: Paint, stops: Paint['stops'], sketch: boolean): Paint {
  const colorInterpolation = sketch && (!paint.colorInterpolation || paint.colorInterpolation === 'rgb')
    ? sketchClassicInterpolation(stops)
    : paint.colorInterpolation
  return { ...paint, stops, color: stops[0]?.color ?? paint.color, colorInterpolation }
}

/** New gradients inherit the interpolation mode last chosen by the user. */
export function rememberNewGradientInterpolation(paint: Paint): Paint {
  const remembered = rememberedGradientInterpolation()
  if (remembered === 'oklab' || remembered === 'oklch') return { ...paint, colorInterpolation: remembered }
  return paint
}

/** Flip stop offsets across the gradient (0↔1) and report where the selected
 * stop landed in the sorted result so selection stays attached to its color. */
export function flipGradientStops(
  stops: Paint['stops'],
  selectedIndex?: number,
): { stops: Paint['stops']; selectedIndex: number | undefined } {
  const ordered = stops
    .map((stop, index) => ({ stop, index }))
    .sort((a, b) => a.stop.offset - b.stop.offset)
  const flipped = ordered
    .map(({ stop, index }) => ({
      stop: { ...stop, offset: Math.max(0, Math.min(1, Number((1 - stop.offset).toFixed(6)))) },
      index,
    }))
    .reverse()
    .sort((a, b) => a.stop.offset - b.stop.offset)
  return {
    stops: flipped.map(entry => entry.stop),
    selectedIndex: selectedIndex === undefined
      ? undefined
      : Math.max(0, flipped.findIndex(entry => entry.index === selectedIndex)),
  }
}
