/** Left-rail Find. Shell state only: it never enters the document or its history. */
import { focusableHtmlElement } from './command-search-session'

type Listener = () => void
const listeners = new Set<Listener>()
let generation = 0
let refocus = 0
let stepNonce = 0
let stepDirection: 1 | -1 = 1
let requestedMode: 'find' | 'replace' = 'find'
let returnFocus: HTMLElement | null = null

function emit() {
  for (const listener of [...listeners]) listener()
}

export function subscribeLayerFind(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Zero while closed. A new positive generation starts a fresh query. */
export function layerFindSnapshot() {
  return generation
}

/** Increments when Find is already open and the shortcut asks for the field again. */
export function layerFindRefocus() {
  return refocus
}

export function layerFindReturnTarget() {
  return returnFocus
}

export function layerFindMode(): 'find' | 'replace' {
  return requestedMode
}

export function layerFindStepSnapshot(): Readonly<{ nonce: number; direction: 1 | -1 }> {
  return { nonce: stepNonce, direction: stepDirection }
}

export function requestLayerFindStep(direction: 1 | -1, focus?: EventTarget | null) {
  if (generation === 0) {
    requestLayerFind(focus, 'find')
    return
  }
  stepDirection = direction
  stepNonce += 1
  emit()
}

export function requestLayerFind(focus?: EventTarget | null, mode: 'find' | 'replace' = 'find') {
  const element = focusableHtmlElement(focus) ?? (typeof document === 'undefined' ? null : focusableHtmlElement(document.activeElement))
  requestedMode = mode
  if (generation === 0) {
    returnFocus = element
    generation += 1
  } else {
    refocus += 1
  }
  emit()
}

export function closeLayerFind(restoreFocus = true) {
  if (!restoreFocus) returnFocus = null
  if (!generation) return
  generation = 0
  emit()
}
