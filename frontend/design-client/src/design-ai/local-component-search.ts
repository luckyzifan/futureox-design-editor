type Listener = () => void
const listeners = new Set<Listener>()
let open = false
let serial = 0

function emit() {
  for (const listener of [...listeners]) listener()
}

export function subscribeLocalComponentSearch(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function localComponentSearchSnapshot() {
  return serial
}

export function localComponentSearchOpen() {
  return open
}

export function openLocalComponentSearch() {
  open = true
  serial += 1
  emit()
}

export function closeLocalComponentSearch() {
  if (!open) return
  open = false
  serial += 1
  emit()
}

export function resetLocalComponentSearchForTests() {
  open = false
  serial = 0
  listeners.clear()
}
