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
  affineContentRoots?: readonly string[]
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
/** Return the selected page roots when the cached full-viewport capture's
 * visible content belongs exclusively to those moving roots (single or
 * multi-select) and does not sample a stationary backdrop. */
export function affineContentRoots(document: DesignDocument, pageId: string, selection: readonly string[]): readonly string[] | undefined {
  if (selection.length < 1 || new Set(selection).size !== selection.length) return
  const page = document.pages.find(candidate => candidate.id === pageId)
  if (!page) return
  const selected = new Set(selection)
  for (const id of selection) {
    if (!page.children.includes(id) || !document.nodes[id]?.visible) return
  }
  if (page.children.some(id => !selected.has(id) && document.nodes[id]?.visible)) return
  const pending = [...selection]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const node = document.nodes[id]
    if (!node) return
    if (!node.visible) continue
    if (!effectsAreKnown(node.effects) ||
        node.effects.some(effect => effect.visible && (effect.kind === 'glass' || effect.kind === 'background-blur'))) return
    for (const child of node.children) pending.push(child)
  }
  return [...selection]
}

/** The cached slot contains the whole capture. Moving it is valid only when
 * its visible content belongs to the selected root and does not sample a
 * stationary backdrop. Check the immutable source once when opening the slot. */
export function affineContentRoot(document: DesignDocument, pageId: string, selection: readonly string[]) {
  if (selection.length !== 1) return
  const roots = affineContentRoots(document, pageId, selection)
  return roots?.[0]
}
function motionCaptureReprojectable(input: MotionAffineAdmission, gesture: boolean) {
  const session = input.session, scene = input.scene
  const roots = session.affineContentRoots?.length
    ? session.affineContentRoots
    : session.affineContentRoot !== undefined
      ? [session.affineContentRoot]
      : undefined
  const keys = Object.keys(input.transforms)
  const rootsMatch = !!roots && keys.length === roots.length && roots.every(id => Object.hasOwn(input.transforms, id))
  return gesture && input.enabled && !input.terminal && !input.forceExact && input.coversDisplay &&
    session.native === true && !session.stopped && !session.bitmapPreviewOnly &&
    (!session.nativePosePending || input.compileInFlight === true) &&
    rootsMatch && !scene.checkerboard &&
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
