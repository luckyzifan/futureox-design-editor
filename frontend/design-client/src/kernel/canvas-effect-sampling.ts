import type { DesignDocument, DesignNode } from '../model'
import { projectedNode } from '../immutable-document'

const filteredEffects = new Set(['blur', 'background-blur', 'shadow', 'inner-shadow', 'glass'])

/** Only reachable, visible page content can require the conservative filter
 * density policy. Hidden branches, other pages and detached definitions must
 * not turn every camera sample into a new exact-density raster plan.
 *
 * Keep offscreen effects conservative: authored geometry bounds do not include
 * their filter support, shadows or ancestor compositions. Excluding those from
 * a viewport requires a kernel-certified paint bound, not a raw node rectangle.
 * This changes scheduling eligibility only, never pixel density or effects. */
export function pageHasFilteredContent(
  document: Pick<DesignDocument, 'nodes' | 'pages'>,
  pageId: string,
): boolean {
  const pending = [...(document.pages.find(page => page.id === pageId)?.children || [])]
  const visited = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = projectedNode(document as DesignDocument, id)
    if (!node?.visible) continue
    // Authored instances/styles can acquire effects only during kernel
    // resolution. Without a resolved paint proof keep their exact policy,
    // even when an instance has no authored children of its own.
    if (node.instance || Object.keys(node.styleRefs || {}).length > 0) return true
    if (node.effects.some(effect => effect.visible && filteredEffects.has(effect.kind))) return true
    for (const child of node.children) pending.push(child)
  }
  return false
}

/** Sketch backdrop blurs use crop-anchored blur captures whose 1-LSB rounding
 * and peak intermediate surface footprint depend on the 512px tile lattice.
 * Ordinary shadows, layer blurs, Figma gradient blurs, and component instances
 * stay bit-exact under canonical-camera wholeViewportCommit. */
export function pageHasSketchBackdrop(
  document: Pick<DesignDocument, 'nodes' | 'pages'>,
  pageId: string,
): boolean {
  const pending = [...(document.pages.find(page => page.id === pageId)?.children || [])]
  const visited = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = projectedNode(document as DesignDocument, id)
    if (!node?.visible) continue
    if (node.effects.some(effect => effect.visible && effect.kind === 'background-blur' && effect.sketchBackdrop === true))
      return true
    for (const child of node.children) pending.push(child)
  }
  return false
}

/** Whole-view commits avoid changing the shadow crop during undo. They also
 * keep a selected texture from building the same overlapping displacement
 * fields once per neighbour. Sketch backdrops require the tile lattice. */
export function needsEffectViewport(
  filtered: boolean, sketchBackdrop: boolean, leaf: DesignNode | undefined, history: boolean,
): boolean {
  // A shadow or a multi-path vector on a filtered page can round one
  // channel differently in a local crop. Use the same camera for the
  // authored pose and its history entry. Keep ordinary leaf edits local.
  const compositeVector = leaf?.kind === 'vector' &&
    (leaf.children.length > 0 || leaf.effects.some(fx => fx.visible && fx.kind === 'shadow'))
  return !sketchBackdrop && (filtered && (history || compositeVector) ||
    !!leaf?.effects.some(fx => fx.visible && fx.kind === 'texture' && fx.texture?.clipToShape))
}

export function effectRepairBounds<T extends { x: number; y: number; w: number; h: number }>(
  damage: T | undefined | null, width: number, height: number, canonical: boolean,
) {
  return damage && canonical && width * height <= 4_194_304
    ? { x: 0, y: 0, w: width, h: height } : damage
}
