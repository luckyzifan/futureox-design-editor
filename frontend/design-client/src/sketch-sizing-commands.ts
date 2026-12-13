/** Sketch 2026.4.1 Size to Fill (both axes + Width/Height) & Width/Height Size to Fit. */
import { selectionParentBounds } from './canvas-view'
import type { Editor } from './engine'
import { multiply } from './geometry'
import { container, defaultSizing, type DesignDocument, type DesignNode } from './model'
import { resizedNode } from './selection-properties'

export const sketchSizingCommandIds = [
  'size-to-fill',
  'size-to-fill-width',
  'size-to-fill-height',
  'fit-frame-width',
  'fit-frame-height',
] as const

export type SketchSizingCommand = (typeof sketchSizingCommandIds)[number]

export function isSketchSizingCommand(command: string): command is SketchSizingCommand {
  return (sketchSizingCommandIds as readonly string[]).includes(command)
}

function isStackContainer(node: DesignNode | undefined): boolean {
  return node?.layout?.mode === 'horizontal' || node?.layout?.mode === 'vertical'
}

export function canSizeToFill(
  doc: DesignDocument,
  ids: readonly string[],
  parents: ReadonlyMap<string, string>,
): boolean {
  if (!ids.length) return false
  return ids.every(id => {
    const node = doc.nodes[id]
    if (!node || node.locked || node.instanceOrigin || node.kind === 'slice') return false
    const parentId = parents.get(id)
    if (!parentId) return false
    const parent = doc.nodes[parentId]
    // Top-level canvas nodes have a page as parent (not in doc.nodes); keep disabled.
    if (!parent || !container(parent) || parent.locked || parent.booleanOperation) return false
    return true
  })
}

export function sizeSelectionToFill(
  editor: Editor,
  axes: readonly ('width' | 'height')[] = ['width', 'height'],
): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  const ids = editor.topSelection()
  const parents = editor.parentMap(doc)
  if (!canSizeToFill(doc, ids, parents)) return false
  const fillWidth = axes.includes('width')
  const fillHeight = axes.includes('height')
  const label = fillWidth && fillHeight ? '调整为填充' : fillWidth ? '宽度调整为填充' : '高度调整为填充'

  const res = editor.change(label, draft => {
    for (const id of ids) {
      const target = draft.nodes[id]
      const parentId = parents.get(id)
      const parent = parentId ? draft.nodes[parentId] : undefined
      if (!target || !parent || target.locked || parent.locked) continue

      const inActiveStack = isStackContainer(parent) && !target.sizing?.absolute
      if (inActiveStack) {
        const nextSizing = { ...defaultSizing(), ...target.sizing }
        if (fillWidth) nextSizing.width = 'fill'
        if (fillHeight) nextSizing.height = 'fill'
        target.sizing = nextSizing
        continue
      }

      // Non-Stack container (Frame / Graphic / Group / Section) or Ignore-Stack child:
      // expand coordinates & size to fill parent inner bounds atomically.
      const targetW = Math.max(0.01, parent.width)
      const targetH = Math.max(0.01, parent.height)
      const [a, b, c, d, tx, ty] = target.transform
      const axisAligned = Math.abs(a - 1) < 1e-9 && Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9 && Math.abs(d - 1) < 1e-9

      if (axisAligned) {
        target.transform = [a, b, c, d, fillWidth ? 0 : tx, fillHeight ? 0 : ty]
        if (fillWidth) target.width = targetW
        if (fillHeight) target.height = targetH
      } else {
        const box = selectionParentBounds(draft, target.id, target.transform)
        const sx = fillWidth && box.width > 1e-9 ? targetW / box.width : 1
        const sy = fillHeight && box.height > 1e-9 ? targetH / box.height : 1
        const dx = fillWidth ? -box.x * sx : 0
        const dy = fillHeight ? -box.y * sy : 0
        const nextTransform = multiply([sx, 0, 0, sy, dx, dy], target.transform)
        const resized = resizedNode(target, nextTransform, axes)
        Object.assign(target, resized)
      }

      if (target.sizing) {
        const nextSizing = { ...defaultSizing(), ...target.sizing }
        if (fillWidth && nextSizing.width !== 'fixed') nextSizing.width = 'fixed'
        if (fillHeight && nextSizing.height !== 'fixed') nextSizing.height = 'fixed'
        target.sizing = nextSizing
      }
    }
  })
  return res.status === 'committed' || res.status === 'unchanged'
}
