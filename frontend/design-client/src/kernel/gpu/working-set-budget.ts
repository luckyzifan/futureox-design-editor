import { UNLIMITED_GPU_WORKING_BUDGET_MIB, validGpuWorkingBudgetMiB } from '../render-policy'

const MiB = 1024 * 1024
/** Uncapped GPU working budget (1 TiB safe-integer ceiling). No artificial 256/512/1024/4096 MiB
 * software cap throttles GPU workloads; hardware device limits and active reclamation govern usage. */
export const UNLIMITED_GPU_WORKING_BUDGET_BYTES = 1024 * 1024 * MiB
/** Default working-resource admission: uncapped unless an explicit host limit is configured. */
export const DEFAULT_GPU_WORKING_BUDGET_BYTES = UNLIMITED_GPU_WORKING_BUDGET_BYTES
/** The launch flag and actual render-call output are trusted host inputs.
 * Scene display hints and captureDisplay do not grant this new admission.
 * Bitmap assembly is also a real SDR presentation, so it keeps the same
 * working policy as the resident four-phase producer. Sampling is unchanged. */
export function usesNativeNavigationWorkingBudget(flag: unknown, boundary: {
  driverName?: unknown; managed?: unknown; hdr?: unknown;
  readback?: unknown; present?: unknown; softwareRaster?: unknown
}) {
  return flag === '1' && boundary.driverName === 'webgpu' && boundary.managed === true && boundary.hdr === false &&
    boundary.readback === false && boundary.present === true &&
    (boundary.softwareRaster === undefined || boundary.softwareRaster === false)
}
/** Working-resource policy, not a claim about free VRAM. Unconfigured and
 * explicit `0` ('unlimited') run without artificial upper caps; explicit
 * host limits >= 256 MiB remain authoritative and fail closed on invalid input. */
export function workingSetBudget(_width: number, _height: number, _nativeDisplay: boolean, _effectPixels=0,
  configuredMiB?: number) {
  if (configuredMiB !== undefined) {
    if (!validGpuWorkingBudgetMiB(configuredMiB)) throw Error('Invalid GPU working budget')
    if (configuredMiB === UNLIMITED_GPU_WORKING_BUDGET_MIB) return UNLIMITED_GPU_WORKING_BUDGET_BYTES
    // Keep Number arithmetic: values >= 4096 MiB exceed 2^32 bytes and must not wrap to zero.
    return configuredMiB * MiB
  }
  return DEFAULT_GPU_WORKING_BUDGET_BYTES
}
