/** Tiny zero-dependency lifecycle bus for host-initiated memory reclamation
 * (`reclaim-memory` on Electron minimize/hide/suspend/manual). Isolated from
 * `./client` so unit tests that mock `./client` keep working unchanged. */
const listeners = new Set<() => void>()
const idleExports = new WeakMap<object, Set<() => void>>()

export function subscribeMemoryReclaim(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// Saving a copy can overlap the previous export's idle worker. Keep
// this signal local to the editor, separate from host-wide pressure.
export function subscribeIdleExportReclaim(editor: object, listener: () => void) {
  const owned = idleExports.get(editor) ?? new Set<() => void>()
  idleExports.set(editor, owned)
  owned.add(listener)
  return () => { owned.delete(listener) }
}

export function reclaimIdleExports(editor: object) {
  const owned = idleExports.get(editor)
  if (owned) notify(owned)
}

export function notifyMemoryReclaim(): void {
  notify(listeners)
}

function notify(targets: Set<() => void>) {
  for (const listener of targets) {
    try {
      listener()
    } catch {
      continue // Other owners must still be able to release their memory.
    }
  }
}
