import { useSyncExternalStore } from 'react'
import * as kernelWasm from './generated/design-kernel/design_kernel'
import { getNumberFormat } from './intl-text'

export type RulerUnit = 'px' | 'pt' | 'pc' | 'mm' | 'cm' | 'in'
export type DevUnit = 'px' | 'rem' | 'pt' | 'dp'

export const RULER_UNITS: readonly RulerUnit[] = ['px', 'pt', 'pc', 'mm', 'cm', 'in']
export const DEV_UNITS: readonly DevUnit[] = ['px', 'rem', 'pt', 'dp']

const RULER_STORAGE_KEY = 'futureox.design.ruler-unit'
const DEV_STORAGE_KEY = 'futureox.design.dev-unit'

/** Fallback 96-DPI factors identical to `design-geometry/src/ruler_units.rs`
 * for unit tests running before WASM initialization. */
const FALLBACK_PX_PER_UNIT: Record<RulerUnit, number> = {
  px: 1,
  pt: 96 / 72,
  pc: 96 / 6,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96,
}

type WasmRulerBindings = {
  ruler_unit_px_per_unit?: (unit: string) => number
  convert_ruler_unit_js?: (value: number, from: string, to: string) => number
}

function wasmBindings(): WasmRulerBindings {
  return kernelWasm as unknown as WasmRulerBindings
}

export function isRulerUnit(value: unknown): value is RulerUnit {
  return typeof value === 'string' && (RULER_UNITS as readonly string[]).includes(value)
}

export function isDevUnit(value: unknown): value is DevUnit {
  return typeof value === 'string' && (DEV_UNITS as readonly string[]).includes(value)
}

const pxPerUnitCache = new Map<RulerUnit, number>()

export function rulerPxPerUnit(unit: RulerUnit): number {
  const cached = pxPerUnitCache.get(unit)
  if (cached !== undefined) return cached
  let factor = FALLBACK_PX_PER_UNIT[unit]
  const fn = wasmBindings().ruler_unit_px_per_unit
  if (typeof fn === 'function') {
    try {
      const value = fn(unit)
      if (Number.isFinite(value) && value > 0) factor = value
    } catch {
      // WASM not initialized yet; fall back to exact 96-DPI constants.
    }
  }
  pxPerUnitCache.set(unit, factor)
  return factor
}

// The kernel's conversion is exactly `value * factor` / `px / factor` with
// these f64 constants, so cached pure-JS arithmetic stays bit-identical while
// avoiding per-tick Wasm boundary calls during camera updates.
export function rulerUnitToPx(value: number, unit: RulerUnit): number {
  return unit === 'px' ? value : value * rulerPxPerUnit(unit)
}

export function pxToRulerUnit(px: number, unit: RulerUnit): number {
  return unit === 'px' ? px : px / rulerPxPerUnit(unit)
}

/** Dev Mode inspector and logical mobile units: `pt`/`dp` mirror iOS/Android
 * points 1:1. Physical CSS length output uses `convertCssLength` instead. */
export function convertDevLength(px: number, unit: DevUnit, rootFontSize = 16): number {
  if (!Number.isFinite(px)) return 0
  if (unit === 'px' || unit === 'dp' || unit === 'pt') return px
  if (unit === 'rem') return px / rootFontSize
  return pxToRulerUnit(px, 'pt')
}

/** Physical CSS units: 1pt = 1/72in and 1px = 1/96in, so 96px = 72pt. */
export function convertCssLength(px: number, unit: DevUnit, rootFontSize = 16): number {
  if (!Number.isFinite(px)) return 0
  if (unit === 'pt') return pxToRulerUnit(px, 'pt')
  return convertDevLength(px, unit, rootFontSize)
}

const DEV_NUMBER_OPTIONS: Intl.NumberFormatOptions = Object.freeze({ maximumFractionDigits: 3 })
export function formatDevNumber(value: number, locale = 'en'): string {
  if (!Number.isFinite(value)) return '0'
  return getNumberFormat(locale, DEV_NUMBER_OPTIONS).format(value)
}

export function formatDevCssLength(px: number, unit: DevUnit, rootFontSize = 16): string {
  const converted = convertCssLength(px, unit, rootFontSize)
  const rounded = Math.round(converted * 1000) / 1000
  return `${Object.is(rounded, -0) ? 0 : rounded}${unit}`
}

function createUnitPreference<T extends string>(storageKey: string, fallback: T, valid: (v: unknown) => v is T) {
  const readStored = (): T => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null
      return valid(raw) ? raw : fallback
    } catch { return fallback }
  }
  let current = readStored()
  const listeners = new Set<() => void>()
  let eventWindow: Window | undefined
  const emit = () => { for (const listener of listeners) listener() }
  const external = (event: StorageEvent) => {
    if (event.key !== storageKey && event.key !== null) return
    if (event.storageArea) {
      try { if (event.storageArea !== localStorage) return } catch { return }
    }
    const next = readStored()
    if (next === current) return
    current = next
    emit()
  }
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      if (listeners.size === 1 && typeof window !== 'undefined') {
        eventWindow = window
        eventWindow.addEventListener('storage', external)
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          eventWindow?.removeEventListener('storage', external)
          eventWindow = undefined
        }
      }
    },
    set: (next: T) => {
      if (!valid(next) || next === current) return
      current = next
      try { if (typeof localStorage !== 'undefined') localStorage.setItem(storageKey, next) } catch { emit(); return }
      emit()
    },
    reset: () => {
      current = fallback
      try { if (typeof localStorage !== 'undefined') localStorage.removeItem(storageKey) } catch { emit(); return }
      emit()
    },
  }
}

export const rulerUnitPreference = createUnitPreference<RulerUnit>(RULER_STORAGE_KEY, 'px', isRulerUnit)
export const devUnitPreference = createUnitPreference<DevUnit>(DEV_STORAGE_KEY, 'px', isDevUnit)

export function useRulerUnit(): RulerUnit {
  return useSyncExternalStore(rulerUnitPreference.subscribe, rulerUnitPreference.getSnapshot, () => 'px')
}

export function useDevUnit(): DevUnit {
  return useSyncExternalStore(devUnitPreference.subscribe, devUnitPreference.getSnapshot, () => 'px')
}
