/** Live host-owned tile schedule policy (display refresh rate & frame budget).
 *
 * Mirrors `power-source.ts`: reads only the trusted preload bridge and updates
 * when the main process reports a display change (`onDisplayFrequency`). Never
 * derived from document content or caller arguments. */
import { desktopBridge, type DesktopBridge } from '../desktop'
import { createTileSchedulePolicy, validDisplayFrequencyHz, type TileSchedulePolicy } from './tile-scheduler'

let activeBridge: DesktopBridge | undefined
let unsubscribe: (() => void) | undefined
let tileSchedulePolicy: TileSchedulePolicy = createTileSchedulePolicy({})
const listeners = new Set<(policy: TileSchedulePolicy) => void>()

function notifyListeners() {
  for (const listener of [...listeners]) {
    try { listener(tileSchedulePolicy) } catch { /* Schedule observers must not disrupt policy updates. */ }
  }
}

function syncBridge() {
  const bridge = desktopBridge()
  if (bridge === activeBridge) return
  unsubscribe?.()
  unsubscribe = undefined
  activeBridge = bridge
  tileSchedulePolicy = createTileSchedulePolicy({
    displayFrequencyHz: bridge?.displayFrequencyHz,
    tileFrameBudgetMs: bridge?.tileFrameBudgetMs,
  })
  const maybeOff = bridge?.onDisplayFrequency?.((hz) => {
    if (bridge !== activeBridge) return
    // The preload forwards only validated decimals (or undefined). Anything
    // else keeps the last trusted policy instead of applying unverified data.
    if (hz === undefined || validDisplayFrequencyHz(hz)) {
      tileSchedulePolicy = createTileSchedulePolicy({ ...tileSchedulePolicy, displayFrequencyHz: hz })
      notifyListeners()
    }
  })
  if (typeof maybeOff === 'function') unsubscribe = maybeOff
}

syncBridge()

/** Subscribe to live trusted host display-frequency policy changes (e.g. moving
 * across displays or refresh-rate switches). */
export function subscribeTileSchedulePolicy(listener: (policy: TileSchedulePolicy) => void): () => void {
  syncBridge()
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Current trusted host tile schedule policy, read per fill/plan/maintenance
 * tick so a cross-display move takes effect without a reload. */
export function currentTileSchedulePolicy(): TileSchedulePolicy {
  syncBridge()
  return tileSchedulePolicy
}
