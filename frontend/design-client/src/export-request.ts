type Listener = () => void
const listeners = new Set<Listener>()

export function bindExportSelectedRequest(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function requestExportSelected() {
  for (const listener of listeners) listener()
}
