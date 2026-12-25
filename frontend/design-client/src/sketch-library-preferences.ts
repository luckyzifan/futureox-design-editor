import { useSyncExternalStore } from 'react'

export const SKETCH_LIBRARY_PREFERENCES_KEY = 'forma.sketch-library-preferences.v1'

export type SketchLibraryPreferences = {
  autoUpdate: boolean
  enabledOnly: boolean
}

const DEFAULTS: SketchLibraryPreferences = Object.freeze({ autoUpdate: true, enabledOnly: false })
const listeners = new Set<() => void>()
let cachedRaw: string | undefined
let cachedValue: SketchLibraryPreferences = DEFAULTS

function storage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}

export function readSketchLibraryPreferences(): SketchLibraryPreferences {
  const target = storage()
  let raw: string | null = null
  try { raw = target ? target.getItem(SKETCH_LIBRARY_PREFERENCES_KEY) : null } catch { raw = null }
  const marker = raw ?? ''
  if (marker === cachedRaw) return cachedValue
  cachedRaw = marker
  if (!raw) { cachedValue = DEFAULTS; return cachedValue }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { cachedValue = DEFAULTS; return cachedValue }
    const value = parsed as Partial<SketchLibraryPreferences>
    cachedValue = Object.freeze({
      autoUpdate: value.autoUpdate !== false,
      enabledOnly: value.enabledOnly === true,
    })
  } catch {
    cachedValue = DEFAULTS
  }
  return cachedValue
}

export function writeSketchLibraryPreferences(patch: Partial<SketchLibraryPreferences>): SketchLibraryPreferences {
  const next = { ...readSketchLibraryPreferences(), ...patch }
  const target = storage()
  try { target?.setItem(SKETCH_LIBRARY_PREFERENCES_KEY, JSON.stringify(next)) } catch (error) { void error }
  cachedRaw = undefined
  const snapshot = readSketchLibraryPreferences()
  for (const listener of [...listeners]) listener()
  return snapshot
}

export function subscribeSketchLibraryPreferences(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useSketchLibraryPreferences() {
  return useSyncExternalStore(subscribeSketchLibraryPreferences, readSketchLibraryPreferences, () => DEFAULTS)
}
