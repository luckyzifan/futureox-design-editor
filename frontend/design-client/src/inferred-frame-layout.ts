import { translateRepeatPivot } from './repeat-transforms'
import { containerContentBounds } from './commands/selection-command'
import { rebaseNodeAnimations } from './animation-rebase'
import { frameCropPatches } from './selection-properties'
import { interfacePreference } from './interface-preference'
import { setLayoutProperties } from './layout-properties'
import { type DesignDocument, type DesignNode, defaultLayout, defaultSizing, node } from './model'
import { allParents, multiply, translate } from './geometry'

function firstOnTop(layout: DesignNode['layout'] | undefined) {
  return layout?.stackingOrder === 'first-on-top' ||
    (layout?.stackingOrder === undefined && layout?.reverseFlow === true)
}

export function applyInferredFrame(doc: DesignDocument, id: string, inferred: {direction:string;gap:number|null;padding:[number,number,number,number];bannerChildren:string[];flowOrder:string[]}) {
  if (inferred.direction !== 'horizontal' && inferred.direction !== 'vertical') return false
  const n=doc.nodes[id]
  const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  setLayoutProperties(n, { mode: inferred.direction, gap: inferred.gap ?? 0, padding: inferred.padding }, sketch)
  for(const child of inferred.bannerChildren) doc.nodes[child].sizing={...defaultSizing(),...doc.nodes[child].sizing,absolute:true}
  const flow=new Set(inferred.flowOrder);let at=0
  const order=firstOnTop(n.layout)?[...inferred.flowOrder].reverse():inferred.flowOrder
  n.children=n.children.map(id=>flow.has(id)?order[at++]:id)
  return true
}

/** A group's inspector size is its content union. Declared width/height can be
 * stale after import, so Shift+A / ⌘L must not turn that slack into padding. */
export function materializeGroupContent(doc: DesignDocument, id: string) {
  const target = doc.nodes[id]
  if (target.kind !== 'group' || !target.children.some(child => doc.nodes[child]?.visible)) return false
  const box = containerContentBounds(doc, id, allParents(doc))
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) return false
  const patches = frameCropPatches(doc, id, {
    transform: multiply(target.transform, translate(box.x, box.y)),
    width: Math.max(0.01, box.width),
    height: Math.max(0.01, box.height),
  })
  for (const [nodeId, patch] of Object.entries(patches)) Object.assign(doc.nodes[nodeId], patch)
  if (box.x !== 0 || box.y !== 0) {
    rebaseNodeAnimations(doc, target.children, translate(-box.x, -box.y))
  }
  return true
}

export type InferredHierarchyNode =
  | { kind: 'leaf'; id: string }
  | {
      kind: 'stack'
      direction: 'horizontal' | 'vertical'
      gap: number
      padding: [number, number, number, number]
      bounds: [number, number, number, number]
      children: InferredHierarchyNode[]
    }

function collectHierarchyLeaves(h: InferredHierarchyNode, into: Set<string>) {
  if (h.kind === 'leaf') into.add(h.id)
  else for (const child of h.children) collectHierarchyLeaves(child, into)
}

const GENERIC_DEFAULT_SHAPE_NAME = /^(切片|画板|画框|分区|编组|矩形|椭圆|多边形|星形|直线|矢量|文字|自动布局|层叠|Slice|Frame|Artboard|Section|Group|Rectangle|Ellipse|Oval|Polygon|Star|Line|Vector|Text|Auto layout|Stack)(\s+\d+)?$/i

export function autoLayoutWrapperName(singleTarget: DesignNode | undefined, fallback: string): string {
  const trimmed = singleTarget?.name?.trim() ?? ''
  if (trimmed.length > 0 && trimmed.length <= 200 && !GENERIC_DEFAULT_SHAPE_NAME.test(trimmed)) return trimmed
  return fallback
}

export function applyInferredHierarchyToFrame(doc: DesignDocument, frameId: string, rootTree: InferredHierarchyNode | null) {
  if (!rootTree || rootTree.kind !== 'stack') return false
  const rootFrame = doc.nodes[frameId]
  if (!rootFrame) return false
  const participating = new Set<string>()
  collectHierarchyLeaves(rootTree, participating)
  const preserved = rootFrame.children.filter(cid => !participating.has(cid))

  const materialize = (item: InferredHierarchyNode, originX: number, originY: number): string => {
    if (item.kind === 'leaf') {
      const leaf = doc.nodes[item.id]
      if (leaf) {
        if (leaf.repeat) leaf.repeat = translateRepeatPivot(leaf.repeat, -originX, -originY)
        leaf.transform = [
          leaf.transform[0],
          leaf.transform[1],
          leaf.transform[2],
          leaf.transform[3],
          leaf.transform[4] - originX,
          leaf.transform[5] - originY,
        ]
        if (originX !== 0 || originY !== 0) {
          rebaseNodeAnimations(doc, [item.id], translate(-originX, -originY))
        }
      }
      return item.id
    }
    const [bx, by, bw, bh] = item.bounds
    const sub = node('frame', bx - originX, by - originY, Math.max(1, bw), Math.max(1, bh))
    const en = interfacePreference.getSnapshot().locale === 'en'
    sub.name = item.direction === 'horizontal' ? (en ? 'Auto layout row' : '自动布局行') : (en ? 'Auto layout column' : '自动布局列')
    sub.fills = []
    sub.strokes = []
    sub.effects = []
    sub.clip = false
    const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
    setLayoutProperties(sub, {
      mode: item.direction,
      gap: item.gap,
      padding: item.padding,
      ...(sketch ? { stackingOrder: 'first-on-top' as const } : {}),
    }, sketch)
    sub.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const children = item.children.map(child => materialize(child, bx, by))
    sub.children = sketch ? children.reverse() : children
    doc.nodes[sub.id] = sub
    return sub.id
  }

  const sketchRoot = interfacePreference.getSnapshot().uiMode === 'sketch'
  setLayoutProperties(rootFrame, {
    mode: rootTree.direction,
    gap: rootTree.gap,
    padding: rootTree.padding,
    ...(sketchRoot && (!rootFrame.layout || rootFrame.layout.mode === 'none')
      ? { stackingOrder: 'first-on-top' as const }
      : {}),
  }, sketchRoot)
  const flowChildren = rootTree.children.map(child => materialize(child, 0, 0))
  if (firstOnTop(rootFrame.layout)) flowChildren.reverse()
  rootFrame.children = [...flowChildren, ...preserved]
  return true
}
