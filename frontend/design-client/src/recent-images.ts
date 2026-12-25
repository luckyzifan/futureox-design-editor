import { useSyncExternalStore } from 'react'

export const RECENT_IMAGES_KEY = 'forma.recent-image-fills.v1'
const MAX_RECENT_IMAGES = 8
const MAX_IMAGE_URI = 4 * 1024 * 1024

type RecentImage = { uri: string; name: string }

function sanitize(input: unknown): readonly RecentImage[] {
  if (!Array.isArray(input)) return Object.freeze([])
  const out: RecentImage[] = []
  const seen = new Set<string>()
  for (const entry of input) {
    if (!entry || typeof entry !== 'object') continue
    const uri = typeof (entry as { uri?: unknown }).uri === 'string' ? (entry as { uri: string }).uri : ''
    const name = typeof (entry as { name?: unknown }).name === 'string' ? (entry as { name: string }).name.slice(0, 120) : ''
    if (!/^data:image\//i.test(uri) || uri.length > MAX_IMAGE_URI || seen.has(uri)) continue
    seen.add(uri)
    out.push({ uri, name })
    if (out.length >= MAX_RECENT_IMAGES) break
  }
  return Object.freeze(out)
}

function createRecentImagesStore() {
  let snapshot: readonly RecentImage[] = Object.freeze([])
  let initialized = false
  const listeners = new Set<() => void>()
  const emit = () => { for (const listener of listeners) listener() }
  const read = () => {
    initialized = true
    try {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(RECENT_IMAGES_KEY)
      snapshot = raw ? sanitize(JSON.parse(raw)) : Object.freeze([])
    } catch (error) { void error; snapshot = Object.freeze([]) }
  }
  return {
    getSnapshot: (): readonly RecentImage[] => {
      if (!initialized) read()
      return snapshot
    },
    record(uri: string, name = ''): boolean {
      if (!/^data:image\//i.test(uri) || uri.length > MAX_IMAGE_URI) return false
      const current = this.getSnapshot()
      if (current[0]?.uri === uri) return true
      const next = Object.freeze([
        { uri, name: name.slice(0, 120) },
        ...current.filter(entry => entry.uri !== uri),
      ].slice(0, MAX_RECENT_IMAGES))
      snapshot = next
      try { if (typeof localStorage !== 'undefined') localStorage.setItem(RECENT_IMAGES_KEY, JSON.stringify(next)) } catch (error) { void error }
      emit()
      return true
    },
    subscribe(listener: () => void) {
      if (!initialized) read()
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export const recentImagesStore = createRecentImagesStore()
const EMPTY: readonly RecentImage[] = Object.freeze([])
export function useRecentImages(): readonly RecentImage[] {
  return useSyncExternalStore(recentImagesStore.subscribe, recentImagesStore.getSnapshot, () => EMPTY)
}
