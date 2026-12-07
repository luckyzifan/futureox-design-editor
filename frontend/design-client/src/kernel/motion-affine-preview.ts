import type { DesignDocument } from '../model'
import { effectsAreKnown } from './render-dependency'

/** Motion-time content preview policy. While a rotate, scale, or pure
 * translation streams poses, the cached native pose texture is reprojected on
 * the GPU instead of re-rasterized per sample. The preview is transient: the
 * quiet window and every terminal/release pose still render exact. A resize
 * (width/height or a changed linear transform that is not an affine session)
 * never enters this path. */
export type MotionAffineSessionFlags = {
  affineContentRoot?: string
  native?: boolean
  affine?: boolean
  fixedWindow?: boolean
  /** Clipped-board translation has its own phase atlas. Do not steal those samples. */
  clippedBoard?: boolean
  stopped: boolean
  bitmapPreviewOnly?: boolean
  nativePosePending?: boolean
}
export type MotionAffineSceneFlags = {
  checkerboard?: boolean
  grid?: boolean
  interactionLocalFootprint?: unknown
  interactionFixedMask?: unknown
  displayFilters?: unknown
  displayMaterialSource?: unknown
  displayImageSource?: unknown
  linearRetainedCapture?: unknown
  resolve?: unknown
  presentation?: unknown
  softwareRaster?: unknown
}
export type MotionAffineAdmission = {
  enabled: boolean
  terminal?: boolean
  forceExact?: boolean
  /** The already compiled capture covers the display. Callers measure the
   * texture window, not a window grown for a pose that has not been rasterized. */
  coversDisplay: boolean
  /** Set only while an older compile is still in flight. The displayed texture
   * still matches the compiled scene; the pointer must not wait for that compile. */
  compileInFlight?: boolean
  transforms: Readonly<Record<string, unknown>>
  session: MotionAffineSessionFlags
  scene: MotionAffineSceneFlags
}
export type MotionTranslationAdmission = MotionAffineAdmission & { pureTranslation: boolean }
/** The cached slot contains the whole capture. Moving it is valid only when
 * its visible content belongs strictly to the selected target and does not
 * sample a stationary backdrop. When a compiled capture scene is supplied,
 * offscreen sibling artboards culled from `compiledScene.nodes` do not block
 * reprojection of the single visible root or an isolated transparent-ancestor
 * layer. Check the immutable source once when opening the slot. */
export function affineContentRoot(
  document: DesignDocument,
  pageId: string,
  selection: readonly string[],
  compiledScene?: { nodes: Readonly<Record<string, unknown>> },
) {
  if (selection.length !== 1) return
  const page = document.pages.find(candidate => candidate.id === pageId)
  const target = selection[0]
  const node = document.nodes[target]
  if (!page || !node?.visible) return
  const allowedIds = new Set<string>()
  const isPageRoot = page.children.includes(target)
  if (isPageRoot) {
    if (!compiledScene && page.children.some(id => id !== target && document.nodes[id]?.visible)) return
  } else {
    if (!compiledScene) return
    const parents = new Map<string, string>()
    for (const candidate of Object.values(document.nodes)) {
      for (const child of candidate.children) parents.set(child, candidate.id)
    }
    let current = parents.get(target)
    let reachedRoot = false
    const seen = new Set<string>([target])
    while (current) {
      if (seen.has(current)) return
      seen.add(current)
      const anc = document.nodes[current]
      if (!anc?.visible || anc.clip || anc.mask || anc.maskType || anc.maskChain ||
          anc.fills.some(fill => fill.visible) || anc.strokes.some(stroke => stroke.visible) ||
          anc.effects.some(effect => effect.visible)) return
      allowedIds.add(current)
      if (page.children.includes(current)) { reachedRoot = true; break }
      current = parents.get(current)
    }
    if (!reachedRoot) return
  }
  const pending = [target]
  while (pending.length) {
    const id = pending.pop()!
    if (allowedIds.has(id)) return
    allowedIds.add(id)
    const current = document.nodes[id]
    if (!current) return
    if (!current.visible) continue
    if (!effectsAreKnown(current.effects) ||
        current.effects.some(effect => effect.visible && (effect.kind === 'glass' || effect.kind === 'background-blur'))) return
    for (const child of current.children) pending.push(child)
  }
  if (compiledScene) {
    const compiledIds = Object.keys(compiledScene.nodes)
    if (!Object.hasOwn(compiledScene.nodes, target)) return
    if (compiledIds.some(id => !allowedIds.has(id))) return
  }
  return target
}
function motionCaptureReprojectable(input: MotionAffineAdmission, gesture: boolean) {
  const session = input.session, scene = input.scene
  return gesture && input.enabled && !input.terminal && !input.forceExact && input.coversDisplay &&
    session.native === true && !session.stopped && !session.bitmapPreviewOnly &&
    (!session.nativePosePending || input.compileInFlight === true) &&
    session.affineContentRoot !== undefined && Object.hasOwn(input.transforms, session.affineContentRoot) &&
    Object.keys(input.transforms).length === 1 && !scene.checkerboard &&
    !scene.interactionLocalFootprint && !scene.interactionFixedMask &&
    !scene.displayFilters && !scene.displayMaterialSource && !scene.displayImageSource &&
    !scene.linearRetainedCapture && !scene.resolve && !scene.presentation && !scene.softwareRaster
}
/** Conservative admission: a single-selection, full-viewport native affine
 * capture whose cached pixels can be reprojected without structural surprises.
 * Anything else keeps the existing fresh-native-render-per-pose path. */
export function motionAffineEligible(input: MotionAffineAdmission): boolean {
  return motionCaptureReprojectable(input, input.session.affine === true && input.session.fixedWindow === true)
}
/** Pure translation of that same isolated capture. The linear part is unchanged,
 * so the cached device coverage only needs a composition translate. Resize,
 * clipped-board phase replay, and a baked page grid stay on the exact path.
 * Motion frames are a transient bilinear placement; quiet/release still rasterize. */
export function motionTranslationEligible(input: MotionTranslationAdmission): boolean {
  return motionCaptureReprojectable(input,
    input.pureTranslation && input.session.affine !== true && !input.session.clippedBoard && !input.scene.grid)
}
/** One armed quiet timer per worker. Re-arming replaces the previous timer, and
 * cancelling retires it, so a stale callback can never request an exact pose for
 * another session. The callback decides whether to schedule a frame. */
export class MotionAffineQuietWindow<S extends { slot: number }, P> {
  private armed?: { session: S; pose: P; timer: ReturnType<typeof setTimeout> }
  constructor(private readonly delayMs: number, private readonly onQuiet: (session: S, pose: P) => void) {}
  get session() { return this.armed?.session }
  arm(session: S, pose: P) {
    this.cancel()
    const timer = setTimeout(() => {
      if (this.armed?.session !== session) return
      this.armed = undefined
      this.onQuiet(session, pose)
    }, this.delayMs)
    this.armed = { session, pose, timer }
  }
  cancel(session?: S) {
    if (!this.armed || session && this.armed.session !== session) return
    clearTimeout(this.armed.timer)
    this.armed = undefined
  }
}
