import type { Driver, GpuPassTiming } from './types'

/** Pass timings for a tile message. A driver without the narrow accessor
 * still reports them through the full memory census of stats(). */
export function profilePassTimings(driver: Driver | undefined): GpuPassTiming[] | undefined {
  return driver?.profilePassTimings ? driver.profilePassTimings() : driver?.stats?.().passTimings
}
