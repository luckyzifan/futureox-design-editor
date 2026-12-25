import { selectionLocalBounds } from './canvas-view'
import { allParents, apply, bounds, boxPoints, inverse, multiply, worldMatrix } from './geometry'
import { isActiveSiblingMask } from './mask-crop'
import type { Bounds, DesignDocument, Matrix } from './model'
import { transformRepeatPivot } from './repeat-transforms'

function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.x < b.x + b.width + 1e-9 && a.x + a.width > b.x - 1e-9 &&
    a.y < b.y + b.height + 1e-9 && a.y + a.height > b.y - 1e-9
}

/** A drawn Sketch frame or Figma section adopts only complete, positionable
 * siblings. Keep painter order and measure in the new frame's own coordinate
 * system, preserving any active mask chain that actually affects enclosed layers
 * without letting an unrelated mask elsewhere on the page block adoption. */
export function enclosedSketchFrameLayers(doc: DesignDocument, parentId: string, frameWorld: Matrix, width: number, height: number, section = false) {
  const parent = doc.nodes[parentId]
  const siblings = parent?.children ?? doc.pages.find(page => page.id === parentId)?.children ?? []
  if (parent?.layout && parent.layout.mode !== 'none') return []
  const parents = allParents(doc), frameInverse = inverse(frameWorld)
  const localBoxes = new Map<string, Bounds>()
  const enclosed = new Map<string, Matrix>()
  for (const id of siblings) {
    const node = doc.nodes[id]
    if (!node) continue
    const transform = multiply(frameInverse, worldMatrix(doc, id, parents))
    const corners = boxPoints(selectionLocalBounds(doc, id)).map(point => apply(transform, point))
    localBoxes.set(id, bounds(corners))
    if (!node.visible || node.locked || node.instanceOrigin || (!section && node.kind === 'section') || node.kind === 'slice') continue
    if (corners.every(({ x, y }) => x >= -1e-9 && y >= -1e-9 && x <= width + 1e-9 && y <= height + 1e-9)) {
      enclosed.set(id, transform)
    }
  }
  if (!enclosed.size) return []
  const excluded = new Set<string>()
  let activeMaskId: string | null = null
  let activeChain: string[] = []
  const flushChain = () => {
    if (!activeMaskId || activeChain.length <= 1) return
    const maskBox = localBoxes.get(activeMaskId)
    if (!maskBox) return
    // Only siblings whose bounds actually intersect the mask's bounds are
    // visually coupled to that mask chain; distant non-overlapping layers on
    // the page must not be blocked by an unrelated mask (#5021).
    const coupled = [activeMaskId, ...activeChain.slice(1).filter(id => {
      const box = localBoxes.get(id)
      return !!box && boundsOverlap(maskBox, box)
    })]
    if (coupled.length > 1 && coupled.some(id => enclosed.has(id)) && !coupled.every(id => enclosed.has(id))) {
      for (const id of coupled) excluded.add(id)
    }
  }
  for (const id of siblings) {
    const node = doc.nodes[id]
    if (!node) continue
    if (isActiveSiblingMask(node)) {
      flushChain()
      activeMaskId = id
      activeChain = [id]
    } else if (node.maskChain === 'break') {
      flushChain()
      activeMaskId = null
      activeChain = []
    } else if (activeMaskId) {
      activeChain.push(id)
    }
  }
  flushChain()
  return siblings.flatMap(id => {
    const transform = enclosed.get(id)
    return transform && !excluded.has(id) ? [{ id, transform }] : []
  })
}

const IDENTITY_MATRIX: Matrix = [1, 0, 0, 1, 0, 0]

/** Reparent every enclosed sibling into a freshly drawn Section or Sketch
 * Frame, translating both node transforms and any parent-space `repeat.pivot`
 * into the new container's coordinate system (#6523). */
export function adoptEnclosedFrameLayers(
  document: DesignDocument,
  source: DesignDocument,
  containerId: string | undefined,
  pageId: string,
  frameId: string,
) {
  const frame = document.nodes[frameId]
  const page = document.pages.find(item => item.id === pageId)
  if (!frame || !page) return
  const frameWorld = worldMatrix(document, frameId)
  const adopted = enclosedSketchFrameLayers(
    source,
    containerId ?? pageId,
    frameWorld,
    frame.width,
    frame.height,
    frame.kind === 'section',
  )
  if (!adopted.length) return
  const siblings = containerId ? document.nodes[containerId]?.children : page.children
  if (!siblings) return
  const oldParentWorld = containerId ? worldMatrix(source, containerId) : IDENTITY_MATRIX
  const toFrame = multiply(inverse(frameWorld), oldParentWorld)
  for (const { id, transform } of adopted) {
    const at = siblings.indexOf(id)
    if (at >= 0) siblings.splice(at, 1)
    frame.children.push(id)
    const child = document.nodes[id]
    if (!child) continue
    child.transform = transform
    if (child.repeat) child.repeat = transformRepeatPivot(child.repeat, toFrame)
    if (child.constraints) child.constraints = { ...child.constraints, referenceWidth: null, referenceHeight: null }
  }
}
