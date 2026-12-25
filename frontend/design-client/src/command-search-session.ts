/** UI session for the command search. It is not document state and never enters history. */
type Listener = () => void
export type CommandSearchScope = 'commands' | 'components'
export type CommandSearchReplaceKind = 'component' | 'paint' | 'text'
const listeners = new Set<Listener>()
let generation = 0
let returnFocus: HTMLElement | null = null
let scope: CommandSearchScope = 'commands'
let initialQuery = ''
let replacement: CommandSearchReplaceKind | undefined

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
export function commandSearchReplacement() {
  return replacement
}

export function focusableHtmlElement(value: EventTarget | null | undefined): HTMLElement | null {
  if (typeof HTMLElement === 'undefined' || !(value instanceof HTMLElement) || value === document.body) return null
  return value
}
function isCommandSearchReplaceKind(value: unknown): value is CommandSearchReplaceKind {
  return value === 'component' || value === 'paint' || value === 'text'
}

export function requestCommandSearch(
  focus?: EventTarget | null,
  nextScope: CommandSearchScope = 'commands',
  option?: CommandSearchReplaceKind | string | { query?: string; replaceKind?: CommandSearchReplaceKind },
) {
  const element = focusableHtmlElement(focus) ?? (typeof document === 'undefined' ? null : focusableHtmlElement(document.activeElement))
  returnFocus = element
  scope = nextScope
  if (typeof option === 'object' && option !== null) {
    initialQuery = typeof option.query === 'string' ? option.query : ''
    replacement = option.replaceKind
  } else if (isCommandSearchReplaceKind(option)) {
    initialQuery = ''
    replacement = option
  } else {
    initialQuery = typeof option === 'string' ? option : ''
    replacement = undefined
  }
  generation += 1
  emit()
}

export function closeCommandSearch() {
  if (!generation) return
  generation = 0
  initialQuery = ''
  replacement = undefined
  emit()
}
