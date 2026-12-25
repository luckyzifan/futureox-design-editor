/** UI session for the command search. It is not document state and never enters history. */
type Listener = () => void
export type CommandSearchScope = 'commands' | 'components'
const listeners = new Set<Listener>()
let generation = 0
let returnFocus: HTMLElement | null = null
let scope: CommandSearchScope = 'commands'
let initialQuery = ''

function emit() {
  for (const listener of [...listeners]) listener()
}

export function subscribeCommandSearch(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Zero while closed. A new positive generation starts a fresh query. */
export function commandSearchSnapshot() {
  return generation
}

export function commandSearchReturnTarget() {
  return returnFocus
}
export function commandSearchScope() {
  return scope
}
export function commandSearchInitialQuery() {
  return initialQuery
}

export function focusableHtmlElement(value: EventTarget | null | undefined): HTMLElement | null {
  if (typeof HTMLElement === 'undefined' || !(value instanceof HTMLElement) || value === document.body) return null
  return value
}
export function requestCommandSearch(focus?: EventTarget | null, nextScope: CommandSearchScope = 'commands', query = '') {
  const element = focusableHtmlElement(focus) ?? (typeof document === 'undefined' ? null : focusableHtmlElement(document.activeElement))
  returnFocus = element
  scope = nextScope
  initialQuery = query
  generation += 1
  emit()
}

export function closeCommandSearch() {
  if (!generation) return
  generation = 0
  initialQuery = ''
  emit()
}
