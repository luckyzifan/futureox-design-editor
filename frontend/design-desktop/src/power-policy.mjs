// Host-owned power policy. The AC/battery state comes only from Electron's
// powerMonitor in the trusted main process; renderers, documents and caller
// fields never select or override it. Native power tuning (EcoQoS, thread
// priority, SetThreadExecutionState/SetPriorityClass and timer-resolution
// requests) needs the native sidecar and is deliberately not implemented in
// this JS slice.
export const POWER_POLICY_ENV = 'CORE_POWER_POLICY'
export const POWER_STATES = Object.freeze(['ac', 'battery', 'unknown'])

/** `auto` or `on` opts in to battery reductions. Unset and `off` keep
 * the fixed budgets for every physical state. Unknown values fail
 * closed with a clear launch error instead of silently ignoring the switch. */
export function parsePowerPolicy(value) {
  if (value === 'auto' || value === 'on') return 'auto'
  if (value === undefined || value === 'off') return 'off'
  throw new TypeError(`${POWER_POLICY_ENV} must be auto, on or off`)
}

/** Fixed-shape renderer snapshot. `adaptive` carries the host switch so a
 * disabled policy can still report the measured state for observability. */
export function powerSnapshot(state, policy = 'auto') {
  if (!POWER_STATES.includes(state)) throw new TypeError('Invalid power state')
  return Object.freeze({ version: 1, state, adaptive: policy !== 'off' })
}

/** Guarded launch probe. Any missing or throwing probe stays `unknown`, which
 * leaves every render budget at its existing value. */
export function initialPowerState(powerMonitor) {
  try {
    const onBattery = typeof powerMonitor?.isOnBatteryPower === 'function' ? powerMonitor.isOnBatteryPower() : undefined
    if (onBattery === true) return 'battery'
    if (onBattery === false) return 'ac'
  } catch {
    /* Fall through to the unchanged unknown behavior. */
  }
  return 'unknown'
}

/** Tracks on-battery/on-ac transitions and forwards bounded, content-free
 * snapshots. Electron owns the platform events; this host adds no timer. */
export function createPowerHost({ powerMonitor, policy, send }) {
  const mode = parsePowerPolicy(policy)
  let state = initialPowerState(powerMonitor)
  let disposed = false
  const snapshot = () => powerSnapshot(state, mode)
  const update = next => {
    if (disposed || next === state) return
    state = next
    send(snapshot())
  }
  const onBattery = () => update('battery')
  const onAc = () => update('ac')
  // A charger can be connected or removed while Windows is asleep. Retain
  // a known battery cap if the monitor cannot answer immediately after wake.
  const refresh = () => {
    if (disposed) return
    const next = initialPowerState(powerMonitor)
    if (next !== 'unknown') update(next)
  }
  const subscribable = typeof powerMonitor?.on === 'function'
  if (subscribable) {
    powerMonitor.on('on-battery', onBattery)
    powerMonitor.on('on-ac', onAc)
  }
  return {
    snapshot, refresh,
    dispose() {
      if (disposed) return
      disposed = true
      if (subscribable && typeof powerMonitor.removeListener === 'function') {
        powerMonitor.removeListener('on-battery', onBattery)
        powerMonitor.removeListener('on-ac', onAc)
      }
    },
  }
}
