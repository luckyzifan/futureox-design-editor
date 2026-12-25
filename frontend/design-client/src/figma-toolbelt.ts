import { useSyncExternalStore } from 'react'
import { setPrototypeTab } from './prototype-chrome'

/** Figma Design / Draw is editor chrome, not a document property.
 * Session-local so a saved preference cannot open Draw for every file. */
let draw = false
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function figmaDrawMode() {
  return draw
}

export function setFigmaDrawMode(next: boolean) {
  if (draw === next) return
  draw = next
  if (next) setPrototypeTab('design')
  emit()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useFigmaDrawMode() {
  return useSyncExternalStore(subscribe, figmaDrawMode, () => false)
}
