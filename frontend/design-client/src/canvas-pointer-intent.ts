import type { Bounds, DesignDocument, DesignNode, Point } from './model'
import { contains, pointInContours, segmentDistance } from './geometry'
import { interactivePath } from './selection-hierarchy'

/** A title is canvas chrome outside the authored shape's hit bounds. It may
 * target only a visible, unlocked frame/section belonging to this page. */
export function frameTitleHit(document:DesignDocument,page:string,id:string|null|undefined):string|null {
  if(!id)return null
  const n=document.nodes[id]
  return n&&['frame','section'].includes(n.kind)&&interactivePath(document,page,id).length?id:null
}

/** Owned canvas title chrome: the text label or the section capsule behind it. */
export function frameTitleTargetId(target: Element | null | undefined): string | null {
  if (!target) return null
  const title = target.closest('[data-frame-title]')?.getAttribute('data-frame-title')
  if (title) return title
  return target.closest('[data-section-chip]')?.getAttribute('data-section-chip') ?? null
}

export type SelectionPointerIntent = {
  /** Selection used while the pointer is held, including when a drag starts. */
  selection: string[]
  /** Apply only after a click release. Null means pointerdown already applied it. */
  clickSelection: string[] | null
}

/** A selected group's transparent interior still belongs to its drag frame.
 * Keep click-through deferred until release so a drag cannot move a backing
 * layer. Deep/additive selection and read-only feedback retain normal picking.
 */
export function selectedGroupDragIntent(
  group: Pick<DesignNode, 'id' | 'kind' | 'visible' | 'locked'> | null,
  hit: string | null,
  options: { inside: boolean; deep: boolean; additive: boolean; readOnly: boolean },
): SelectionPointerIntent | null {
  if (!group || group.kind !== 'group' || !group.visible || group.locked ||
      !options.inside || options.deep || options.additive || options.readOnly) return null
  return { selection: [group.id], clickSelection: hit === group.id ? null : hit ? [hit] : [] }
}

const THIN_SELECTION_PX = 8
const SELECTION_SLOP_PX = 6

type PaintedNode = Pick<DesignNode, 'id' | 'visible' | 'locked'> & {
  kind?: DesignNode['kind']
  fills?: readonly { visible?: boolean; opacity?: number }[]
  strokes?: readonly unknown[]
}
function hollowSelectedNode(node: PaintedNode): boolean {
  const hasFills = Array.isArray(node.fills)
  const hasStrokes = Array.isArray(node.strokes)
  if (!hasFills && !hasStrokes) return false
  const filled = hasFills && node.fills!.some(paint => paint && paint.visible !== false && (paint.opacity ?? 1) > 0)
  return !filled
}

function screenThickness(corners: readonly Point[], zoom: number): number {
  if (corners.length < 2 || !(zoom > 0)) return Infinity
  const edge = (index: number) => {
    const a = corners[index], b = corners[(index + 1) % corners.length]
    return Math.hypot(b.x - a.x, b.y - a.y) * zoom
  }
  return Math.min(edge(0), edge(1))
}

function screenDistanceToQuad(corners: readonly Point[], point: Point, zoom: number): number {
  let nearest = Infinity
  for (let index = 0; index < corners.length; index++)
    nearest = Math.min(nearest, segmentDistance(point, corners[index], corners[(index + 1) % corners.length]) * zoom)
  return nearest
}

/** A selected group owns its selection box for hover as well as presses. A
 * backing layer visible through its transparent interior is only a deferred
 * click target, never a hover outline around the selection. */
export function selectedGroupHoverHit(
  group: Pick<DesignNode, 'id' | 'kind' | 'visible' | 'locked'> | null,
  hit: string | null,
  options: { inside: boolean; deep: boolean },
): string | null {
  if (!group || group.kind !== 'group' || !group.visible || group.locked ||
      !options.inside || options.deep || !hit || hit === group.id) return hit
  return group.id
}

/** An already selected layer keeps the drag. Overlapping text, and any hit
 * within the slop of a thin bar, is only applied if the pointer never moves.
 * A shallow pick over a selected leaf may resolve to an unrelated group
 * through its transparent interior or above an image. Defer that click too.
 * Deep, additive and read-only presses keep the normal hit. Groups use the
 * hollow-group rule instead. */
export function selectedOwnedDragIntent(
  node: PaintedNode | null,
  hit: string | null,
  hitKind: string | null,
  corners: readonly Point[],
  point: Point,
  zoom: number,
  options: { deep: boolean; additive: boolean; readOnly: boolean; hitBehind?: boolean; paintedHit?: boolean },
): SelectionPointerIntent | null {
  if (!node || node.kind === 'group' || !node.visible || node.locked || options.deep || options.additive || options.readOnly) return null
  if (corners.length < 4 || !(zoom > 0)) return null
  const inside = pointInContours(point, [corners as Point[]])
  const thickness = screenThickness(corners, zoom)
  const thin = thickness < THIN_SELECTION_PX
  const slop = thin ? Math.max(SELECTION_SLOP_PX, (THIN_SELECTION_PX - thickness) / 2) : 0
  const near = thin && screenDistanceToQuad(corners, point, zoom) <= slop
  // Sketch paints centred strokes outside the authored path bounds. A press on
  // the selected layer's own painted geometry still owns the drag even when
  // that edge lies outside its selection quad and overlaps an adjacent layer.
  if (!inside && !near && !options.paintedHit) return null
  if (hit === null || hit === node.id) return { selection: [node.id], clickSelection: null }
  const groupOverLeaf = hitKind === 'group' && node.kind !== 'frame' && node.kind !== 'section' && node.kind !== 'slice'
  // Explicit paint order from Canvas owns the background-sibling case. Direct
  // callers without a scene can still identify an unfilled/stroke-only target.
  const backingHit = node.kind !== 'frame' && node.kind !== 'section' && node.kind !== 'slice' &&
    (options.hitBehind === true || (options.hitBehind === undefined && hollowSelectedNode(node)))
  if (hitKind === 'text' || groupOverLeaf || thin || backingHit || options.paintedHit) return { selection: [node.id], clickSelection: [hit] }
  return null
}

/** An already selected child keeps its drag target in transparent parts of
 * its outline. A painted ancestor is only a deferred click target there;
 * foreground siblings and explicit deep/additive picking retain normal rules. */
export function selectedChildDragIntent(
  child: (Pick<DesignNode, 'id' | 'visible' | 'locked'> & {
    fills?: readonly { visible?: boolean; opacity?: number }[]
    strokes?: readonly unknown[]
  }) | null,
  hit: string | null,
  ancestors: readonly string[],
  options: { inside: boolean; deep: boolean; additive: boolean; readOnly: boolean; hitBehind?: boolean },
): SelectionPointerIntent | null {
  if (!child || !child.visible || child.locked || !ancestors.length || !options.inside ||
      options.deep || options.additive || options.readOnly) return null
  const backingHit = options.hitBehind === true || (options.hitBehind === undefined && hollowSelectedNode(child))
  if (hit !== null && !ancestors.includes(hit) && !backingHit) return null
  return { selection: [child.id], clickSelection: hit ? [hit] : [] }
}

/** The current multi-selection frame owns every point inside it, including
 * gaps between the selected layers. */
export function multiSelectionContains(
  point: Point,
  selection: readonly string[],
  corners: readonly Point[],
  box: Bounds,
  sharedFrame: boolean,
): boolean {
  if (selection.length < 2) return false
  return sharedFrame ? pointInContours(point, [corners as Point[]]) : contains(box, point)
}

/** Defer destructive selection changes until a click is distinguishable from a
 * drag. In particular, Shift can constrain an existing selection's movement. */
export function selectionPointerDown(
  current: readonly string[],
  hit: string | null,
  additive: boolean,
  insideSelectionGap = false,
  /** Ancestors and descendants of the hit. Additive picking replaces those
   * instead of ever keeping a container next to its own child. */
  family: ReadonlySet<string> = new Set(),
): SelectionPointerIntent {
  if(hit===null && !additive && insideSelectionGap && current.length>1)
    return {selection:[...current],clickSelection:[]}
  if (hit === null) return { selection: additive ? [...current] : [], clickSelection: null }
  if (!current.includes(hit))
    return { selection: additive ? [...current.filter(id => !family.has(id)), hit] : [hit], clickSelection: null }
  return {
    selection: [...current],
    clickSelection: additive ? current.filter(id => id !== hit) : current.length > 1 ? [hit] : null,
  }
}

/** Coordinates and threshold are CSS screen pixels, independent of zoom/DPR.
 * The default 3 px is Forma's product threshold, not a measured Figma value.
 * Once dragging starts, returning to the origin cannot turn it into a click. */
export function dragThresholdPassed(start: Point, now: Point, alreadyMoved: boolean, threshold = 3): boolean {
  if (alreadyMoved) return true
  if (!Number.isFinite(threshold) || threshold < 0 ||
    ![start.x, start.y, now.x, now.y].every(Number.isFinite)) return false
  const distance = Math.hypot(now.x - start.x, now.y - start.y)
  return distance > 0 && distance >= threshold
}

/** Explicit paint-order comparison: a hit earlier in the scene is behind the
 * selected layer and may only become a deferred click target. */
export function selectedHitBehind(entries: readonly { id: string }[] | null | undefined, selectedId: string | null | undefined, hit: string | null): boolean {
  if (!entries || !selectedId || !hit) return false
  let selectedRank = -1, hitRank = -1
  for (let index = 0; index < entries.length; index++) {
    const id = entries[index].id
    if (id === selectedId) selectedRank = index
    if (id === hit) hitRank = index
  }
  return selectedRank >= 0 && hitRank >= 0 && hitRank < selectedRank
}
