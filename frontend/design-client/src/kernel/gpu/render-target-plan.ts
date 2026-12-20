import { intersect, type Rect, type GpuScene } from './types'
import type { Surface } from './renderer-surface-math'

export const validLatticeRect = (r: Rect) =>
  Number.isInteger(r.x) && Math.abs(r.x) <= 1048576 &&
  Number.isInteger(r.y) && Math.abs(r.y) <= 1048576 &&
  Number.isInteger(r.w) && Math.abs(r.w) <= 1048576 &&
  Number.isInteger(r.h) && Math.abs(r.h) <= 1048576

export function regionalLattice(bounds: Rect, dst: Rect, sources: Surface[]) {
  if (!validLatticeRect(bounds) || !validLatticeRect(dst)) return false
  for (const source of sources) if (!validLatticeRect(source.rect)) return false
  return true
}

export function opticalArea(scene: GpuScene, nativeDisplay: boolean) {
  let opticalPixels = 0
  if (nativeDisplay && scene.nativeInteraction && import.meta.env.VITE_DESIGN_OPTICAL_HEADROOM === '1') {
    for (const id in scene.nodes) {
      const n = scene.nodes[id]
      if (n && n.effects.some(e => e.visible && (e.kind === 'glass' || e.kind === 'background-blur'))) {
        const hit = intersect(n.rect, scene.extent)
        const area = hit.w * hit.h
        if (area > opticalPixels) opticalPixels = area
      }
    }
  }
  return opticalPixels
}

export function nextTargetSizes(scene: GpuScene, workingTarget: Rect) {
  const upcomingLargeSizes = new Set<string>()
  if (scene.extent) upcomingLargeSizes.add(`${scene.extent.w}:${scene.extent.h}`)
  if (scene.output) upcomingLargeSizes.add(`${scene.output.w}:${scene.output.h}`)
  if (workingTarget) upcomingLargeSizes.add(`${workingTarget.w}:${workingTarget.h}`)
  for (const id in scene.nodes) {
    const nr = scene.nodes[id]?.rect
    if (nr) upcomingLargeSizes.add(`${nr.w}:${nr.h}`)
  }
  return upcomingLargeSizes
}

export function matchesCrop(target: Surface, output: Rect) {
  const b = target.logicalBounds || target.rect
  return Object.is(b.x, output.x) && Object.is(b.y, output.y) && Object.is(b.w, output.w) && Object.is(b.h, output.h)
}
