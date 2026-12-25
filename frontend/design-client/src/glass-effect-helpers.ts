import { GLASS_DEFAULT_TINT_OPACITY, effect, type DesignNode, type Effect } from './model'
import { combineColorAlpha, splitColorAlpha } from './color-picker-helpers'
import type { UiMode } from './interface-preference'

export const sketchDepthScale = 16
export const sketchDepthMax = 100
export const figmaDepthMax = 1000

export const clampNumber = (value: number, min: number, max: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min

/** Sketch stores depth as a 0..1 optical unit (16 document px); Figma stores
 * document px up to 1000. Clamp reads and writes to the active panel's range
 * so cross-mode documents never show or emit an overflowing value. */
export function glassDepthForDisplay(mode: UiMode, depth: number) {
  const scale = mode === 'sketch' ? 100 / sketchDepthScale : 1
  return clampNumber(depth * scale, 0, mode === 'sketch' ? sketchDepthMax : figmaDepthMax)
}

export function glassDepthForModel(mode: UiMode, shown: number) {
  const scale = mode === 'sketch' ? 100 / sketchDepthScale : 1
  return clampNumber(shown, 0, mode === 'sketch' ? sketchDepthMax : figmaDepthMax) / scale
}

/** Encode the editable tint alpha into the authored color string shared by
 * every backend; opaque and transparent tints stay explicit user choices. */
export function glassTintColor(color: string, alpha = GLASS_DEFAULT_TINT_OPACITY) {
  const clamped = clampNumber(alpha, 0, 1)
  return combineColorAlpha(color || '#ffffff', String(clamped * 100))
}

export function createGlassEffect(mode: UiMode): Effect {
  const preset = effect('glass')
  if (mode === 'sketch') {
    return {
      ...preset, radius: 0, amount: 0, opacity: 1, sketchBackdrop: true,
      glass: { ...(preset.glass ?? { depth: 16, refraction: 0.5, dispersion: 0, lightAngle: -45, lightIntensity: 0.5 }), dispersion: 0, material: 'clear' },
    }
  }
  return {
    ...preset, radius: 4, y: 4, opacity: 0.25,
    glass: { depth: 20, refraction: 0.8, dispersion: 0.5, lightAngle: -45, lightIntensity: 0.8 },
  }
}

/** Shared material switch (Clear drops the tint, Tinted authors the native
 * translucent tint, Custom starts untinted) used by the single-selection
 * panel and the Sketch multi-select glass card (#5838). */
export function applyGlassMaterial(fx: Effect, material: 'clear' | 'tinted' | 'custom') {
  if (!fx.glass) return
  fx.glass.material = material
  if (material === 'clear') {
    delete fx.glass.tintColor
  } else if (material === 'tinted' && !fx.glass.tintColor) {
    fx.glass.tintColor = glassTintColor(fx.color || '#ffffff')
  } else if (material === 'custom' && !fx.glass.tintColor) {
    fx.glass.tintColor = glassTintColor(splitColorAlpha(fx.color || '#ffffff').color, 0)
  }
}

/** The native actions make an opaque solid lens transmissive. The authored
 * fill stays in the layer and Undo restores it with the effect transaction. */
export function prepareGlassFill(node: DesignNode, mode: UiMode) {
  for (const fill of node.fills) {
    if (fill.kind !== 'solid' || !fill.visible || fill.opacity !== 1) continue
    if (mode === 'sketch') fill.visible = false
    else fill.opacity = 0.1
  }
}
