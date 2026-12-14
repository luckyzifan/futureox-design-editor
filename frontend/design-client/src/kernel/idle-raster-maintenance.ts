import { isPreviewCancelledError } from './error-codes'
import { maintenanceDelayMs } from './power-policy'
import { currentPowerSnapshot } from './power-source'
import { currentTileSchedulePolicy } from './tile-schedule-source'

type Cancel = () => void
export type MaintenanceDriver = {
  delay: (run: () => void) => Cancel
  idle: (run: () => void) => Cancel
  waitVisible?: (run: () => void) => Cancel
}
const browserDriver: MaintenanceDriver = {
  delay(run) {
    // AC and unknown hosts keep the existing 250 ms quiet interval; a host
    // battery snapshot halves the background-raster rate (bounded 500 ms).
    // Hosts above 60 Hz derive the same frame count from their live display refresh rate.
    const id = setTimeout(run, maintenanceDelayMs(currentPowerSnapshot(), currentTileSchedulePolicy().displayFrequencyHz))
    return () => clearTimeout(id)
  },
  idle(run) {
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(run)
      return () => cancelIdleCallback(id)
    }
    const id = requestAnimationFrame(run)
    return () => cancelAnimationFrame(id)
  },
  waitVisible(run) {
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      run()
      return () => {}
    }
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') {
        document.removeEventListener('visibilitychange', onVisibility)
        run()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  },
}

/** Optional cache maintenance never owns the visible frame's critical path.
 * Admit one tile after a quiet interval and an idle opportunity, then yield
 * again. Minimized/hidden windows suspend background timers completely until
 * visible again. Cancellation drops queued work; an already running WASM call
 * can finish, but it cannot start the next tile for an obsolete camera. */
export function scheduleRasterMaintenance<T>(
  jobs: readonly T[],
  submit: (job: T) => Promise<unknown>,
  current: () => boolean,
  onError: (error: unknown) => void,
  driver: MaintenanceDriver = browserDriver,
): Cancel {
  let cancelled = false, index = 0, cancelPending: Cancel | undefined
  const live = () => !cancelled && current()
  const scheduleDelay = () => {
    if (!live() || index === jobs.length) return
    cancelPending = driver.delay(() => {
      cancelPending = undefined
      if (!live()) return
      if (driver.waitVisible && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        schedule()
        return
      }
      cancelPending = driver.idle(() => {
        cancelPending = undefined
        if (!live()) return
        if (driver.waitVisible && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          schedule()
          return
        }
        void Promise.resolve().then(() => live() ? submit(jobs[index++]) : undefined).then(schedule, error => {
          if (live() && !isPreviewCancelledError(error)) onError(error)
        })
      })
    })
  }
  const schedule = () => {
    if (!live() || index === jobs.length) return
    if (driver.waitVisible && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      cancelPending = driver.waitVisible(() => {
        cancelPending = undefined
        scheduleDelay()
      })
      return
    }
    scheduleDelay()
  }
  schedule()
  return () => { cancelled = true; cancelPending?.(); cancelPending = undefined }
}
