import { useSyncExternalStore } from 'react'
import { validColor } from './color'

export const RECENT_COLORS_KEY = 'forma.recent-colors.v1'
const MAX_RECENT_COLORS = 16

function normalizeRecentKey(value: string): string {
  const trimmed = value.trim()
  return /^#[0-9a-f]{6}$/i.test(trimmed) ? trimmed.toLowerCase() : trimmed
}

function formatRecentValue(value: string): string {
  const trimmed = value.trim()
  return /^#[0-9a-f]{6}$/i.test(trimmed) ? trimmed.toUpperCase() : trimmed
}

function sanitizeRecentColors(input: unknown): readonly string[] {
  if (!Array.isArray(input)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of input) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 96 || !validColor(trimmed, true)) continue
    const key = normalizeRecentKey(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(formatRecentValue(trimmed))
    if (out.length >= MAX_RECENT_COLORS) break
  }
  return Object.freeze(out)
}

export function createRecentColorsStore(storage: () => Pick<Storage, 'getItem' | 'setItem'> | undefined) {
  let snapshot: readonly string[] = Object.freeze([])
  let initialized = false
  const listeners = new Set<() => void>()
  const emit = () => { for (const listener of listeners) listener() }
  const read = () => {
    initialized = true
    try {
      const raw = storage()?.getItem(RECENT_COLORS_KEY)
      snapshot = raw ? sanitizeRecentColors(JSON.parse(raw)) : Object.freeze([])
    } catch {
      snapshot = Object.freeze([])
    }
  }
  const external = (event: StorageEvent) => {
    if (event.key === RECENT_COLORS_KEY || event.key === null) {
      read()
      emit()
    }
  }
  return {
    getSnapshot: (): readonly string[] => {
      if (!initialized) read()
      return snapshot
    },
    record(color: string): boolean {
      const trimmed = color.trim()
      if (!trimmed || trimmed.length > 96 || !validColor(trimmed, true)) return false
      const current = this.getSnapshot()
      const key = normalizeRecentKey(trimmed)
      const formatted = formatRecentValue(trimmed)
      if (current[0] && normalizeRecentKey(current[0]) === key) return true
      const next = Object.freeze([
        formatted,
        ...current.filter(item => normalizeRecentKey(item) !== key),
      ].slice(0, MAX_RECENT_COLORS))
      snapshot = next
      let persisted = false
      try {
        const target = storage()
        if (target) {
          target.setItem(RECENT_COLORS_KEY, JSON.stringify(next))
          persisted = true
        }
      } catch { /* Keep recent swatches in session memory when storage is unavailable. */ }
      emit()
      return persisted
    },
    clear(): boolean {
      snapshot = Object.freeze([])
      initialized = true
      let persisted = false
      try {
        const target = storage()
        if (target) {
          target.setItem(RECENT_COLORS_KEY, '[]')
          persisted = true
        }
      } catch { /* Ignore storage errors on clear. */ }
      emit()
      return persisted
    },
    subscribe(listener: () => void) {
      if (!initialized) read()
      listeners.add(listener)
      if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', external)
      return () => {
        listeners.delete(listener)
        if (!listeners.size && typeof window !== 'undefined') window.removeEventListener('storage', external)
      }
    },
  }
}

export const recentColorsStore = createRecentColorsStore(() => typeof localStorage === 'undefined' ? undefined : localStorage)
const EMPTY_RECENT: readonly string[] = Object.freeze([])
export function useRecentColors(): readonly string[] {
  return useSyncExternalStore(recentColorsStore.subscribe, recentColorsStore.getSnapshot, () => EMPTY_RECENT)
}
