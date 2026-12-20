/** Tiny zero-dependency lifecycle bus for host-initiated memory reclamation
 * (`reclaim-memory` on Electron minimize/hide/suspend/manual). Isolated from
 * `./client` so unit tests that mock `./client` keep working unchanged. */
const listeners = new Set<() => void>()

export function subscribeMemoryReclaim(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function notifyMemoryReclaim(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      /* Best-effort cache trim must never interrupt worker reclamation. */
    }
  }
}
