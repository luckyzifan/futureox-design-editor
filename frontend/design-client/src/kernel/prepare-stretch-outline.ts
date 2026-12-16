import { geometry_bounds_json } from '../generated/design-kernel/design_kernel'
import { kernelModuleReady } from './module'
import { MAX_STRETCH_HINT_UNITS } from './render-work-queue'

/** Overlap the idle worker's exact outline calculation with editor validation.
 * Only the kernel's bounded, content-keyed cache can be populated here.
 * A failed or abandoned edit never changes the scene or produces a frame. */
export function prepareStretchOutline(geometry: unknown) {
  if (typeof geometry !== 'string' || geometry.length > MAX_STRETCH_HINT_UNITS || !kernelModuleReady()) return
  try {
    geometry_bounds_json(geometry, '[1,0,0,1,0,0]')
  } catch {
    // The normal commit path validates independently and owns any error.
  }
}
