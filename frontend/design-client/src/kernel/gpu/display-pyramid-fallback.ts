import { exactBlendLattice, interactionEffectRegion } from './effect-region'
import type { Surface } from './renderer-surface-math'
import type { GpuNode, GpuScene, Rect } from './types'

export type DisplayPyramidHost = {
  driver: { displayPyramidBlur?: boolean }
  scene: GpuScene
  outputFrame?: { present: boolean; readback: boolean }
  interactionCapturing: boolean
  reclaimForSurface(rect: Rect): Promise<void> | void
  checkFrameCurrent(): void
  copy(source: Surface, rect?: Rect): Surface
  blur(input: Surface, sigma: number, clampEdges?: boolean, alphaOnly?: boolean, displayEligible?: boolean, admit?: boolean): Surface | Promise<Surface>
  release(...surfaces: Surface[]): void
}

function displayPyramidRequest(host: DisplayPyramidHost, sigma: number) {
  return host.driver.displayPyramidBlur === true && host.outputFrame?.present === true && !host.outputFrame.readback &&
    !host.interactionCapturing && !host.scene.softwareRaster && Number.isFinite(sigma) && sigma > 512 && sigma <= 65536
}

export function displayPyramidBackdropAdmissible(host: DisplayPyramidHost, sigma: number, rect?: Rect) {
  return displayPyramidRequest(host, sigma) && (!rect || exactBlendLattice([rect]))
}

/** Exact/readback/HDR frames keep displayPyramidBlur=false and therefore
 * cannot enter this display-only half-resolution lane. */
export function displayPyramidBlurAdmissible(host: DisplayPyramidHost, input: Surface, sigma: number) {
  return displayPyramidRequest(host, sigma) && !input.logicalBounds &&
    !input.texture.binaryCoverage && input.texture.width === input.rect.w &&
    input.texture.height === input.rect.h && exactBlendLattice([input.rect])
}

export async function displayPyramidBackdrop(host: DisplayPyramidHost, n: GpuNode, backdrop: Surface, sigma: number): Promise<Surface> {
  if (!displayPyramidRequest(host, sigma) || !exactBlendLattice([n.rect]))
    throw Error('Invalid display pyramid backdrop request')
  const support = Math.ceil(sigma * 2) + 2
  const capture = import.meta.env.VITE_DESIGN_EFFECT_REGIONS !== '0' && !host.interactionCapturing
    ? interactionEffectRegion(host.scene, n.rect, support) : n.rect
  if (!exactBlendLattice([capture])) throw Error('Invalid display pyramid backdrop capture')
  await host.reclaimForSurface(capture)
  host.checkFrameCurrent()
  const captured = host.copy(backdrop, capture)
  try {
    if (!displayPyramidBlurAdmissible(host, captured, sigma))
      throw Error('Invalid display pyramid backdrop source')
    const blurred = await host.blur(captured, sigma, false, false, false, true)
    if (blurred !== captured) host.release(captured)
    return blurred
  } catch (error) {
    host.release(captured)
    throw error
  }
}
