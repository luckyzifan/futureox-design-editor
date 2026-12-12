/** Pure power budgets derived from the host-reported AC/battery state.
 *
 * Only the trusted desktop host (main-process powerMonitor) produces that
 * state; documents, render requests and editor preferences never select it.
 * AC and unknown states must keep today's fixed timings byte-for-byte, so all
 * existing constants live here unchanged. Native EcoQoS, thread priority and
 * timer-resolution requests are not part of this JS slice; they belong to the
 * native sidecar.
 */
export type PowerState = 'ac' | 'battery' | 'unknown'
export type PowerSnapshot = Readonly<{ state: PowerState; adaptive: boolean }>

export const UNKNOWN_POWER: PowerSnapshot = Object.freeze({ state: 'unknown', adaptive: true })
const POWER_STATES: readonly PowerState[] = Object.freeze(['ac', 'battery', 'unknown'])

/** Read only own data properties. Anything malformed keeps the unknown state,
 * which leaves every budget at its existing value. */
export function sanitizePowerSnapshot(value: unknown): PowerSnapshot {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return UNKNOWN_POWER
    const state = Object.getOwnPropertyDescriptor(value, 'state')?.value
    const adaptive = Object.getOwnPropertyDescriptor(value, 'adaptive')?.value
    if (!POWER_STATES.includes(state as PowerState) || typeof adaptive !== 'boolean') return UNKNOWN_POWER
    return state === 'unknown' && adaptive === true
      ? UNKNOWN_POWER
      : Object.freeze({ state: state as PowerState, adaptive })
  } catch {
    return UNKNOWN_POWER
  }
}

export type PowerBudgets = Readonly<{
  /** Cap for one optional prefetch batch; Infinity keeps the kernel limit. */
  prefetchBatchLimit: number
  /** Quiet interval before one idle background-raster tile. */
  maintenanceDelayMs: number
  /** Deferred hover refresh throttle after a presented frame. */
  hoverRefreshMs: number
  /** Shared-flag cancellation poll interval. */
  cancellationPollMs: number
}>

/** Today's constants. Consumed for AC and for every unknown host. */
export const AC_POWER_BUDGETS: PowerBudgets = Object.freeze({
  prefetchBatchLimit: Number.POSITIVE_INFINITY,
  maintenanceDelayMs: 250,
  hoverRefreshMs: 32,
  cancellationPollMs: 4,
})

/** Conservative battery budgets. Bounded scalars only: at most two tiles per
 * optional prefetch batch, half the background-raster rate, half the deferred
 * hover refresh rate, and a 16 ms cancel poll that stays under one 60 Hz frame. */
export const BATTERY_POWER_BUDGETS: PowerBudgets = Object.freeze({
  prefetchBatchLimit: 2,
  maintenanceDelayMs: 500,
  hoverRefreshMs: 64,
  cancellationPollMs: 16,
})

export const MIN_CANCELLATION_POLL_MS = 4
export const MAX_CANCELLATION_POLL_MS = 16
export const MIN_PREFETCH_BATCH_TILES = 1
export const MAX_PREFETCH_BATCH_TILES = 8

const bounded = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, Number.isSafeInteger(value) ? value : minimum))

/** Battery reductions require both the host switch and the physical state. */
export function powerBudgets(snapshot: PowerSnapshot | undefined | null): PowerBudgets {
  return snapshot?.state === 'battery' && snapshot.adaptive === true ? BATTERY_POWER_BUDGETS : AC_POWER_BUDGETS
}

/** One host-reported display frame, in milliseconds. 60 Hz and unknown hosts
 * keep the product's 16 ms frame so the previous wall-clock budgets below stay
 * byte-identical. */
export function refreshIntervalMs(displayFrequencyHz?: number): number {
  const hz = displayFrequencyHz
  return Number.isSafeInteger(hz) && hz !== undefined && hz > 0 && hz <= 1000 ? 1000 / hz : 1000 / 60
}

export function maintenanceDelayMs(snapshot?: PowerSnapshot | null, displayFrequencyHz?: number): number {
  const budget = powerBudgets(snapshot).maintenanceDelayMs
  // The quiet interval was a fixed wall-clock 250/500 ms: 15/30 frames at
  // 60 Hz. At 120/144 Hz it follows the host refresh instead of waiting a
  // constant wall time that no longer matches the display.
  if (!(displayFrequencyHz !== undefined && Number.isSafeInteger(displayFrequencyHz) && displayFrequencyHz > 60 && displayFrequencyHz <= 1000))
    return bounded(budget, 250, 1000)
  return bounded(Math.ceil(1000 * (budget > 250 ? 30 : 15) / displayFrequencyHz), 60, 1000)
}

export function hoverRefreshDelayMs(snapshot?: PowerSnapshot | null, displayFrequencyHz?: number): number {
  const budget = powerBudgets(snapshot).hoverRefreshMs
  if (!(displayFrequencyHz !== undefined && Number.isSafeInteger(displayFrequencyHz) && displayFrequencyHz > 60 && displayFrequencyHz <= 1000))
    return bounded(budget, 32, 128)
  return bounded(Math.ceil(1000 * (budget > 32 ? 4 : 2) / displayFrequencyHz), 8, 128)
}

export function cancellationPollIntervalMs(snapshot?: PowerSnapshot | null): number {
  return bounded(powerBudgets(snapshot).cancellationPollMs, MIN_CANCELLATION_POLL_MS, MAX_CANCELLATION_POLL_MS)
}

/** Optional (prefetch/background) batches and strip work keep their kernel
 * limit; only the optional prefetch cap is lowered on battery. Exact work
 * never passes through here. */
export function optionalPrefetchBatchLimit(decisionLimit: number, snapshot?: PowerSnapshot | null): number {
  const base = Number.isSafeInteger(decisionLimit) && decisionLimit > 0
    ? Math.min(MAX_PREFETCH_BATCH_TILES, decisionLimit)
    : MIN_PREFETCH_BATCH_TILES
  const cap = powerBudgets(snapshot).prefetchBatchLimit
  return Number.isFinite(cap) ? Math.min(base, bounded(cap, MIN_PREFETCH_BATCH_TILES, MAX_PREFETCH_BATCH_TILES)) : base
}