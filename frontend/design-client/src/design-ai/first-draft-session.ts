type Listener = () => void
const listeners = new Set<Listener>()
let open = false
let serial = 0

function emit() {
  for (const listener of [...listeners]) listener()
}

export function subscribeFirstDraft(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function firstDraftSnapshot() {
  return serial
}

export function firstDraftOpen() {
  return open
}

export function openFirstDraft() {
  open = true
  serial += 1
  emit()
}

export function closeFirstDraft() {
  if (!open) return
  open = false
  serial += 1
  emit()
}

export function resetFirstDraftForTests() {
  open = false
  serial = 0
  listeners.clear()
}
