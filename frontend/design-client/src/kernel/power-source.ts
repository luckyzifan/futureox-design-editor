/** Live AC/battery source for render budgets.
 *
 * The single subscription reads the desktop preload bridge (which forwards the
 * trusted main-process powerMonitor snapshot) and never infers state from
 * documents, requests or storage. Web and older hosts expose no channel, so
 * the unknown snapshot keeps today's fixed budgets. */
import { sanitizePowerSnapshot, UNKNOWN_POWER, type PowerSnapshot } from './power-policy'

let snapshot: PowerSnapshot = UNKNOWN_POWER
let started = false
const listeners = new Set<(next: PowerSnapshot) => void>()

function publish(next: PowerSnapshot) {
  if (next.state === snapshot.state && next.adaptive === snapshot.adaptive) return
  snapshot = next
  // Content-free transition trace: state and host switch only, no identifiers.
  if (import.meta.env.DEV) console.debug(`DESIGN_POWER ${JSON.stringify({ state: next.state, adaptive: next.adaptive })}`)
  for (const listener of [...listeners]) {
    try {
      listener(next)
    } catch {
      /* Observers never break the source. */
    }
  }
}

function start() {
  if (started) return
  started = true
  if (typeof window === 'undefined') return
  const bridge = window.coreDesktop
  if (!bridge) return
  try {
    // Windows can wake between initiating this IPC request and receiving
    // its reply. Never overwrite a live transition with that older snapshot.
    let superseded = false
    void Promise.resolve(bridge.powerState?.()).then(
      value => { if (!superseded) publish(sanitizePowerSnapshot(value)) },
      () => {},
    )
    bridge.onPowerState?.(value => {
      if (bridge.platform === 'win32') superseded = true
      publish(sanitizePowerSnapshot(value))
    })
  } catch {
    /* A host without the channel keeps the unchanged unknown behavior. */
  }
}

export function currentPowerSnapshot(): PowerSnapshot {
  start()
  return snapshot
}

export function subscribePowerState(listener: (next: PowerSnapshot) => void): () => void {
  start()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
