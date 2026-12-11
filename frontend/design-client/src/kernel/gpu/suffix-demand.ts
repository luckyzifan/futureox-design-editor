import { guardedPixelWindow } from './effect-region'
import { peekSceneIndex, type SceneIndex } from './scene-index'
import { rect, type GpuNode, type GpuScene, type Rect } from './types'

const fallbackSuffixParents = new WeakMap<GpuScene['nodes'], Map<string, { parent: GpuNode; isLast: boolean }>>()

function lookupSuffixParent(scene: GpuScene, childId: string, indexed: SceneIndex | undefined): GpuNode | undefined {
  if (indexed) {
    const parentId = indexed.parents.get(childId)
    if (parentId === undefined) return undefined
    const parent = scene.nodes[parentId]
    if (!parent || parent.children[parent.children.length - 1] !== childId) return undefined
    return parent
  }
  let map = fallbackSuffixParents.get(scene.nodes)
  if (!map) {
    map = new Map()
    for (const candidate of Object.values(scene.nodes)) {
      const len = candidate.children.length
      for (let i = 0; i < len; i++) {
        const cid = candidate.children[i]
        if (!map.has(cid)) map.set(cid, { parent: candidate, isLast: i === len - 1 })
      }
    }
    fallbackSuffixParents.set(scene.nodes, map)
  }
  const hit = map.get(childId)
  return hit?.isLast ? hit.parent : undefined
}

export function computeSuffixRequired(
  scene: GpuScene,
  scope: GpuNode,
  children: readonly string[],
  prefixCount: number,
): Uint8Array | undefined {
  const w = scene.interactionWindow
  if (!w || !Object.values(w).every(Number.isFinite) || w.w <= 0 || w.h <= 0) return undefined
  if (scope.passthrough || scope.mask || scope.maskId || scope.effects.some(e => e.visible)) return undefined
  // Verify no ancestor of scope has effects, passthrough, masks, or following siblings in O(depth).
  const indexed = peekSceneIndex(scene)
  const isRoot = indexed ? (id: string) => indexed.roots.has(id) : (id: string) => scene.roots.includes(id)
  let cur = scope.id, depth = 0
  while (!isRoot(cur)) {
    if (++depth > 8) return undefined
    const parent = lookupSuffixParent(scene, cur, indexed)
    if (!parent || parent.passthrough || parent.mask || parent.maskId ||
        parent.effects.some(e => e.visible)) return undefined
    cur = parent.id
  }
  if (scene.roots[scene.roots.length - 1] !== cur) return undefined
  // Backwards dependency closure over suffix children [prefixCount .. children.length - 1].
  // Track independent demand rects (not a single bounding union) so a wide backdrop
  // capture does not falsely pull in unrelated siblings in empty corners.
  const needs: Rect[] = [guardedPixelWindow(w)]
  const touches = (a: Rect, b: Rect) =>
    !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)
  const touchesAny = (r: Rect) => needs.some(n => touches(r, n))
  const required = new Uint8Array(children.length)
  for (let j = children.length - 1; j >= prefixCount; j--) {
    const top = scene.nodes[children[j]]
    if (!top) continue
    if (top.mask) return undefined
    if (top.opacity <= 0) continue
    if (!touchesAny(top.rect)) continue
    required[j] = 1
    const added: Rect[] = []
    const stack = [children[j]], seen = new Set<string>(stack)
    while (stack.length) {
      const node = scene.nodes[stack.pop()!]
      if (!node) continue
      if (node.captureReplay || node.textureReplay) return undefined
      for (const e of node.effects) {
        if (!e.visible) continue
        if (['shadow', 'inner-shadow', 'blur', 'gaussian-blur', 'color-controls'].includes(e.kind)) continue
        if (e.kind === 'background-blur' && !e.gradientBlur && !node.rotatedBackdropBounds && Number.isFinite(e.radius)) {
          const box = e.sketchBackdrop && node.backdropBox
            ? rect(node.backdropBox[0], node.backdropBox[1], node.backdropBox[2], node.backdropBox[3])
            : node.rect
          added.push(guardedPixelWindow(box))
          continue
        }
        return undefined
      }
      if (node.maskId && !seen.has(node.maskId)) { seen.add(node.maskId); stack.push(node.maskId) }
      for (const childId of node.children) {
        if (!seen.has(childId)) { seen.add(childId); stack.push(childId) }
      }
    }
    for (const box of added) needs.push(box)
  }
  return required
}
