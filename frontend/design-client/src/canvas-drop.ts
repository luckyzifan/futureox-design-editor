import { allParents, apply, boxPoints, tryInverse, multiply, worldMatrix, type ParentMap } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { kernelFillWorld } from './kernel/picking'
import { interfacePreference, type UiMode } from './interface-preference'
import { deepSelectChord, ignoreAutoLayoutDragChord } from './figma-basic-ops'
import { shortcutPlatform } from './shortcut-profiles'
import { canNestSketchRoots } from './sketch-sections'
import { owningSiblingMask } from './mask-chain'
import { isProtectedPage } from './fig-document'
import { interactivePath } from './selection-hierarchy'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'
import { immutableDocument, projectedNode } from './immutable-document'
import { canReparentRoots } from './layer-drop'
import { poseDocumentSource } from './pose-document'

export type CanvasDropIndex = { document: string; page: string; parents: ParentMap; frames: { id:string; ancestors:string[] }[] }
const immutableIndexSources = new WeakMap<CanvasDropIndex, WeakRef<DesignDocument>>()
type DropFrameGeometry = { world: Matrix; inv: Matrix }
type DropFrameProof = DropFrameGeometry & { path: readonly DesignNode[] }
const dropFrameProofs = new WeakMap<CanvasDropIndex['frames'][number], DropFrameProof>()
/** A gesture fixes hierarchy eligibility. Geometry and visibility remain live:
 * moving layout children can resize their stationary parent frame. */
export function createCanvasDropIndex(doc: DesignDocument, page: string, parents: ParentMap = allParents(doc)): CanvasDropIndex {
  const frames: CanvasDropIndex['frames'] = []
  const seen = new Set<string>(), ancestors: string[] = []
  const visit = (id: string) => {
    const node = doc.nodes[id]
    if (!node || seen.has(id)) return
    seen.add(id)
    // Store paths for drop targets. Ordinary descendants can use the same
    // traversal stack, even in documents with many nested instance layers.
    if ((node.kind === 'frame' && !node.componentSet) || node.kind === 'section') frames.push({ id, ancestors: [...ancestors] })
    if (!node.children.length) return
    ancestors.push(id)
    for (const child of node.children) visit(child)
    ancestors.pop()
  }
  for (const id of doc.pages.find(p => p.id === page)?.children ?? []) visit(id)
  const index = {document:doc.id,page,parents,frames:frames.reverse()}
  if (immutableDocument(doc)) immutableIndexSources.set(index, new WeakRef(doc))
  return index
}

/** Reusing the frame list at release requires the same membership, node
 * kinds and paint order. A privately produced pose can change only matrices.
 * A mutable index source never acquires this proof by being frozen later. */
export function releaseDropIndex(index: CanvasDropIndex | undefined, document: DesignDocument, page: string) {
  if (!index || index.page !== page) return
  const source = immutableIndexSources.get(index)?.deref()
  if (source && (document === source || poseDocumentSource(source, document))) return index
}

function dropFrameGeometry(doc: DesignDocument, page: string, node: DesignNode, parents: ParentMap,
  entry?: CanvasDropIndex['frames'][number]): DropFrameGeometry | undefined {
  const saved = entry && dropFrameProofs.get(entry)
  if (entry && saved) {
    let id: string | undefined = node.id
    let i = saved.path.length - 1
    while (i >= 0 && id && doc.nodes[id] === saved.path[i]) {
      id = parents.get(id)
      i--
    }
    if (i < 0 && id === page && !doc.nodes[page]) return saved
    dropFrameProofs.delete(entry)
  }
  const path = interactivePath(doc, page, node.id, false, parents)
  if (!path.length || path.some(id => doc.nodes[id].instance || doc.nodes[id].instanceOrigin)) return
  const world = worldMatrix(doc, node.id, parents)
  const inv = tryInverse(world)
  if (!inv) return
  // The same frozen records and parent links prove visibility, eligibility and
  // the exact ordered affine operations. A page ID must terminate both walks.
  if (entry && immutableDocument(node) && !doc.nodes[page]) {
    const records = path.map(id => doc.nodes[id])
    if (records.every(immutableDocument)) dropFrameProofs.set(entry, { path: records, world, inv })
  }
  return { world, inv }
}

// A gesture can change mask transforms and chain breaks without replacing
// the frame index. Check the live mask only after a geometric hit.
function insideSiblingMask(doc: DesignDocument, parents: ParentMap, id: string, point: Point): boolean {
  const owner = owningSiblingMask(doc, parents.get(id), id)
  if (!owner || owner.self) return true
  const world = worldMatrix(doc, owner.mask.id, parents)
  return !!tryInverse(world) && kernelFillWorld(owner.mask, point, world, 1)
}

/** Frame-local geometry handles rotation. The optional gesture index avoids a
 * full scene walk on every pointermove; it never caches camera-space pixels. */
export function canvasDropFrame(doc: DesignDocument, page: string, roots: readonly string[], point: Point, force = false, index?: CanvasDropIndex,
  { pruneClippedRoots = false, allowOversize = false, detachedRoot, retainMembership = false, moveStart, sourceDoc, ignoreAutoLayout = false, uiMode: explicitUiMode }: { pruneClippedRoots?: boolean; allowOversize?: boolean; detachedRoot?: DesignNode; retainMembership?: boolean; moveStart?: Point; sourceDoc?: DesignDocument; ignoreAutoLayout?: boolean; uiMode?: UiMode } = {}): string | undefined {
  const gesture = index?.document === doc.id && index.page === page ? index : undefined
  const indexed = gesture ?? createCanvasDropIndex(doc, page)
  const moving=new Set(roots),parents=indexed.parents
  const uiMode = explicitUiMode ?? interfacePreference.getSnapshot().uiMode
  // An unpublished stroke uses page coordinates. Resolve just that root
  // directly so a pointer release never has to copy the document node map.
  const rootNode = (id: string) => detachedRoot?.id === id ? detachedRoot : doc.nodes[id]
  const sketchRoots = uiMode === 'sketch' ? roots.map(rootNode) : undefined
  // Published moving roots obey the same structural invariants as layer-tree
  // drops and Editor.reparentMany: never extract generated instance children,
  // create cyclic component dependencies, or nest components illegally.
  // Unpublished detached roots and rootless drops (files/images) keep geometry
  // placement only because they have no authored hierarchy yet.
  const checkStructure = roots.length > 0 && roots.every(id => !!projectedNode(doc, id))
  // Figma Sections sit on the page or inside another Section; they never
  // become children of a frame.
  const figmaSections = uiMode === 'figma' && roots.some(id => rootNode(id)?.kind === 'section')
  const eligibleFrame = (entry: CanvasDropIndex['frames'][number]) => {
    const n=doc.nodes[entry.id]
    if(!n || n.componentSet || moving.has(n.id) || entry.ancestors.some(id=>moving.has(id)))return
    if (figmaSections && n.kind !== 'section') return
    if (sketchRoots && !canNestSketchRoots(n, sketchRoots)) return
    const geometry = dropFrameGeometry(doc, page, n, parents, gesture ? entry : undefined)
    return geometry ? { n, ...geometry } : undefined
  }
  const memberExceedsFrame = (n: DesignNode, inv: Matrix, id: string) => {
    const child = rootNode(id), parent = parents.get(id)
    if (!child) return false
    // An existing child can be larger than its frame after rotation or because
    // it is clipped. Keeping it selected/dragged inside that frame must not
    // eject it to the page.
    if ((retainMembership || uiMode === 'sketch') && !detachedRoot && parent === n.id) return false
    const matrix = multiply(inv, child === detachedRoot ? child.transform : worldMatrix(doc, id, parents))
    const local = child.kind === 'group' && child !== detachedRoot
      ? selectionLocalBounds(doc, id)
      : { x: 0, y: 0, width: child.width, height: child.height }
    // Admission depends on authored axis lengths (including scale/mirroring),
    // not the rotation-inflated AABB or the source layer's previous parent.
    return Math.hypot(matrix[0], matrix[1]) * Math.abs(local.width) > n.width + 1e-9 ||
      Math.hypot(matrix[2], matrix[3]) * Math.abs(local.height) > n.height + 1e-9
  }
  if (retainMembership && !force && !ignoreAutoLayout && !detachedRoot && uiMode === 'figma' && roots.length) {
    const retainedTrack = retainedFigmaAutoLayoutTrack(doc, page, roots, point, parents, { force, detachedRoot, uiMode, sourceDoc })
    if (retainedTrack && (!checkStructure || canReparentRoots(doc, retainedTrack, roots, parents))) return retainedTrack
  }
  let lastRoot: string | undefined, outsideRoot = false
  for(const entry of indexed.frames) {
    if (pruneClippedRoots) {
      // The painter-ordered index keeps each page root's entries consecutive.
      // Its own clip rejects every nested drop target outside it.
      const rootId = entry.ancestors[0] ?? entry.id
      if (rootId !== lastRoot) {
        lastRoot = rootId
        const root = doc.nodes[rootId]
        outsideRoot = moving.has(rootId) || !!root?.clip && !kernelFillWorld(root, point, worldMatrix(doc, rootId, parents), 1)
      }
      if (outsideRoot) continue
    }
    const target = eligibleFrame(entry)
    if (!target) continue
    const { n, world, inv } = target
    const local = apply(inv, point)
    if(local.x<0||local.y<0||local.x>n.width||local.y>n.height)continue
    if(!kernelFillWorld(n,point,world,1))continue
    if (!insideSiblingMask(doc, parents, n.id, point) ||
        entry.ancestors.some(id => !insideSiblingMask(doc, parents, id, point))) continue
    if(entry.ancestors.some(id=>doc.nodes[id].clip&&!kernelFillWorld(doc.nodes[id],point,worldMatrix(doc,id,parents),1)))continue
    if(!force&&roots.some(id=>(!allowOversize || rootNode(id)?.children.length !== 0) && memberExceedsFrame(n,inv,id)))continue
    if (checkStructure && !canReparentRoots(doc, n.id, roots, parents)) continue
    // A Sketch group grabbed over an already-overlapping sibling frame is
    // being moved in its current parent, not entering a new drop target.
    if (uiMode === 'sketch' && !force && moveStart && retainMembership && roots.length === 1 &&
        rootNode(roots[0])?.kind === 'group' && n.kind === 'frame' && (!n.layout || n.layout.mode === 'none')) {
      const parentId = parents.get(roots[0])
      const parent = parentId ? doc.nodes[parentId] : undefined
      if (parent && parent.id !== n.id && parent.kind === 'frame' && (!parent.layout || parent.layout.mode === 'none') &&
          parents.get(n.id) === parent.id && kernelFillWorld(n, moveStart, world, 1) &&
          kernelFillWorld(parent, moveStart, worldMatrix(doc, parent.id, parents), 1) &&
          kernelFillWorld(parent, point, worldMatrix(doc, parent.id, parents), 1)) return parent.id
    }
    return n.id
  }
  // Sketch keeps a layer in its frame while its bounding box still intersects
  // that frame, even when the pointer itself has just crossed the edge. Only
  // while the pointer remains on the grabbed layer (or explicit membership
  // retention is requested) so a synthetic drop far from a stationary shape
  // still targets the frame under the pointer.
  if (uiMode === 'sketch' && !force && roots.length) {
    let fallbackLastRoot: string | undefined, fallbackOutsideRoot = false
    for (const entry of indexed.frames) {
      const n = doc.nodes[entry.id]
      if (!n || !roots.every(id => parents.get(id) === n.id)) continue
      if (pruneClippedRoots) {
        const rootId = entry.ancestors[0] ?? entry.id
        if (rootId !== fallbackLastRoot) {
          fallbackLastRoot = rootId
          const root = doc.nodes[rootId]
          fallbackOutsideRoot = moving.has(rootId) || !!root?.clip && !kernelFillWorld(root, point, worldMatrix(doc, rootId, parents), 1)
        }
        if (fallbackOutsideRoot) continue
      }
      const target = eligibleFrame(entry)
      if (!target) continue
      if (checkStructure && !canReparentRoots(doc, n.id, roots, parents)) continue
      if (!insideSiblingMask(doc, parents, n.id, point) ||
          entry.ancestors.some(id => !insideSiblingMask(doc, parents, id, point))) continue
      if (entry.ancestors.some(id => doc.nodes[id]?.clip && !kernelFillWorld(doc.nodes[id], point, worldMatrix(doc, id, parents), 1))) continue
      const { inv } = target
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
      let valid = true
      for (const id of roots) {
        const child = rootNode(id)
        if (!child) { valid = false; break }
        const matrix = multiply(inv, child === detachedRoot ? child.transform : worldMatrix(doc, id, parents))
        const box = child.kind === 'group' && child !== detachedRoot
          ? selectionLocalBounds(doc, id) : { x: 0, y: 0, width: child.width, height: child.height }
        for (const corner of boxPoints(box)) {
          const p = apply(matrix, corner)
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) { valid = false; break }
          left = Math.min(left, p.x); right = Math.max(right, p.x)
          top = Math.min(top, p.y); bottom = Math.max(bottom, p.y)
        }
        if (!valid) break
      }
      if (!valid) continue
      if (!(right >= -1e-9 && left <= n.width + 1e-9 && bottom >= -1e-9 && top <= n.height + 1e-9)) continue
      const local = apply(inv, point)
      const slop = 8
      if (local.x >= left - slop && local.x <= right + slop &&
          local.y >= top - slop && local.y <= bottom + slop) return n.id
    }
  }
}
/** Whether a live drag preview changed a selected layer's parent or sibling
 * order. Such structural previews must drive selection chrome even when the
 * presented pixels still describe the gesture start. */
export function moveStructureChanged(shown: DesignDocument, live: DesignDocument, page: string, ids: readonly string[]): boolean {
  if (shown === live || !ids.length) return false
  const shownParents = allParents(shown), liveParents = allParents(live)
  for (const id of ids) {
    const shownParent = shownParents.get(id), liveParent = liveParents.get(id)
    if (shownParent !== liveParent) return true
    const shownList = shownParent ? shown.nodes[shownParent]?.children : shown.pages.find(p => p.id === page)?.children
    const liveList = liveParent ? live.nodes[liveParent]?.children : live.pages.find(p => p.id === page)?.children
    if (!shownList || !liveList || shownList.length !== liveList.length ||
        shownList.some((child, index) => child !== liveList[index])) return true
  }
  return false
}
export function containingFrame(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)): string | undefined {
  const visited = new Set<string>([id])
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    if (visited.has(at)) return undefined
    visited.add(at)
    if (['frame', 'section'].includes(doc.nodes[at].kind)) return at
  }
  return undefined
}
/** A canvas move edits a member of a group/boolean in that container. Crossing
 * an enclosing frame must not silently extract it and append it above siblings.
 * Explicit forced placement and dragging a whole container still use frame drops. */
export function canvasMoveKeepsContainer(
  doc: DesignDocument,
  id: string,
  force: boolean,
  parents: ParentMap,
  uiMode: UiMode = interfacePreference.getSnapshot().uiMode,
): boolean {
  const parentId = parents.get(id)
  const parent = parentId ? doc.nodes[parentId] : undefined
  if (!parent || parent.kind === 'frame' || parent.kind === 'section') return false
  if (!force) return true
  // Sketch deep-select (⌘-drag) edits a member in place. Boolean operands and
  // mask-group members cannot be extracted without destroying their container.
  if (uiMode !== 'sketch') return false
  return !!parent.booleanOperation || !!owningSiblingMask(doc, parent.id, id)
}
/** In Figma mode, dragging in-flow children of a stack or grid
 * without the explicit reparent modifier (`force`) keeps ownership in that
 * track while the pointer remains inside the track itself or a contiguous
 * enclosing auto-layout ancestor (including adjacent nested tracks, #7372).
 * Crossing completely outside the enclosing auto layout, holding `force`
 * (Cmd on macOS / Ctrl on Windows & Linux), or using Sketch mode exits
 * retention so normal cross-container reparenting applies. */
export function retainedFigmaAutoLayoutTrack(
  doc: DesignDocument,
  page: string,
  roots: readonly string[],
  point: Point,
  parents: ParentMap = allParents(doc),
  { force = false, detachedRoot, uiMode = interfacePreference.getSnapshot().uiMode, sourceDoc }: {
    force?: boolean
    detachedRoot?: DesignNode
    uiMode?: UiMode
    sourceDoc?: DesignDocument
  } = {},
): string | undefined {
  if (uiMode !== 'figma' || force || detachedRoot || !roots.length) return undefined
  const trackId = parents.get(roots[0])
  if (!trackId) return undefined
  const track = doc.nodes[trackId]
  if (!track || track.kind !== 'frame' || track.componentSet ||
      !track.layout || track.layout.mode === 'none') return undefined
  if (roots.some(id => {
    if (parents.get(id) !== trackId) return true
    const n = doc.nodes[id]
    const authored = sourceDoc?.nodes[id] ?? n
    return !n || !authored || !!authored.sizing?.absolute || n.kind === 'slice' || n.kind === 'section'
  })) return undefined
  const trackPath = interactivePath(doc, page, trackId, false, parents)
  if (!trackPath.length || trackPath.some(id => doc.nodes[id]?.instance || doc.nodes[id]?.instanceOrigin)) return undefined
  if (trackPath.some(id => !insideSiblingMask(doc, parents, id, point))) return undefined
  for (let i = trackPath.length - 1; i >= 0; i--) {
    const containerId = trackPath[i]
    const container = doc.nodes[containerId]
    if (!container || container.kind !== 'frame' || container.componentSet) break
    if (containerId !== trackId && (!container.layout || container.layout.mode === 'none')) break
    const world = worldMatrix(doc, containerId, parents)
    const inv = tryInverse(world)
    if (!inv) return undefined
    const local = apply(inv, point)
    if (local.x < 0 || local.y < 0 || local.x > container.width || local.y > container.height) continue
    if (!kernelFillWorld(container, point, world, 1)) continue
    let clippedOut = false
    for (let j = 0; j < i; j++) {
      const outer = doc.nodes[trackPath[j]]
      if (outer?.clip && !kernelFillWorld(outer, point, worldMatrix(doc, outer.id, parents), 1)) {
        clippedOut = true
        break
      }
    }
    if (!clippedOut) return trackId
  }
  return undefined
}
export type InsideParentFrameOptions = {
  page?: string
  uiMode?: UiMode
  event?: { metaKey?: boolean; ctrlKey?: boolean }
  moveFromAnywhere?: boolean
  duplicating?: boolean
  preserveParent?: boolean
}
/** The pointer and source geometry are fixed for one sample. Siblings share
 * the same frame fill test, even when nested in different groups. */
export function insideParentFrame(doc: DesignDocument, selection: string | readonly string[], point: Point,
  parents: ParentMap = allParents(doc), options?: InsideParentFrameOptions): boolean {
  const ids = typeof selection === 'string' ? [selection] : selection
  if (!ids.length) return false
  if (options && !options.duplicating && !options.preserveParent && options.uiMode === 'figma' && options.page && ids.length) {
    const platform = shortcutPlatform()
    if (options.event && !options.moveFromAnywhere && ignoreAutoLayoutDragChord(options.event, platform, options.uiMode)) {
      return false
    }
    const force = !!options.event && !options.moveFromAnywhere &&
      deepSelectChord({ metaKey: !!options.event.metaKey, ctrlKey: !!options.event.ctrlKey }, platform)
    if (!force && retainedFigmaAutoLayoutTrack(doc, options.page, ids, point, parents, { force: false, uiMode: 'figma' })) {
      return true
    }
    if (force && ids.length === 1 && insideParentFrame(doc, ids, point, parents)) {
      const currentFrame = containingFrame(doc, ids[0], parents)
      const forcedTarget = canvasDropFrame(doc, options.page, ids, point, true, undefined, { allowOversize: true, retainMembership: true, uiMode: options.uiMode })
      if (forcedTarget && forcedTarget !== currentFrame) return false
    }
  }
  const tested = ids.length > 1 ? new Set<string>() : undefined
  for (const id of ids) {
    const frame = containingFrame(doc, id, parents)
    if (!frame) return false
    if (tested?.has(frame)) continue
    if (!kernelFillWorld(doc.nodes[frame], point, worldMatrix(doc, frame, parents), 1)) return false
    tested?.add(frame)
  }
  return true
}

/** Resolve the auto-layout container that should own a component insertion.
 * Pointer placement uses the deepest hit frame and walks outward to its first
 * eligible auto-layout ancestor; click placement without a pointer prefers the
 * selected auto-layout context. Materialized instance internals, locked paths
 * and component sets never become authored parents. */
export function autoLayoutInsertionParent(
  doc: DesignDocument,
  page: string,
  point: Point,
  selection?: readonly string[],
): string | undefined {
  if (isProtectedPage(doc, page)) return undefined
  const parents = allParents(doc)
  const eligible = (id: string | undefined): string | undefined => {
    const n = id ? doc.nodes[id] : undefined
    if (!id || !n || !['frame', 'section', 'group'].includes(n.kind) || n.componentSet || n.instance || n.instanceOrigin) return
    if (!n.layout || n.layout.mode === 'none') return
    const path = interactivePath(doc, page, id, false, parents)
    if (!path.length || path.some(at => doc.nodes[at]?.instance || doc.nodes[at]?.instanceOrigin)) return
    return id
  }
  if (selection?.length === 1) {
    const selected = doc.nodes[selection[0]]
    if (selected && interactivePath(doc, page, selected.id, false, parents).length) {
      const path: string[] = []
      const seen = new Set<string>()
      for (let at: string | undefined = selected.id; at && doc.nodes[at] && !seen.has(at); at = parents.get(at)) {
        seen.add(at)
        path.push(at)
      }
      if (!path.some(id => doc.nodes[id]?.instance || doc.nodes[id]?.instanceOrigin))
        for (const id of path) {
          const target = eligible(id)
          if (target) return target
        }
    }
  }
  const frame = canvasDropFrame(doc, page, [], point, false, undefined, { pruneClippedRoots: true })
  const seenFrame = new Set<string>()
  for (let at: string | undefined = frame; at && doc.nodes[at] && !seenFrame.has(at); at = parents.get(at)) {
    seenFrame.add(at)
    const target = eligible(at)
    if (target) return target
  }
  return undefined
}
