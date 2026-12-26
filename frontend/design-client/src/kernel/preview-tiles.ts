import { renderFailureFields } from './render-failure-telemetry'

export type PreviewTile = { x: number; y: number; width: number; height: number }
export type PreviewPixels = Uint8Array | Float32Array
export const MAX_PREVIEW_TILE_SIDE = 1024

/** Only the compiler's classified aggregate program admission is spatially
 * retriable. Unknown text, device loss, and per-path work failures stay errors. */
export function isAnalyticProgramBudget(error: unknown) {
  const failure = renderFailureFields(error)
  return failure.failureCategory === 3 && failure.failureCode === 94
}

/** The four-sample compiler clips spans to the crop before encoding them.
 * A smaller crop can shrink this buffer without changing the pixel lattice.
 * This does not cover scanline work, flattening, or other per-path limits. */
export function isSampleProgramBudget(error: unknown) {
  const failure = renderFailureFields(error)
  return failure.failureCategory === 3 && failure.failureCode === 148
}

/** Aggregate flattened-scene geometry can be prepared in smaller exact
 * spatial regions. Per-path limits and unknown failures remain terminal. */
export function isScenePathBudget(error: unknown) {
  const failure = renderFailureFields(error)
  return failure.failureCategory === 3 && failure.failureCode === 131
}

/** A dense tile packet that exceeds the host's 128 MiB preparation response
 * ceiling can be prepared in smaller exact spatial regions without relaxing
 * the response limit. */
export function isPreparationResponseBudget(error: unknown) {
  const failure = renderFailureFields(error)
  return failure.failureCategory === 3 && failure.failureCode === 147
}

/** Oversized sampling/parameter grids (> 64 MiB) shrink with smaller spatial
 * crops and assemble bit-identically across subtiles. */
export function isSamplingFieldBudget(error: unknown) {
  return /Sampling coordinate field exceeds 64 MiB|Parameter field exceeds 64 MiB/.test(String(error))
}

/** Pure CPU aggregate spatial admission failures that never touch the GPU
 * device and recover identically by subdividing the spatial crop. */
export function isCompilerSpatialBudget(error: unknown) {
  return isAnalyticProgramBudget(error) || isSampleProgramBudget(error) ||
    isScenePathBudget(error) || isPreparationResponseBudget(error)
}

/** A wide prepare window is optional. Any aggregate spatial admission failure
 * can retry the same crop without that window; per-path and device failures cannot. */
export function prepareWindowRetriable(error: unknown) {
  return isCompilerSpatialBudget(error)
}

/** Remember allocation failures only within one unchanged rendering contract.
 * Reusing a smaller exact region changes scheduling, never density or math.
 * A difficult region may conservatively split an easier neighbour as well. */
export class PreviewAdmission {
  private failed: {width:number;height:number}[] = []
  constructor(private rememberFailure?: (admission: PreviewAdmission) => void) {}
  shouldSplit(tile: PreviewTile) {
    return Math.max(tile.width,tile.height)>64 && this.failed.some(size=>
      tile.width>=size.width && tile.height>=size.height)
  }
  observe(error: unknown, tile: PreviewTile) {
    const message=String(error)
    if (/device lost|GPU device|has been lost|设备已丢失/i.test(message) ||
        !/GPU surface budget exceeded|GPU 表面内存预算超限|GPU 浮点图片内存预算超限|GPU 图片总内存预算超限|GPU 原图采样区域超出可用内存/.test(message) && !isCompilerSpatialBudget(error) && !isSamplingFieldBudget(error) ||
        Math.max(tile.width,tile.height)<=64) return
    this.failed=this.failed.filter(size=>size.width<tile.width||size.height<tile.height)
    if(!this.failed.some(size=>size.width<=tile.width&&size.height<=tile.height))
      this.failed.push({width:tile.width,height:tile.height})
    if(this.failed.length>16)this.failed.shift()
    const rememberFailure = this.rememberFailure
    this.rememberFailure = undefined
    rememberFailure?.(this)
  }
}

/** Assemble a complete frame privately. Only integer screen offsets change the
 * camera; the kernel retains world coordinates and each tile's filter halo. */
export async function renderPreviewRegions(
  width: number,
  height: number,
  rasterize: (tile: PreviewTile) => Promise<void>,
  side = 256,
  admission = new PreviewAdmission(),
  checkpoint?: () => Promise<void>,
) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 8_388_608 ||
    !Number.isSafeInteger(side) ||
    side < 64 ||
    side > MAX_PREVIEW_TILE_SIDE
  )
    throw new Error('Invalid preview tile dimensions')
  let tiles = 0
  let attempts = 0
  async function draw(tile: PreviewTile): Promise<void> {
    // Check before every recursive region, including learned budget splits.
    // Only completed regions yield; a caller never interleaves GPU encoders.
    await checkpoint?.()
    if (++attempts > 2048) throw new Error('Preview tile work budget exceeded')
    const split = async () => {
      const splitX=tile.width>=tile.height,first=Math.floor((splitX?tile.width:tile.height)/2)
      await draw({...tile,...(splitX?{width:first}:{height:first})})
      await draw({...tile,...(splitX?{x:tile.x+first,width:tile.width-first}:{y:tile.y+first,height:tile.height-first})})
    }
    if(admission.shouldSplit(tile)){await split();return}
    try {
      await rasterize(tile)
    } catch (error) {
      const message = String(error)
      // A lost device can only be recovered by a full GPU-stack rebuild, so it
      // must propagate without splitting — even when the message also carries a
      // budget string from the same failed frame. Non-lost admission failures
      // split; the split re-entry re-creates only renderer-level state and
      // reuses the parked (non-lost) device and its compiled pipelines.
      if (
        /device lost|GPU device|has been lost|设备已丢失/i.test(message) ||
        !/GPU surface budget exceeded|GPU 表面内存预算超限|GPU 浮点图片内存预算超限|GPU 图片总内存预算超限|GPU 原图采样区域超出可用内存|Invalid GPU viewport/.test(message) && !isCompilerSpatialBudget(error) && !isSamplingFieldBudget(error) ||
        Math.max(tile.width, tile.height) <= 64
      )
        throw error
      if (import.meta.env.DEV)
        console.debug(
          `DESIGN_PREVIEW_SPLIT ${JSON.stringify({ x: tile.x, y: tile.y, width: tile.width, height: tile.height })}`,
        )
      admission.observe(error,tile)
      await split()
      return
    }
    tiles++
  }
  const centerX = width / 2, centerY = height / 2
  const regions: PreviewTile[] = []
  for (let y = 0; y < height; y += side)
    for (let x = 0; x < width; x += side)
      regions.push({ x, y, width: Math.min(side, width - x), height: Math.min(side, height - y) })
  const ranked = regions.map(region => ({
    region,
    distance: Math.hypot(region.x + region.width / 2 - centerX, region.y + region.height / 2 - centerY),
  }))
  ranked.sort((a, b) => {
    const distance = a.distance - b.distance
    if (Math.abs(distance) > 1e-6) return distance
    return a.region.y - b.region.y || a.region.x - b.region.x
  })
  for (const entry of ranked) await draw(entry.region)
  return { tiles }
}

export async function renderPreviewTiles(width: number, height: number,
  rasterize: (tile: PreviewTile) => Promise<PreviewPixels>, side = 256, admission?: PreviewAdmission, checkpoint?: () => Promise<void>) {
  let pixels: PreviewPixels | undefined
  let sole: PreviewPixels | undefined
  const { tiles } = await renderPreviewRegions(width, height, async tile => {
    const source = await rasterize(tile)
    if (source.length !== tile.width * tile.height * 4) throw new Error('Invalid preview tile readback')
    const ownsWholeFrame = tile.x === 0 && tile.y === 0 && tile.width === width && tile.height === height &&
      source.byteOffset === 0 && source.byteLength === source.buffer.byteLength &&
      source.buffer instanceof ArrayBuffer
    if (ownsWholeFrame && !pixels) {
      sole = source
      return
    }
    if (sole) {
      const first = sole
      sole = undefined
      pixels = first instanceof Float32Array ? new Float32Array(width * height * 4) : new Uint8Array(width * height * 4)
      pixels.set(first)
    }
    pixels ??= source instanceof Float32Array ? new Float32Array(width * height * 4) : new Uint8Array(width * height * 4)
    if (source instanceof Float32Array !== pixels instanceof Float32Array) throw new Error('Preview tile precision changed')
    for (let y = 0; y < tile.height; y++) pixels.set(
      source.subarray(y * tile.width * 4, (y + 1) * tile.width * 4), ((tile.y + y) * width + tile.x) * 4)
  }, side, admission, checkpoint)
  return { pixels: (pixels ?? sole)!, tiles }
}

/** Display-only budget splitting keeps GPU-produced bitmaps on the display
 * path. Exact integer blits preserve sampling; no pixel readback or decoding
 * takes place. Failed assemblies never publish a partial frame. */
export async function renderBitmapPreviewTiles(width: number, height: number,
  rasterize: (tile: PreviewTile) => Promise<ImageBitmap>, side = 256, admission?: PreviewAdmission, checkpoint?: () => Promise<void>) {
  let canvas: OffscreenCanvas | undefined
  try {
    const { tiles } = await renderPreviewRegions(width, height, async tile => {
      const bitmap = await rasterize(tile)
      try {
        if (bitmap.width !== tile.width || bitmap.height !== tile.height) throw new Error('Invalid preview tile bitmap')
        canvas ??= new OffscreenCanvas(width, height)
        const context = canvas.getContext('2d', { colorSpace: 'srgb' })
        if (!context) throw new Error('Canvas bitmap assembly unavailable')
        context.imageSmoothingEnabled = false
        context.drawImage(bitmap, tile.x, tile.y)
      } finally { bitmap.close() }
    }, side, admission, checkpoint)
    return { bitmap: canvas!.transferToImageBitmap(), tiles }
  } finally { if (canvas) { canvas.width = 1; canvas.height = 1 } }
}
