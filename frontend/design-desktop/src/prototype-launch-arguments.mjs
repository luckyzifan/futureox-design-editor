import { displayCapabilityArguments, displayProbeArguments, selectWindowDisplay } from './display-policy.mjs'
import { hostRustKernelFlagArguments } from './render-host-flags.mjs'

/** Host-owned render execution/display launch arguments for the separate
 * Sketch prototype preview window. Uses the same trusted policy as the editor. */
export function prototypeRenderPolicyArguments({
  window, screen, cpuOnly, gpuPreference, hdrDisplay, imageMips, imageAtlas, displayDither,
  hostRustKernelFlags, displayProbe, gpuWorkingBudgetMiB, gpuBudgetMaxMiB, cpuTileWorkers,
}) {
  const owner = window && !window.isDestroyed?.() ? window : undefined
  const display = selectWindowDisplay(screen, owner?.getBounds?.(), screen.getPrimaryDisplay())
  return [
    ...(cpuOnly ? ['--core-cpu-only'] : []),
    ...(gpuPreference === undefined || cpuOnly ? [] : [`--core-gpu-adapter-preference=${gpuPreference}`]),
    ...(hdrDisplay ? ['--desktop-hdr-display'] : []),
    ...(imageMips ? ['--desktop-image-mips'] : []),
    ...(imageAtlas ? ['--desktop-image-atlas'] : []),
    ...(displayDither ? ['--desktop-display-dither'] : []),
    ...hostRustKernelFlagArguments(hostRustKernelFlags),
    ...displayCapabilityArguments(display),
    ...displayProbeArguments(displayProbe),
    ...(gpuWorkingBudgetMiB === undefined ? [] : [`--core-gpu-working-budget-mib=${gpuWorkingBudgetMiB}`]),
    ...(gpuBudgetMaxMiB > 4096 ? [`--core-gpu-budget-max-mib=${gpuBudgetMaxMiB}`] : []),
    `--core-cpu-tile-workers=${cpuTileWorkers}`,
  ]
}
