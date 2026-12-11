import type { DesignDocument, DesignNode, Matrix } from '../model'
import type { SceneEntry } from '../geometry'

type Translation = { x: number; y: number }
const unitTranslation = (m: Matrix) => m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 &&
  Number.isSafeInteger(m[4]) && Number.isSafeInteger(m[5])

function independent(node: DesignNode | undefined): node is DesignNode {
  return !!node?.visible && node.blend === 'normal' && node.opacity === 1 &&
    !node.mask && !node.maskType && !node.maskChain && !node.booleanOperation && !node.connector &&
    !node.instance && !node.instanceOrigin && !node.component && !node.componentSet && !node.componentKey &&
    !node.repeat && !node.constraints && !node.sizing && !node.spatial && !node.sketchFade &&
    (!node.layout || node.layout.mode === 'none') && !node.effects.some(e => e.visible) &&
    !Object.keys(node.bindings ?? {}).length && !Object.keys(node.variableModes ?? {}).length &&
    !Object.keys(node.styleRefs ?? {}).length && unitTranslation(node.transform)
}

/** A render-only interval, never an authored or history snapshot. A sole
 * neutral translating group may be folded into its frame once at capture.
 * Every child keeps its ID, order, and exact integer world coordinates. */
export function rigidSiblingSlice(doc: DesignDocument, pageId: string, ids: readonly string[], entries: readonly SceneEntry[]) {
  if (ids.length <= 16 || ids.length > 128 || doc.animations?.length || doc.colorManagement || doc.designSystem) return
  const page = doc.pages.find(p => p.id === pageId)
  const selected = new Set(ids)
  if (!page || selected.size !== ids.length || page.children.length > 16) return
  const first = entries.find(e => e.id === ids[0] && !e.hidden)
  const owner = first?.parent && doc.nodes[first.parent]
  if (!owner || !independent(owner) || owner.children.length > 4096 ||
      owner.kind !== 'group' && owner.kind !== 'frame') return
  const index = owner.children.findIndex(id => selected.has(id))
  const run = owner.children.slice(index, index + ids.length)
  if (index < 0 || run.length !== ids.length || new Set(run).size !== ids.length ||
      run.some(id => !selected.has(id)) || new Set(owner.children).size !== owner.children.length) return
  for (const id of owner.children) {
    const child = doc.nodes[id]
    if (!independent(child) || child.children.length || child.clip ||
        !['rectangle', 'ellipse'].includes(child.kind) || child.strokes.length ||
        child.fills.length !== 1 || child.fills[0].kind !== 'solid' || child.fills[0].blend !== 'normal' ||
        child.network || child.vectorGeometry) return
  }
  if (page.children.includes(owner.id))
    return { parent: owner, index, capture: doc, origin: owner.transform.slice(4) }
  if (owner.kind !== 'group' || owner.clip || owner.fills.length || owner.strokes.length) return
  const frame = page.children.map(id => doc.nodes[id]).find(n => n?.children.length === 1 && n.children[0] === owner.id)
  if (!independent(frame) || frame.kind !== 'frame') return
  const nodes = { ...doc.nodes, [frame.id]: { ...frame, children: owner.children } }
  delete nodes[owner.id]
  for (const id of owner.children) {
    const child = nodes[id], x = child.transform[4] + owner.transform[4], y = child.transform[5] + owner.transform[5]
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) return
    nodes[id] = { ...child, transform: [1, 0, 0, 1, x, y] }
  }
  return { parent: nodes[frame.id], index, capture: { ...doc, nodes },
    origin: [frame.transform[4] + owner.transform[4], frame.transform[5] + owner.transform[5]] }
}

/** Never translate a shared bitmap on behalf of a partial/non-rigid edit.
 * Absolute document poses must agree exactly. The display never snaps a pose. */
export function commonTranslation(ids: readonly string[], offsets: ReadonlyMap<string, Translation>) {
  const first = offsets.get(ids[0])
  return !!first && Number.isFinite(first.x) && Number.isFinite(first.y) && ids.every(id => {
    const d = offsets.get(id)
    return d?.x === first.x && d.y === first.y
  })
}

/** Canvas forms a patch as inverse(parent) * translation * world. With large
 * coordinates, subtracting the original positions again need not recover the
 * exact same delta for all siblings. Replay the producer arithmetic instead
 * of accepting nearby, but genuinely different, individual translations. */
export function verifiedWorldTranslation(doc: DesignDocument, ids: readonly string[], origin: readonly number[],
  patches: Readonly<Record<string, Partial<DesignNode>>>, shift: Matrix) {
  if (shift[0] !== 1 || shift[1] !== 0 || shift[2] !== 0 || shift[3] !== 1 ||
      !Number.isFinite(shift[4]) || !Number.isFinite(shift[5])) return false
  return ids.every(id => {
    const before = doc.nodes[id].transform, after = patches[id]?.transform
    return !!after && after[4] === (before[4] + origin[0] + shift[4]) - origin[0] &&
      after[5] === (before[5] + origin[1] + shift[5]) - origin[1]
  })
}
