import { useSyncExternalStore } from 'react'

export type SavingPreferences = Readonly<{
  autoSave: boolean
  autosaveIdleMs: number
  recoveryLimit: number
}>

export const SAVING_PREFERENCES_KEY = 'forma.saving-preferences.v1'
export const AUTOSAVE_INTERVAL_MIN_MS = 1000
export const AUTOSAVE_INTERVAL_MAX_MS = 60_000
export const RECOVERY_LIMIT_MIN = 1
export const RECOVERY_LIMIT_MAX = 64
export const DEFAULT_SAVING_PREFERENCES: SavingPreferences = Object.freeze({
  autoSave: true,
  autosaveIdleMs: 3000,
  recoveryLimit: 16,
})

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function normalizeSavingPreferences(value: unknown): SavingPreferences {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return Object.freeze({
    autoSave: raw.autoSave !== false,
    autosaveIdleMs: clampInt(raw.autosaveIdleMs, AUTOSAVE_INTERVAL_MIN_MS, AUTOSAVE_INTERVAL_MAX_MS, DEFAULT_SAVING_PREFERENCES.autosaveIdleMs),
    recoveryLimit: clampInt(raw.recoveryLimit, RECOVERY_LIMIT_MIN, RECOVERY_LIMIT_MAX, DEFAULT_SAVING_PREFERENCES.recoveryLimit),
  })
}

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>

export function createSavingPreference(storage: () => PreferenceStorage | undefined) {
  let initialized = false
  let snapshot: SavingPreferences = DEFAULT_SAVING_PREFERENCES
  let persistence: 'available' | 'session-only' = 'available'
  const listeners = new Set<() => void>()
  let eventWindow: Window | undefined
  const changed = () => { for (const listener of listeners) listener() }
  const read = () => {
    initialized = true
    let raw: string | null
    try {
      const target = storage()
      persistence = target ? 'available' : 'session-only'
      if (!target) return
      raw = target.getItem(SAVING_PREFERENCES_KEY)
    } catch {
      persistence = 'session-only'
      return
    }
    let parsed: unknown
    try { parsed = raw ? JSON.parse(raw) : null } catch { parsed = null }
    const next = normalizeSavingPreferences(parsed)
    if (next.autoSave !== snapshot.autoSave || next.autosaveIdleMs !== snapshot.autosaveIdleMs || next.recoveryLimit !== snapshot.recoveryLimit) snapshot = next
  }
  const getSnapshot = () => { if (!initialized) read(); return snapshot }
  const external = (event: StorageEvent) => {
    if (event.key !== SAVING_PREFERENCES_KEY && event.key !== null) return
    if (event.storageArea) { try { if (event.storageArea !== storage()) return } catch { return } }
    read(); changed()
  }
  return {
    getSnapshot,
    getPersistenceSnapshot: () => { getSnapshot(); return persistence },
    set(patch: Partial<SavingPreferences>) {
      const next = normalizeSavingPreferences({ ...getSnapshot(), ...patch })
      if (next.autoSave !== snapshot.autoSave || next.autosaveIdleMs !== snapshot.autosaveIdleMs || next.recoveryLimit !== snapshot.recoveryLimit) snapshot = next
      let persisted = false
      try {
        const target = storage()
        target?.setItem(SAVING_PREFERENCES_KEY, JSON.stringify(snapshot))
        persisted = !!target
      } catch { persistence = 'session-only' }
      persistence = persisted ? 'available' : 'session-only'
      changed()
      return persisted
    },
    reset() { return this.set(DEFAULT_SAVING_PREFERENCES) },
    subscribe(listener: () => void) {
      getSnapshot()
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
  }
}

export const savingPreference = createSavingPreference(() => typeof localStorage === 'undefined' ? undefined : localStorage)
export function useSavingPreferences() {
  return useSyncExternalStore(savingPreference.subscribe, savingPreference.getSnapshot, () => DEFAULT_SAVING_PREFERENCES)
}
export function useSavingPersistence() {
  return useSyncExternalStore(savingPreference.subscribe, savingPreference.getPersistenceSnapshot, () => 'available' as const)
}
export function currentAutosaveIdleMs() { return savingPreference.getSnapshot().autosaveIdleMs }
export function currentAutoSaveEnabled() { return savingPreference.getSnapshot().autoSave }
