// Host access may change without replacing the authored document. Only notify
// permission consumers, so a lock does not look like a content edit to autosave.
const observers = new WeakMap<object, Set<() => void>>()
const interactionObservers = new WeakMap<object, Set<() => void>>()

export function observeReadOnly(editor: object, listener: () => void) {
  let listeners = observers.get(editor)
  if (!listeners) observers.set(editor, listeners = new Set())
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function publishReadOnly(editor: object) {
  const listeners = observers.get(editor)
  if (listeners) for (const listener of [...listeners]) listener()
}

export function observeInteractionActive(editor: object, listener: () => void) {
  let listeners = interactionObservers.get(editor)
  if (!listeners) interactionObservers.set(editor, listeners = new Set())
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function publishInteractionActive(editor: object) {
  const listeners = interactionObservers.get(editor)
  if (listeners) for (const listener of [...listeners]) listener()
}

export function restrictionMessage(reasons: ReadonlyMap<string,string>): string | undefined {
  for (const key of ['file-readonly','workspace-observer','session','large-document','figma-dev']) {
    const value = reasons.get(key)
    if (value) return value
  }
  return reasons.values().next().value
}
