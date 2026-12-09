import { allParents, apply, bounds, boxPoints, inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import { kernelFillWorld, pickingGeometryEpoch } from './kernel/picking'
import { interfacePreference } from './interface-preference'
import { canNestSketchRoots } from './sketch-sections'
import { interactivePath } from './selection-hierarchy'
import type { DesignDocument, DesignNode, Point } from './model'

/** Margin-widened world AABB of one entry's local [0,w]x[0,h] box. `refs` pins
 * the exact node objects of the worldMatrix parent walk (self plus every
 * parent-map ancestor): document producers are copy-on-write, so changed
 * geometry always re-identifies its node and a matching chain proves the box.
 * The picking epoch folds in font/kernel environment switches. */
type DropEntryBox = { epoch: object; refs: (DesignNode | undefined)[]; x0: number; y0: number; x1: number; y1: number }
export type CanvasDropIndex = { document: string; page: string; parents: ParentMap; frames: { id:string; ancestors:string[]; box?: DropEntryBox }[] }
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
    if (node.kind === 'frame' || node.kind === 'section') frames.push({ id, ancestors: [...ancestors] })
    if (!node.children.length) return
    ancestors.push(id)
    for (const child of node.children) visit(child)
    ancestors.pop()
  }
  for (const id of doc.pages.find(p => p.id === page)?.children ?? []) visit(id)
  return {document:doc.id,page,parents,frames:frames.reverse()}
}
/** Reject-only pre-cull: a point outside the margin-widened world AABB of the
 * frame's local rectangle also fails the exact local-box gate in the drop loop,
 * so skipping the entry keeps the returned frame bit-identical. Boxes are lazy
 * per entry and re-verified against the worldMatrix identity chain. Chains
 * beyond the worldMatrix depth limit never cache and never cull, so its exact
 * error still surfaces; non-finite boxes or points fail every comparison open. */
function dropEntrySurvives(doc: DesignDocument, index: CanvasDropIndex, entry: CanvasDropIndex['frames'][number], point: Point): boolean {
  const self = doc.nodes[entry.id]
  if (!self) return true
  const cached = entry.box
  if (cached && cached.epoch === pickingGeometryEpoch() && cached.refs[0] === self) {
    let at = 1, parent = index.parents.get(entry.id)
    while (parent && doc.nodes[parent] && doc.nodes[parent] === cached.refs[at]) { at++; parent = index.parents.get(parent) }
    // The walk ended exactly where worldMatrix's does: equal length proves the box.
    if ((!parent || !doc.nodes[parent]) && at === cached.refs.length)
      return !(point.x < cached.x0 || point.x > cached.x1 || point.y < cached.y0 || point.y > cached.y1)
  }
  const refs: (DesignNode | undefined)[] = [self]
  let at = 1, parent = index.parents.get(entry.id)
  while (parent && doc.nodes[parent] && at < 65) { refs.push(doc.nodes[parent]); at++; parent = index.parents.get(parent) }
  // Deeper than the worldMatrix depth limit: never cull, and cache nothing.
  if (parent && doc.nodes[parent]) { entry.box = undefined; return true }
  const world = worldMatrix(doc, entry.id, index.parents)
  const box = bounds(boxPoints({x:0,y:0,width:self.width,height:self.height}).map(p=>apply(world,p)))
  const margin = 1e-6 + 1e-9 * Math.max(1, Math.abs(box.x), Math.abs(box.y), Math.abs(box.x + box.width), Math.abs(box.y + box.height))
  const widened: DropEntryBox = { epoch: pickingGeometryEpoch(), refs, x0: box.x - margin, y0: box.y - margin, x1: box.x + box.width + margin, y1: box.y + box.height + margin }
  entry.box = widened
  return !(point.x < widened.x0 || point.x > widened.x1 || point.y < widened.y0 || point.y > widened.y1)
}
/** Frame-local geometry handles rotation. The optional gesture index avoids a
 * full scene walk on every pointermove; it never caches camera-space pixels.
 * A reject-only world-box pre-cull skips entries whose local rectangle cannot
 * contain the point; the exact checks below stay the sole verdict. */
export function canvasDropFrame(doc: DesignDocument, page: string, roots: readonly string[], point: Point, force = false, index?: CanvasDropIndex,
  { pruneClippedRoots = false, allowOversize = false }: { pruneClippedRoots?: boolean; allowOversize?: boolean } = {}): string | undefined {
  const indexed=index?.document===doc.id&&index.page===page?index:createCanvasDropIndex(doc,page)
  const moving=new Set(roots),parents=indexed.parents
  const sketchRoots = interfacePreference.getSnapshot().uiMode === 'sketch' ? roots.map(id => doc.nodes[id]) : undefined
  let lastRoot: string | undefined, outsideRoot = false
  for(const entry of indexed.frames) {
    if(!dropEntrySurvives(doc,indexed,entry,point))continue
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
    const n=doc.nodes[entry.id]
    if(!n || moving.has(n.id) || entry.ancestors.some(id=>moving.has(id)))continue
    if (sketchRoots && !canNestSketchRoots(n, sketchRoots)) continue
    const path=interactivePath(doc,page,n.id,false,parents)
    if(!path.length || path.some(id=>doc.nodes[id].instance || doc.nodes[id].instanceOrigin))continue
    const world=worldMatrix(doc,n.id,parents),inv=inverse(world),local=apply(inv,point)
    if(local.x<0||local.y<0||local.x>n.width||local.y>n.height)continue
    if(!kernelFillWorld(n,point,world,1))continue
    if(entry.ancestors.some(id=>doc.nodes[id].clip&&!kernelFillWorld(doc.nodes[id],point,worldMatrix(doc,id,parents),1)))continue
    if(!force&&!allowOversize&&roots.some(id=>{
      const child=doc.nodes[id],matrix=multiply(inv,worldMatrix(doc,id,parents))
      const size=bounds(boxPoints({x:0,y:0,width:child.width,height:child.height}).map(p=>apply(matrix,p)))
      return size.width>n.width+1e-9||size.height>n.height+1e-9
    }))continue
    return n.id
  }
}
export function containingFrame(doc: DesignDocument,id:string,parents:ParentMap=allParents(doc)):string|undefined {
  for(let at=parents.get(id);at&&doc.nodes[at];at=parents.get(at))if(['frame','section'].includes(doc.nodes[at].kind))return at
}
/** A canvas move edits a member of a group/boolean in that container. Crossing
 * an enclosing frame must not silently extract it and append it above siblings.
 * Explicit forced placement and dragging a whole container still use frame drops. */
export function canvasMoveKeepsContainer(doc:DesignDocument,id:string,force:boolean,parents:ParentMap):boolean {
  const parent=doc.nodes[parents.get(id)!]
  return !force && !!parent && parent.kind!=='frame' && parent.kind!=='section'
}
export function insideParentFrame(doc: DesignDocument,id:string,point:Point,parents:ParentMap=allParents(doc)):boolean {
  const frame=containingFrame(doc,id,parents)
  return !!frame&&kernelFillWorld(doc.nodes[frame],point,worldMatrix(doc,frame,parents),1)
}
