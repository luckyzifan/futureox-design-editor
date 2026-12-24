import { useSyncExternalStore } from 'react'

/** Host-owned Sketch layer preferences. They come from the local settings
 * store only, never from document content or a caller-supplied policy. */
export const SKETCH_LAYER_PREFERENCE_KEY = 'forma.sketch-layer-preferences.v1'

export type SketchDistributionPolicy = 'ask' | 'subpixels' | 'pixels'
export type SketchFlattenScale = 1 | 2 | 3
export type SketchLayerPreferences = Readonly<{
  /** Settings > Layers > Pixel Fitting > When Distributing. */
  distributionPolicy: SketchDistributionPolicy
  /** Settings > Layers > Flatten Bitmaps, in multiples of 1x. */
  flattenBitmapScale: SketchFlattenScale
  /** Settings > Layers > Duplicating > Offset duplicated layers. */
  duplicateOffset: boolean
  /** Settings > Layers > Duplicating > Rename duplicated layers. */
  renameDuplicates: boolean
  /** Settings > Layers > New Text Styles > Include color. */
  newTextStyleIncludeColor: boolean
  /** Settings > Layers > New Text Styles > Include alignment. */
  newTextStyleIncludeAlignment: boolean
  /** Settings > Layers > New Layer Styles > Include corners. */
  newLayerStyleIncludeCorners: boolean
  /** Settings > Layers > Importing > Scale down images to fit inside frames. */
  importImageScaleToFit: boolean
  /** Settings > Layers > Importing > Import PDFs as vector paths. */
  importPdfAsVector: boolean
  /** Settings > Layers > Drawing > Hold Shift to lock proportions. */
  lockProportionsWithShift: boolean
  /** Settings > Layers > Editing Shapes > Click endpoints to close an open path. */
  closePathOnEndpoints: boolean
}>

export const DEFAULT_SKETCH_LAYER_PREFERENCES: SketchLayerPreferences = Object.freeze({
  distributionPolicy: 'ask',
  flattenBitmapScale: 2,
  duplicateOffset: false,
  renameDuplicates: true,
  newTextStyleIncludeColor: false,
  newTextStyleIncludeAlignment: false,
  newLayerStyleIncludeCorners: true,
  importImageScaleToFit: false,
  importPdfAsVector: true,
  lockProportionsWithShift: true,
  closePathOnEndpoints: true,
})

const DISTRIBUTION_POLICIES: readonly SketchDistributionPolicy[] = ['ask', 'subpixels', 'pixels']
const FLATTEN_SCALES: readonly SketchFlattenScale[] = [1, 2, 3]

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>

const BOOLEAN_FIELDS = ['duplicateOffset', 'renameDuplicates', 'newTextStyleIncludeColor', 'newTextStyleIncludeAlignment',
  'newLayerStyleIncludeCorners', 'importImageScaleToFit', 'importPdfAsVector', 'lockProportionsWithShift', 'closePathOnEndpoints'] as const
const equal = (a: SketchLayerPreferences, b: SketchLayerPreferences) =>
  a.distributionPolicy === b.distributionPolicy && a.flattenBitmapScale === b.flattenBitmapScale &&
  BOOLEAN_FIELDS.every(key => a[key] === b[key])

export function createSketchLayerPreference(storage: () => PreferenceStorage | undefined) {
  let initialized = false
  let snapshot: SketchLayerPreferences = DEFAULT_SKETCH_LAYER_PREFERENCES
  let persistence: 'available' | 'session-only' = 'available'
  const listeners = new Set<() => void>()
  let eventWindow: Window | undefined
  const changed = () => listeners.forEach(listener => listener())
  function read() {
    initialized = true
    let raw: string | null
    try {
      const target = storage()
      if (!target) { persistence = 'session-only'; return }
      raw = target.getItem(SKETCH_LAYER_PREFERENCE_KEY)
      persistence = 'available'
    } catch { persistence = 'session-only'; return }
    let parsed: unknown
    try { parsed = raw === null ? null : JSON.parse(raw) } catch { parsed = null }
    const next = { ...DEFAULT_SKETCH_LAYER_PREFERENCES }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      const policy = record.distributionPolicy
      if (typeof policy === 'string' && DISTRIBUTION_POLICIES.includes(policy as SketchDistributionPolicy))
        next.distributionPolicy = policy as SketchDistributionPolicy
      const scale = record.flattenBitmapScale
      if (typeof scale === 'number' && FLATTEN_SCALES.includes(scale as SketchFlattenScale))
        next.flattenBitmapScale = scale as SketchFlattenScale
      for (const key of BOOLEAN_FIELDS) if (typeof record[key] === 'boolean') next[key] = record[key]
    }
    if (!equal(snapshot, next)) snapshot = Object.freeze(next)
  }
  const external = (event: StorageEvent) => {
    if (event.key !== SKETCH_LAYER_PREFERENCE_KEY && event.key !== null) return
    if (event.storageArea) {
      try { if (event.storageArea !== storage()) return } catch { return }
    }
    read(); changed()
  }
  const getSnapshot = () => { if (!initialized) read(); return snapshot }
  return {
    getSnapshot,
    getPersistenceSnapshot: () => { if (!initialized) read(); return persistence },
    /** Invalid patches are rejected atomically; failed writes keep a usable session value. */
    set(patch: Partial<SketchLayerPreferences>) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
        Object.entries(patch).some(([key, value]) =>
          key === 'distributionPolicy'
            ? !DISTRIBUTION_POLICIES.includes(value as SketchDistributionPolicy)
            : key === 'flattenBitmapScale'
              ? !FLATTEN_SCALES.includes(value as SketchFlattenScale)
              : (BOOLEAN_FIELDS as readonly string[]).includes(key)
                ? typeof value !== 'boolean'
                : true)) return false
      const next = { ...getSnapshot(), ...patch }
      if (!equal(snapshot, next)) snapshot = Object.freeze(next)
      let persisted = false
      try {
        const target = storage()
        target?.setItem(SKETCH_LAYER_PREFERENCE_KEY, JSON.stringify(snapshot))
        persisted = !!target
      } catch { /* Storage denial/quota must never discard the active preference. */ }
      persistence = persisted ? 'available' : 'session-only'
      changed()
      return persisted
    },
    reset() { return this.set(DEFAULT_SKETCH_LAYER_PREFERENCES) },
    subscribe(listener: () => void) {
      getSnapshot()
      listeners.add(listener)
      if (listeners.size === 1 && typeof window !== 'undefined') {
        eventWindow = window
        eventWindow.addEventListener('storage', external)
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) { eventWindow?.removeEventListener('storage', external); eventWindow = undefined }
      }
    },
  }
}

export const sketchLayerPreference = createSketchLayerPreference(
  () => typeof localStorage === 'undefined' ? undefined : localStorage,
)

export function useSketchLayerPreferences() {
  return useSyncExternalStore(sketchLayerPreference.subscribe, sketchLayerPreference.getSnapshot,
    () => DEFAULT_SKETCH_LAYER_PREFERENCES)
}