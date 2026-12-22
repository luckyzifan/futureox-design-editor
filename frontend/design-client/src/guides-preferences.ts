import { recordLocalError } from './local-diagnostics'
import { useSyncExternalStore } from 'react'
import { desktopBridge } from './desktop'
import type { Editor } from './engine'

export const GUIDES_LOCKED_KEY = 'forma.guides-locked.v1'
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>

export function createGuidesLockedPreference(storage: () => PreferenceStorage | undefined) {
  let initialized = false
  let locked = false
  const listeners = new Set<() => void>()
  let eventWindow: Window | undefined

  const notify = () => {
    for (const listener of [...listeners]) listener()
  }

  const syncDesktop = (next: boolean) => {
    void desktopBridge()?.setGuidesLocked?.(next).catch(error => { recordLocalError('desktop', error) })
  }

  const read = () => {
    initialized = true
    let raw: string | null = null
    try {
      const target = storage()
      raw = target ? target.getItem(GUIDES_LOCKED_KEY) : null
    } catch {
      return
    }
    const next = raw === 'true'
    if (next !== locked) locked = next
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== GUIDES_LOCKED_KEY && event.key !== null) return
    if (event.storageArea) {
      try { if (event.storageArea !== storage()) return } catch { return }
    }
    read()
    syncDesktop(locked)
    notify()
  }

  const getSnapshot = () => {
    if (!initialized) read()
    return locked
  }

  return {
    getSnapshot,
    set(next: boolean) {
      if (typeof next !== 'boolean') return false
      const changed = getSnapshot() !== next
      locked = next
      let persisted = false
      try {
        const target = storage()
        target?.setItem(GUIDES_LOCKED_KEY, String(next))
        persisted = !!target
      } catch {
        // Storage unavailable: retain session value cleanly.
      }
      if (changed) syncDesktop(next)
      notify()
      return persisted
    },
    toggle() {
      const next = !getSnapshot()
      this.set(next)
      return next
    },
    reset() {
      return this.set(false)
    },
    subscribe(listener: () => void) {
      getSnapshot()
      listeners.add(listener)
      if (listeners.size === 1 && typeof window !== 'undefined') {
        eventWindow = window
        eventWindow.addEventListener('storage', onStorage)
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          eventWindow?.removeEventListener('storage', onStorage)
          eventWindow = undefined
        }
      }
    },
  }
}

export const guidesLockedPreference = createGuidesLockedPreference(() =>
  typeof localStorage === 'undefined' ? undefined : localStorage,
)

export function useGuidesLocked(): boolean {
  return useSyncExternalStore(
    guidesLockedPreference.subscribe,
    guidesLockedPreference.getSnapshot,
    () => false,
  )
}

export type RulerOrigin = Readonly<{ x: number; y: number }>
const ZERO_ORIGIN: RulerOrigin = Object.freeze({ x: 0, y: 0 })

type RulerOriginSlot = {
  origin: RulerOrigin
  session: number
  listeners: Set<() => void>
}

const originSlots = new WeakMap<Editor, RulerOriginSlot>()

function slotFor(editor: Editor): RulerOriginSlot {
  let slot = originSlots.get(editor)
  if (!slot) {
    slot = { origin: ZERO_ORIGIN, session: editor.sessionGeneration, listeners: new Set() }
    originSlots.set(editor, slot)
  } else if (slot.session !== editor.sessionGeneration) {
    slot.session = editor.sessionGeneration
    slot.origin = ZERO_ORIGIN
  }
  return slot
}

export function getRulerOrigin(editor: Editor): RulerOrigin {
  return slotFor(editor).origin
}

export function setRulerOrigin(editor: Editor, next: { x: number; y: number }): void {
  if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) return
  const clampedX = Math.max(-1e7, Math.min(1e7, next.x))
  const clampedY = Math.max(-1e7, Math.min(1e7, next.y))
  const slot = slotFor(editor)
  if (slot.origin.x === clampedX && slot.origin.y === clampedY) return
  slot.origin = clampedX === 0 && clampedY === 0 ? ZERO_ORIGIN : Object.freeze({ x: clampedX, y: clampedY })
  for (const listener of [...slot.listeners]) listener()
}

export function resetRulerOrigin(editor: Editor): boolean {
  const current = getRulerOrigin(editor)
  if (current.x === 0 && current.y === 0) return false
  setRulerOrigin(editor, ZERO_ORIGIN)
  return true
}

export function subscribeRulerOrigin(editor: Editor, listener: () => void): () => void {
  const slot = slotFor(editor)
  slot.listeners.add(listener)
  return () => {
    slot.listeners.delete(listener)
  }
}

export function useRulerOrigin(editor: Editor): RulerOrigin {
  return useSyncExternalStore(
    listener => subscribeRulerOrigin(editor, listener),
    () => getRulerOrigin(editor),
    () => ZERO_ORIGIN,
  )
}
