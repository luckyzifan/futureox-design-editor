import { produceDocumentDraft } from './document-patch'
import type { DesignDocument, DesignNode } from './model'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

export { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

export function buildSmartLayoutModelJson(
  document: DesignDocument,
  node: DesignNode,
  axis: 0 | 1,
  anchor: 0 | 1 | 2,
  minSize: number,
  maxSize: number,
): string {
  const mainExtent = axis === 0 ? node.width : node.height
  const crossExtent = axis === 0 ? node.height : node.width
  const baseline = node.children.flatMap(childId => {
    const child = document.nodes[childId]
    if (!child) return []
    const main = axis === 0 ? child.transform[4] : child.transform[5]
    const size = axis === 0 ? child.width : child.height
    const cross = axis === 0 ? child.transform[5] : child.transform[4]
    const crossSize = axis === 0 ? child.height : child.width
    return [{
      id: childId,
      visible: child.visible,
      main,
      size,
      cross,
      crossSize,
      ...(child.kind === 'text' ? { text: child.text } : {}),
    }]
  })
  const visible = baseline.filter(item => item.visible).sort((a, b) => a.main - b.main)
  const gap = visible.length >= 2 ? visible[1].main - (visible[0].main + visible[0].size) : 0
  const leading = visible.length ? visible[0].main : 0
  const trailing = visible.length ? mainExtent - (visible[visible.length - 1].main + visible[visible.length - 1].size) : mainExtent
  return JSON.stringify({
    axis,
    anchor,
    minSize,
    maxSize,
    gap,
    leading,
    trailing,
    groupSize: mainExtent,
    crossExtent,
    baseline,
  })
}

/** A paused edit establishes new spacing for the next native Smart Layout solve.
 * The archive keeps its direction and limits; the normal Rust solver still owns all layout. */
export function rebasePausedSmartLayouts(before: DesignDocument, after: DesignDocument): DesignDocument {
  if (before === after || before.nodes === after.nodes) return after
  const updates = new Map<string, string>()
  for (const group of Object.values(after.nodes)) {
    const prior = before.nodes[group.id]
    if (!prior || group.graphic || group.instanceOrigin || (group.kind !== 'group' && group.kind !== 'frame')) continue
    if (group === prior && group.children.every(id => before.nodes[id] === after.nodes[id])) continue
    const raw = readSketchNodeBinding(after, group, 'sketchSmartLayout')
    if (!raw) continue
    let model
    try { model = JSON.parse(raw) } catch { continue }
    if (!model || !Array.isArray(model.baseline)) continue
    const { axis, anchor, minSize = 0, maxSize = 0 } = model
    if ((axis !== 0 && axis !== 1) || (anchor !== 0 && anchor !== 1 && anchor !== 2) ||
      ![minSize, maxSize, model.gap, model.leading, model.trailing, model.groupSize].every(Number.isFinite)) continue
    const measure = (doc: DesignDocument, node: DesignNode) => buildSmartLayoutModelJson(
      doc, node, axis, anchor, minSize, maxSize,
    )
    const next = measure(after, group)
    if (next !== raw && next !== measure(before, prior)) updates.set(group.id, next)
  }
  if (!updates.size) return after
  return produceDocumentDraft(after, draft => {
    for (const [id, receipt] of updates) setSketchNodeBinding(draft, draft.nodes[id], 'sketchSmartLayout', receipt)
  })
}
