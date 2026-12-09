/** Allocation retry only: keep native density, original six box passes and
 * every source tap. No caller/document field grants export/HDR authority. */
export function regionalGaussianDisplay(request: {
  backend: string; channel: string; profile?: string; colorSpace?: string
  displayOnly: boolean; regional?: boolean; hdr?: boolean
  pixelPreview?: number; animation?: unknown; exportRegion?: unknown
}, flags: { auto?: unknown; prefix?: unknown; regions?: unknown }) {
  return request.backend === 'webgpu' && request.channel === 'canvas' &&
    request.profile === 'figmaSubpixel' && request.colorSpace === 'srgb' && request.displayOnly &&
    !request.regional && !request.hdr && !request.pixelPreview && !request.animation && !request.exportRegion &&
    flags.auto !== '0' && flags.prefix !== '0' && flags.regions !== '0'
}
export function regionalGaussianAllocationFailure(error: unknown) {
  return String(error).replace(/^Error: /,'') === 'GPU surface budget exceeded'
}
/** Display-only scale-space blur retry across both Figma subpixel and Sketch
 * analytic sRGB profiles when a tile's blur sigma, filter halo, or surface
 * extent exceeds whole-surface bounds. Never activates on PNG/readback/export/HDR. */
export function scaleSpaceBlurDisplay(request: {
  backend: string; channel: string; profile?: string; colorSpace?: string
  displayOnly: boolean; regional?: boolean; hdr?: boolean
  pixelPreview?: number; animation?: unknown; exportRegion?: unknown
}, flags: { auto?: unknown; prefix?: unknown; regions?: unknown }) {
  return request.backend === 'webgpu' && request.channel === 'canvas' &&
    (request.profile === 'figmaSubpixel' || request.profile === 'analytic') &&
    (!request.colorSpace || request.colorSpace === 'srgb') && request.displayOnly &&
    !request.regional && !request.hdr && !request.pixelPreview && !request.animation && !request.exportRegion &&
    flags.auto !== '0' && flags.prefix !== '0' && flags.regions !== '0'
}
export function blurBudgetRetryFailure(error: unknown) {
  const message = String(error).replace(/^Error: /, '')
  if (/device lost|GPU device|has been lost|设备已丢失|PREVIEW_CANCELLED/i.test(message)) return false
  return message === 'GPU surface budget exceeded' ||
    message === 'Zoom source filter halo exceeds 2048 device pixels' ||
    message === 'Combined zoom source dependency halo exceeds 2048 device pixels' ||
    /^Gaussian sigma must be in \[0,(?:512|1024)\]$/.test(message)
}
