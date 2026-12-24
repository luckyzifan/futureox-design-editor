import { KERNEL_ERROR_CODES } from './error-codes'
import { isDecodedImageBudgetFailure } from '../canvas-status-label'
import type { RasterTile } from './tile-cache'

export type CpuTileFrame = {
  pageId: string
  width: number
  height: number
  view: { x: number; y: number; zoom: number }
  [key: string]: unknown
}

/** Device crop that matches the GPU tile's `gpuViewport` origin.
 * The CPU renderer has no viewport crop, so the camera shifts until the
 * tile's device origin is (0, 0). */
export function cpuTileFrameOptions(frame: CpuTileFrame, tile: Pick<RasterTile, 'x' | 'y' | 'width' | 'height' | 'zoom'>): CpuTileFrame {
  const originX = tile.x + Math.floor(frame.view.x)
  const originY = tile.y + Math.floor(frame.view.y)
  return {
    ...frame,
    width: tile.width,
    height: tile.height,
    view: {
      x: frame.view.x - originX,
      y: frame.view.y - originY,
      zoom: tile.zoom,
    },
    gpuViewport: undefined,
    tileViewport: undefined,
    prepareViewport: undefined,
    captureViewport: undefined,
  }
}

/** Recoverable pressure on a CPU display tile. Exact callers still receive the error. */
export function cpuDisplayPressure(error: unknown) {
  return isDecodedImageBudgetFailure(error) || /Compositing memory budget exceeded|Combined filter dependency halo exceeds 2048 device pixels|Combined zoom source dependency halo exceeds 2048 device pixels|Zoom source filter halo exceeds 2048 device pixels|Frame compositing work budget exceeded|Layer surface exceeds 16 million pixels|Gaussian sigma must be in/.test(String(error))
}

type CpuRaster = (options: CpuTileFrame) => Promise<Uint8Array>

async function checkedRaster(frame: CpuTileFrame, render: CpuRaster, current: () => boolean) {
  if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
  const pixels = await render(frame)
  if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
  if (pixels.byteLength !== frame.width * frame.height * 4) throw Error('CPU tile byte count mismatch')
  return pixels
}

// A spatial allocation failure can often be resolved without lowering the
// display density. Only assemble a bounded preview, keeping integer camera
// offsets and asking the kernel to compute the full filter halo for each part.
// Do not multiply retries for source decode limits or per-effect failures.
async function partitionPreview(frame: CpuTileFrame, render: CpuRaster, current: () => boolean) {
  const { width, height, view } = frame
  const partsX = width > 256 ? 2 : 1
  const partsY = height > 256 ? 2 : 1
  const output = new Uint8Array(width * height * 4)
  const dx = Math.ceil(width / partsX), dy = Math.ceil(height / partsY)
  for (let y = 0; y < height; y += dy) {
    for (let x = 0; x < width; x += dx) {
      const w = Math.min(dx, width - x), h = Math.min(dy, height - y)
      const bytes = await checkedRaster({
        ...frame, width: w, height: h, view: { ...view, x: view.x - x, y: view.y - y },
      }, render, current)
      for (let row = 0; row < h; row++) {
        output.set(bytes.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * width + x) * 4)
      }
    }
  }
  return output
}

/** Only the display caller may retry at a lower density. Keep the authored
 * effects and world origin, and return the actual density with the samples.
 * An empty result represents a gap; it owns no pixels. */
export async function sampleCpuTile(frame: CpuTileFrame, render: CpuRaster,
  current: () => boolean, preview: boolean) {
  let reason = ''
  for (const divisor of [1,2,4]) {
    if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
    const width=Math.ceil(frame.width/divisor), height=Math.ceil(frame.height/divisor)
    const view={x:frame.view.x/divisor,y:frame.view.y/divisor,zoom:frame.view.zoom/divisor}
    if (divisor > 1 && view.zoom < .001) break
    try {
      const bytes = await checkedRaster(divisor === 1 ? frame : {...frame,width,height,view}, render, current)
      return {bytes,width,height,divisor,reason}
    } catch (error) {
      if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      if (!preview || !cpuDisplayPressure(error)) throw error
      if (divisor === 1 && Math.max(width, height) > 256 && width * height <= 1024 * 1024 &&
          /^(?:Error: )?(?:Compositing memory budget exceeded|Frame compositing work budget exceeded)$/.test(String(error))) {
        try {
          const bytes = await partitionPreview(frame, render, current)
          return { bytes, width, height, divisor: 1, reason: '' }
        } catch (partError) {
          if (!current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
          if (!cpuDisplayPressure(partError)) throw partError
        }
      }
      reason=String(error)
    }
  }
  return {bytes:new Uint8Array(0),width:0,height:0,divisor:0,reason}
}

/** Device colors for world outside the page. Both sit under RGB 240 and are
 *  neither the unpainted workspace gray nor a flat white clear, so a pan
 *  strip is a coverage field rather than an empty fill. */
export const PASTEBOARD_COVERAGE = ['#e6e8ec', '#dde0e6'] as const

export function pasteboardCoverageColor(x: number, y: number, cell = 8) {
  const safe = cell > 0 ? cell : 8
  return ((Math.floor(x / safe) ^ Math.floor(y / safe)) & 1) ? PASTEBOARD_COVERAGE[1] : PASTEBOARD_COVERAGE[0]
}

/** Device origin for a native-size byte blit, including negative coordinates. */
export function cpuTileBlitOrigin(dx: number, dy: number) {
  return { x: Math.floor(dx), y: Math.floor(dy) }
}
