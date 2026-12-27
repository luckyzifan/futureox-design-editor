import { backdropEffect, classifyCompiledSourceReuse } from '../render-dependency'
import { hasBlendedOuterShadow } from './glass-shadow'
import { sceneIndex } from './scene-index'
import type { Driver, GpuNode, GpuScene, Rect } from './types'

// A warm Windows backdrop capture can keep the isolated blurred image behind
// the selection. Never retain the backdrop composite: it depends on the pose.
export function backdropImageBatch(scene: GpuScene, driver: Driver, present: boolean, readback: boolean) {
  if (!present || readback || import.meta.env.VITE_DESIGN_NATIVE_TRANSIENT_CACHE === '0' ||
      !driver.captureDisplay || driver.name !== 'webgpu' ||
      !driver.managed || driver.hdr || !scene.nativeInteraction ||
      !scene.interactionRetained || !scene.interactionLease || !scene.interactionWindow ||
      scene.interactionLocalFootprint || scene.interactionFixedMask || scene.coherentSamples !== false ||
      scene.integratedBlur || scene.colorManagement || scene.gestureSoftEffects || scene.displayFilters ||
      scene.softwareRaster || scene.resolve || scene.presentation || scene.interactionSelection?.length !== 1) return false
  const selected = scene.nodes[scene.interactionSelection[0]]
  return !!selected && backdropEffect(selected.effects)?.kind === 'background-blur'
}

// Keep the existing interaction and working-set limits. The idle capture may
// spend at most 128 MiB of the existing interaction budget on pinned textures.
export const backdropImageLimit = 128 * 1024 * 1024

// Keep the display filter selected by the driver. An interaction capture
// normally disables that filter to produce a reusable full-domain source.
// Only a complete draw on the same lattice can take the display shortcut.
export function fullImageRegion(bounds: Rect, region?: Rect) {
  return !region || region.x === 0 && region.y === 0 && region.w === bounds.w && region.h === bounds.h
}

export function warmSourceHit(cached: { warmLease?: object; anchor: Rect }, n: GpuNode, scene: GpuScene,
  driver: Driver, frame?: { present: boolean; readback: boolean }) {
  return !!cached.warmLease && cached.warmLease === scene.interactionLease &&
    cached.anchor.x === n.rect.x && cached.anchor.y === n.rect.y &&
    driver.displayPyramidBlur === true && backdropImageBatch(scene, driver, frame?.present === true, frame?.readback !== false)
}

export function cacheableChildSource(scene: GpuScene, id: string, n: GpuNode, imageBatch: boolean) {
  if (scene.skipInteractionCacheFill && (!imageBatch || n.children.length ||
      n.rect.w * n.rect.h < 1024 * 1024 || n.rect.w * n.rect.h * 16 > backdropImageLimit ||
      !n.fills.some(p => p.visible && p.kind === 'image') ||
      !n.effects.some(e => e.visible && e.kind === 'gaussian-blur' && e.radius > 0) ||
      n.effects.some(e => e.visible && e.kind !== 'gaussian-blur'))) return false
  // Parent opacity, blend and clip are always applied again at the current pose.
  if (hasBlendedOuterShadow(n) || n.previewDynamic || !scene.interactionRetained || scene.coherentSamples ||
      sceneIndex(scene).roots.has(id)) return false
  return (n.children.length > 1 || n.fills.some(p => p.kind === 'image') ||
    n.effects.some(e => e.visible) || n.rect.w * n.rect.h >= 262144 && n.fills.length > 0) &&
    classifyCompiledSourceReuse(n, sceneIndex(scene).unknownEffectSubtrees.has(id)).reusable
}
