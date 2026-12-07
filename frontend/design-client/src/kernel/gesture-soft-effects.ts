import { interactionHalo } from './gpu/effect-region'
import { sceneScale } from './gpu/scene-index'
import { intersect, type GpuScene, type Rect } from './gpu/types'

const GESTURE_SOFT_EFFECT_MIN_SIGMA = 8
const GESTURE_SOFT_EFFECT_MAX_SIGMA = 128
const GESTURE_SOFT_EFFECT_MIN_AREA = 65536

/** Only enable gestureSoftEffects when a dragged node actually meets
 * GpuRenderer.halfResolutionBlur thresholds (sigma in [8, 128], pixel area >=
 * 65536, compatible draw region). Setting it unconditionally disables exact
 * poseBackdrop, analyticPrefix, ClippedPhaseReplay, and pageBackground even
 * when halfResolutionBlur never triggers. */
export function hasEligibleGestureSoftEffect(
  scene: Pick<GpuScene, 'nodes' | 'extent' | 'width' | 'height' | 'output' | 'resolve' | 'presentation'>,
  selection: readonly string[] | undefined,
  interactionWindow: Rect | undefined,
  interactionLocalFootprint: boolean,
): boolean {
  if (!selection?.length) return false
  let filterPadding = 0
  for (const id of selection) {
    const node = scene.nodes[id]
    if (!node) continue
    for (const fx of node.effects) {
      if (fx.visible && ['shadow', 'inner-shadow', 'blur', 'gaussian-blur'].includes(fx.kind)) {
        filterPadding += 8
      }
    }
  }
  const rawHalo = interactionWindow && !interactionLocalFootprint
    ? interactionHalo(scene as GpuScene) + filterPadding
    : 0
  const baseHalo = Number.isFinite(rawHalo) ? rawHalo : 0
  for (const id of selection) {
    const node = scene.nodes[id]
    if (!node?.rect || node.rect.w <= 0 || node.rect.h <= 0) continue
    if (node.rect.w * node.rect.h < GESTURE_SOFT_EFFECT_MIN_AREA) continue
    const sc = sceneScale(node.matrix)
    if (!Number.isFinite(sc) || sc <= 0) continue
    let matchesThreshold = false
    for (const fx of node.effects) {
      if (!fx.visible || fx.gradientBlur || fx.zoomBlur) continue
      if (fx.kind !== 'inner-shadow' && fx.kind !== 'shadow' && fx.kind !== 'blur' && fx.kind !== 'gaussian-blur') continue
      const sigma = fx.kind === 'gaussian-blur' ? fx.radius * sc : (fx.radius * sc) / 2
      if (sigma >= GESTURE_SOFT_EFFECT_MIN_SIGMA && sigma <= GESTURE_SOFT_EFFECT_MAX_SIGMA) {
        matchesThreshold = true
        break
      }
    }
    if (!matchesThreshold) continue
    if (interactionWindow) {
      const r = node.rect
      const clip = intersect(r, {
        x: Math.floor(interactionWindow.x - baseHalo),
        y: Math.floor(interactionWindow.y - baseHalo),
        w: Math.ceil(interactionWindow.w + baseHalo * 2 + 2),
        h: Math.ceil(interactionWindow.h + baseHalo * 2 + 2),
      })
      const x = Math.max(0, Math.floor(clip.x - r.x))
      const y = Math.max(0, Math.floor(clip.y - r.y))
      const w = Math.max(0, Math.min(r.w - x, Math.ceil(clip.x + clip.w - r.x) - x))
      const h = Math.max(0, Math.min(r.h - y, Math.ceil(clip.y + clip.h - r.y) - y))
      if (interactionLocalFootprint) {
        if (!(w > 0 && h > 0)) continue
      } else if (!(x === 0 && y === 0 && w === r.w && h === r.h)) {
        continue
      }
    }
    return true
  }
  return false
}
