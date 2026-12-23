import { recordLocalError } from './local-diagnostics'
import { useSyncExternalStore } from 'react'
import { desktopBridge } from './desktop'
import { emptySystem } from './design-system'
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
const AXIS_KEYS = ['horizontalRulerData', 'verticalRulerData'] as const

type RulerOriginSlot = {
  origin: RulerOrigin
  key: string
  notifiedKey: string
  listeners: Set<() => void>
  unsubscribe?: () => void
}

const originSlots = new WeakMap<Editor, RulerOriginSlot>()
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const clampOrigin = (value: number) => Math.max(-1e7, Math.min(1e7, value))
const finiteBase = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? clampOrigin(value) : 0

function pageRulerData(editor: Editor): Record<string, unknown> | undefined {
  const owners = editor.state.doc.designSystem?.sketchContainers?.rulerData
  if (!record(owners) || !Object.hasOwn(owners, editor.state.page)) return
  const owner = owners[editor.state.page]
  return record(owner) ? owner : undefined
}

function readRulerOrigin(editor: Editor): RulerOrigin {
  const owner = pageRulerData(editor)
  const read = (key: typeof AXIS_KEYS[number]) => {
    const data = owner && Object.hasOwn(owner, key) ? owner[key] : undefined
    return record(data) ? finiteBase(data.base) : 0
  }
  const x = read('horizontalRulerData'), y = read('verticalRulerData')
  return x === 0 && y === 0 ? ZERO_ORIGIN : Object.freeze({ x, y })
}

function originKey(editor: Editor, origin: RulerOrigin) {
  return `${editor.sessionGeneration}|${editor.state.doc.id}|${editor.state.page}|${origin.x}|${origin.y}`
}

function slotFor(editor: Editor): RulerOriginSlot {
  let slot = originSlots.get(editor)
  if (!slot) {
    slot = { origin: ZERO_ORIGIN, key: '', notifiedKey: '', listeners: new Set() }
    originSlots.set(editor, slot)
  }
  return slot
}

export function getRulerOrigin(editor: Editor): RulerOrigin {
  const slot = slotFor(editor)
  const origin = readRulerOrigin(editor)
  const key = originKey(editor, origin)
  if (slot.key !== key) {
    slot.key = key
    slot.origin = origin
  }
  return slot.origin
}

function writeRulerOrigin(editor: Editor, origin: RulerOrigin) {
  const pageId = editor.state.page
  const result = editor.change('调整标尺原点', draft => {
    const system = draft.designSystem ??= emptySystem()
    const containers = system.sketchContainers ??= {}
    const owners = record(containers.rulerData) ? { ...containers.rulerData } : {}
    const current = record(owners[pageId]) ? { ...owners[pageId] } : {}
    let changed = false
    const setAxis = (key: typeof AXIS_KEYS[number], base: number) => {
      const existing = current[key]
      if (base === 0 && !record(existing)) return
      const data = record(existing) ? { ...existing } : { _class: 'rulerData', base: 0, guides: [] }
      if (data.base === base) return
      data.base = base
      if (!Array.isArray(data.guides)) data.guides = []
      current[key] = data
      changed = true
    }
    setAxis('horizontalRulerData', origin.x)
    setAxis('verticalRulerData', origin.y)
    if (!changed) return
    if (Object.keys(current).length) owners[pageId] = current
    else delete owners[pageId]
    if (Object.keys(owners).length) containers.rulerData = owners
    else delete containers.rulerData
  })
  return result.status !== 'rejected'
}

function notifyRulerOrigin(editor: Editor) {
  const slot = slotFor(editor)
  getRulerOrigin(editor)
  if (slot.key === slot.notifiedKey) return
  slot.notifiedKey = slot.key
  for (const listener of [...slot.listeners]) listener()
}

export function setRulerOrigin(editor: Editor, next: { x: number; y: number }): void {
  if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) return
  const clampedX = clampOrigin(next.x), clampedY = clampOrigin(next.y)
  const current = getRulerOrigin(editor)
  if (current.x === clampedX && current.y === clampedY) return
  const target = clampedX === 0 && clampedY === 0 ? ZERO_ORIGIN : Object.freeze({ x: clampedX, y: clampedY })
  if (writeRulerOrigin(editor, target)) notifyRulerOrigin(editor)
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
  if (!slot.unsubscribe) {
    getRulerOrigin(editor)
    slot.notifiedKey = slot.key
    slot.unsubscribe = editor.subscribe(() => { notifyRulerOrigin(editor) })
  }
  return () => {
    slot.listeners.delete(listener)
    if (!slot.listeners.size && slot.unsubscribe) {
      slot.unsubscribe()
      slot.unsubscribe = undefined
    }
  }
}

export function useRulerOrigin(editor: Editor): RulerOrigin {
  return useSyncExternalStore(
    listener => subscribeRulerOrigin(editor, listener),
    () => getRulerOrigin(editor),
    () => ZERO_ORIGIN,
  )
}
