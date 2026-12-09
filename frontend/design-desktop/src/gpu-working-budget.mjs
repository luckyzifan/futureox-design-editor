// Launch-only admission ceiling. This does not allocate GPU memory, change
// device limits, or cap the whole application's memory and persistent caches.
export const MIN_GPU_WORKING_BUDGET_MIB = 256
export const MAX_GPU_WORKING_BUDGET_MIB = 4096
// The resident display-texture ledger is presentation admission, never an
// export/readback allowance. It stays inside its own conservative bounds.
export const MIN_GPU_DISPLAY_BUDGET_MIB = 256
export const MAX_GPU_DISPLAY_BUDGET_MIB = 2048
const GiB = 1024 ** 3
// Windows keeps the kernel's historical 1024 MiB admission at the center of
// this ladder; smaller shared-memory hosts move down, large-pixel hosts up.
const WINDOWS_WORKING_TIERS_MIB = Object.freeze([512, 768, 1024, 1536, 2048])
const UHD_PIXELS = 3840 * 2160
const ULTRA_DISPLAY_PIXELS = 5120 * 2880

export function parseGpuWorkingBudgetMiB(value) {
  if (value === undefined || value === 'auto') return undefined
  const invalid = () => new TypeError('CORE_GPU_WORKING_BUDGET_MIB must be auto or a decimal integer from 256 to 4096 MiB')
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw invalid()
  const budget = Number(value)
  if (!Number.isSafeInteger(budget) || String(budget) !== value || budget < MIN_GPU_WORKING_BUDGET_MIB || budget > MAX_GPU_WORKING_BUDGET_MIB) throw invalid()
  return budget
}

/** Physical pixels of the trusted primary-display probe. Electron reports the
 * size in DIPs plus a scale factor. Missing or implausible entries are ignored
 * so the caller keeps its existing conservative default instead of guessing. */
function physicalDisplayPixels(display) {
  const width = display?.size?.width, height = display?.size?.height, scale = display?.scaleFactor
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 100000 || height > 100000) return undefined
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0.5 || scale > 8) return undefined
  const pixels = Math.round(width * scale) * Math.round(height * scale)
  return Number.isSafeInteger(pixels) && pixels > 0 ? pixels : undefined
}

/** Windows launch admission derived only from trusted host probes: total and
 * reclaimable system memory plus the primary display's physical pixel scale.
 * No document, renderer or MCP input can influence it. Undefined keeps the
 * renderer's existing 1024 MiB default when the host could not probe enough. */
function windowsWorkingBudgetMiB({ total, available, constrained, display } = {}) {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(available) || total <= 0 || available <= 0) return undefined
  const pixels = physicalDisplayPixels(display)
  if (pixels === undefined) return undefined
  const usable = constrained > 0 ? Math.min(available, constrained) : available
  let tier = total >= 32 * GiB ? 3 : total >= 16 * GiB ? 2 : total >= 8 * GiB ? 1 : 0
  // A larger physical viewport retains proportionally more display pixels.
  // The host-memory class still caps how far the display alone can raise it.
  tier += pixels >= ULTRA_DISPLAY_PIXELS ? 2 : pixels >= UHD_PIXELS ? 1 : 0
  tier = Math.min(tier, total >= 32 * GiB ? 4 : total >= 16 * GiB ? 3 : 2)
  // Shared/constrained memory cannot back the larger admission tiers.
  if (usable < 2 * GiB) tier = 0
  else if (usable < 4 * GiB) tier = Math.min(tier, 1)
  return WINDOWS_WORKING_TIERS_MIB[tier]
}

/** Automatic launch admission from trusted host probes. Undefined means the
 * renderer keeps its existing conservative default. macOS arm64 retains its
 * previous unified-memory rule; every other non-Windows host is unchanged. */
export function automaticGpuWorkingBudgetMiB({ platform, arch, total, available, constrained, display } = {}) {
  if (platform === 'darwin' && arch === 'arm64') {
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(available)) return undefined
    const usable = constrained > 0 ? Math.min(available, constrained) : available
    // macOS reports unified memory. Allow a larger working set only when
    // startup has enough reclaimable memory for both the renderer and the OS.
    return total >= 16 * GiB && usable >= 4 * GiB ? 2048 : undefined
  }
  if (platform === 'win32') return windowsWorkingBudgetMiB({ total, available, constrained, display })
  return undefined
}

export function selectGpuWorkingBudgetMiB(value, host = {}) {
  const configured = parseGpuWorkingBudgetMiB(value)
  if (configured !== undefined) return configured
  return automaticGpuWorkingBudgetMiB(host)
}

/** Presented-texture ledger derived from the working admission selected on the
 * same trusted host path. Only Windows adapts; other hosts keep the kernel's
 * existing 512 MiB display budget, so macOS arm64 behavior is unchanged. */
export function selectGpuDisplayBudgetMiB(workingBudgetMiB, { platform } = {}) {
  if (platform !== 'win32' || !Number.isSafeInteger(workingBudgetMiB) || workingBudgetMiB < MIN_GPU_WORKING_BUDGET_MIB) return undefined
  return Math.min(MAX_GPU_DISPLAY_BUDGET_MIB, Math.max(MIN_GPU_DISPLAY_BUDGET_MIB, Math.ceil(workingBudgetMiB / 2)))
}