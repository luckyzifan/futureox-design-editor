/** Deterministic content-aware extension for the local expand action.
 *
 * There is no generative outpainting model in this build, so the added canvas
 * is filled by mirroring the nearest source pixels outward. It is still
 * content-aware (real image material instead of transparent padding), exact for
 * the original region (source pixels are copied 1:1), and fully deterministic.
 */
export type PixelImage = { width: number; height: number; data: Uint8ClampedArray }

const mirror = (value: number, size: number) => {
  if (size <= 1) return 0
  const period = size * 2
  const wrapped = ((value % period) + period) % period
  return wrapped < size ? wrapped : period - 1 - wrapped
}

export function mirrorExpandPixels(source: PixelImage, width: number, height: number): PixelImage {
  const sourceWidth = Math.max(1, Math.floor(source.width))
  const sourceHeight = Math.max(1, Math.floor(source.height))
  const targetWidth = Math.max(sourceWidth, Math.floor(width))
  const targetHeight = Math.max(sourceHeight, Math.floor(height))
  if (source.data.length < sourceWidth * sourceHeight * 4) throw new Error('位图数据不完整，无法扩图。')
  if (targetWidth === sourceWidth && targetHeight === sourceHeight) {
    return { width: sourceWidth, height: sourceHeight, data: new Uint8ClampedArray(source.data) }
  }
  const offsetX = Math.floor((targetWidth - sourceWidth) / 2)
  const offsetY = Math.floor((targetHeight - sourceHeight) / 2)
  const data = new Uint8ClampedArray(targetWidth * targetHeight * 4)
  for (let y = 0; y < targetHeight; y += 1) {
    const sy = mirror(y - offsetY, sourceHeight)
    for (let x = 0; x < targetWidth; x += 1) {
      const sx = mirror(x - offsetX, sourceWidth)
      const from = (sy * sourceWidth + sx) * 4
      const to = (y * targetWidth + x) * 4
      data[to] = source.data[from]
      data[to + 1] = source.data[from + 1]
      data[to + 2] = source.data[from + 2]
      data[to + 3] = source.data[from + 3]
    }
  }
  return { width: targetWidth, height: targetHeight, data }
}

/** Pixel dimensions for an expanded node box, bounded to a 32 MP/8192 px
 * working set. The original region keeps its resolution whenever possible. */
export function expandedPixelSize(
  source: PixelImage,
  sourceWidth: number,
  sourceHeight: number,
  target: { width: number; height: number },
): { width: number; height: number; capped: boolean } {
  const scaleX = target.width / Math.max(0.01, sourceWidth)
  const scaleY = target.height / Math.max(0.01, sourceHeight)
  let width = Math.max(source.width, Math.round(source.width * scaleX))
  let height = Math.max(source.height, Math.round(source.height * scaleY))
  const cap = Math.min(1, 8192 / Math.max(width, height), Math.sqrt(32_000_000 / (width * height)))
  if (cap < 1) {
    width = Math.max(source.width, Math.round(width * cap))
    height = Math.max(source.height, Math.round(height * cap))
  }
  return { width, height, capped: cap < 1 }
}
