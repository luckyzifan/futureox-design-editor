/** Pixel-preview source budget shared with design-kernel preview.rs. */
export const PIXEL_PREVIEW_SOURCE_BUDGET = 8_388_608
export const PIXEL_PREVIEW_SOURCE_SIDE_LIMIT = 8192

export type PixelPreviewSourcePlan = {
  outputWidth: number
  outputHeight: number
  sourceWidth: number
  sourceHeight: number
  scale: number
  needsCpuTiles: boolean
}

/** Plan the document-pixel source lattice for one pixel-preview request. */
export function pixelPreviewSourcePlan(
  width: number,
  height: number,
  view: { x: number; y: number; zoom: number },
  dpr: number,
  density: number,
): PixelPreviewSourcePlan | undefined {
  if (![width, height, view.x, view.y, view.zoom, dpr, density].every(Number.isFinite) ||
      width <= 0 || height <= 0 || view.zoom <= 0 || dpr <= 0 || !(density === 1 || density === 2)) return undefined
  const ratio = dpr
  const outputWidth = Math.max(1, Math.ceil(width * ratio))
  const outputHeight = Math.max(1, Math.ceil(height * ratio))
  const scaledZoom = view.zoom * ratio
  const scale = scaledZoom / density
  if (!(scale >= 1 / 64)) return undefined
  const left = Math.floor(-(view.x * ratio) / scale)
  const top = Math.floor(-(view.y * ratio) / scale)
  const right = Math.ceil((outputWidth - view.x * ratio) / scale)
  const bottom = Math.ceil((outputHeight - view.y * ratio) / scale)
  const sourceWidth = right - left
  const sourceHeight = bottom - top
  if (!(sourceWidth >= 1) || !(sourceHeight >= 1)) return undefined
  const exceedsSideLimit = sourceWidth > PIXEL_PREVIEW_SOURCE_SIDE_LIMIT || sourceHeight > PIXEL_PREVIEW_SOURCE_SIDE_LIMIT
  const exceedsPixelBudget = sourceWidth * sourceHeight > PIXEL_PREVIEW_SOURCE_BUDGET
  return {
    outputWidth,
    outputHeight,
    sourceWidth,
    sourceHeight,
    scale,
    needsCpuTiles: !exceedsSideLimit && exceedsPixelBudget,
  }
}

export function pixelPreviewNeedsCpuTiles(
  width: number,
  height: number,
  view: { x: number; y: number; zoom: number },
  dpr: number,
  density: number | undefined,
): boolean {
  if (!density) return false
  return pixelPreviewSourcePlan(width, height, view, dpr, density)?.needsCpuTiles === true
}
