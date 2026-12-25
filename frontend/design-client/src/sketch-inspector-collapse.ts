import { useSyncExternalStore } from 'react'

export const SKETCH_INSPECTOR_COLLAPSE_STORAGE_KEY = 'futureox.sketch.inspector.collapse.v1'

export const SKETCH_INSPECTOR_SECTIONS = [
  'fill',
  'stroke',
  'tints',
  'shadows',
  'innerShadows',
  'blur',
  'noiseTexture',
  'colorAdjust',
] as const

export type SketchInspectorSectionKey = (typeof SKETCH_INSPECTOR_SECTIONS)[number]
export type SketchInspectorCollapseMap = Readonly<Partial<Record<SketchInspectorSectionKey, boolean>>>

const VALID_SECTIONS = new Set<string>(SKETCH_INSPECTOR_SECTIONS)
const MAX_STORAGE_BYTES = 4096

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function normalizeCollapseMap(raw: unknown): SketchInspectorCollapseMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return Object.freeze({})
  const out: Partial<Record<SketchInspectorSectionKey, boolean>> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (VALID_SECTIONS.has(key) && typeof value === 'boolean') {
      out[key as SketchInspectorSectionKey] = value
    }
  }
  return Object.freeze(out)
}

export function createSketchInspectorCollapseStore(storage: () => StorageLike | undefined) {
  let initialized = false
  let snapshot: SketchInspectorCollapseMap = Object.freeze({})
  const listeners = new Set<() => void>()

  const notify = () => {
    for (const listener of [...listeners]) listener()
  }

  const read = () => {
    initialized = true
    try {
      const target = storage()
      const raw = target?.getItem(SKETCH_INSPECTOR_COLLAPSE_STORAGE_KEY)
      if (!raw || raw.length > MAX_STORAGE_BYTES) {
        snapshot = Object.freeze({})
        return
      }
      snapshot = normalizeCollapseMap(JSON.parse(raw))
    } catch (error) {
      void error
      snapshot = Object.freeze({})
    }
  }

  const write = (next: SketchInspectorCollapseMap) => {
    snapshot = Object.freeze({ ...next })
    try {
      const target = storage()
      if (target) {
        const serialized = JSON.stringify(snapshot)
        if (serialized.length <= MAX_STORAGE_BYTES) {
          target.setItem(SKETCH_INSPECTOR_COLLAPSE_STORAGE_KEY, serialized)
        }
      }
    } catch (error) {
      void error
    }
    notify()
  }

  const getSnapshot = (): SketchInspectorCollapseMap => {
    if (!initialized) read()
    return snapshot
  }

  return {
    getSnapshot,
    isOpen(section: SketchInspectorSectionKey, defaultOpen = true): boolean {
      const state = getSnapshot()
      return state[section] ?? defaultOpen
    },
    setOpen(section: SketchInspectorSectionKey, open: boolean): void {
      const current = getSnapshot()
      if (current[section] === open) return
      write({ ...current, [section]: open })
    },
    toggle(section: SketchInspectorSectionKey, defaultOpen = true): boolean {
      const next = !this.isOpen(section, defaultOpen)
      this.setOpen(section, next)
      return next
    },
    reset(): void {
      initialized = true
      snapshot = Object.freeze({})
      try {
        storage()?.removeItem(SKETCH_INSPECTOR_COLLAPSE_STORAGE_KEY)
      } catch (error) {
        void error
      }
      notify()
    },
    subscribe(listener: () => void) {
      getSnapshot()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export const sketchInspectorCollapseStore = createSketchInspectorCollapseStore(() =>
  typeof localStorage === 'undefined' ? undefined : localStorage,
)

const EMPTY_SNAPSHOT: SketchInspectorCollapseMap = Object.freeze({})

export function useSketchInspectorCollapseMap(): SketchInspectorCollapseMap {
  return useSyncExternalStore(
    sketchInspectorCollapseStore.subscribe,
    sketchInspectorCollapseStore.getSnapshot,
    () => EMPTY_SNAPSHOT,
  )
}

export function useSketchInspectorSectionOpen(
  section: SketchInspectorSectionKey,
  defaultOpen = true,
): readonly [boolean, () => void] {
  const map = useSketchInspectorCollapseMap()
  const open = map[section] ?? defaultOpen
  const toggle = () => {
    sketchInspectorCollapseStore.setOpen(section, !open)
  }
  return [open, toggle] as const
}
