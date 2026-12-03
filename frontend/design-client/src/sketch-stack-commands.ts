import { sketchReservesSpace } from './sketch-container-sizing'
import { displayedLayerChildren } from './layer-order'
import { lockedSelectionIds } from './canvas-menu-model'
import type { Editor } from './engine'
import { setAbsolutePositioning, setLayoutProperties } from './layout-properties'
import type { AutoLayout, DesignNode } from './model'

const stackEdits = {
  'sketch-stack-horizontal': { mode: 'horizontal' },
  'sketch-stack-vertical': { mode: 'vertical' },
  'sketch-stack-main-start': { justify: 'start' },
  'sketch-stack-main-center': { justify: 'center' },
  'sketch-stack-main-end': { justify: 'end' },
  'sketch-stack-main-between': { justify: 'space-between' },
  'sketch-stack-main-evenly': { justify: 'space-evenly' },
  'sketch-stack-main-around': { justify: 'space-around' },
  'sketch-stack-cross-start': { align: 'start' },
  'sketch-stack-cross-center': { align: 'center' },
  'sketch-stack-cross-end': { align: 'end' },
} as const satisfies Record<string, Partial<AutoLayout>>

export type SketchStackCommand = keyof typeof stackEdits | 'sketch-ignore-stack'
export const sketchStackCommandIds = [...Object.keys(stackEdits), 'sketch-ignore-stack'] as SketchStackCommand[]
export function isSketchStackCommand(command: string): command is SketchStackCommand {
  return command === 'sketch-ignore-stack' || Object.hasOwn(stackEdits, command)
}

function isStack(node: DesignNode | undefined) {
  return node?.layout?.mode === 'horizontal' || node?.layout?.mode === 'vertical'
}

export function editSketchStack(editor: Editor, command: SketchStackCommand) {
  const { doc } = editor.state
  const ids = editor.topSelection()
  if (!ids.length || lockedSelectionIds(editor).length || ids.some(id => doc.nodes[id].instanceOrigin)) return
  if (command === 'sketch-ignore-stack') {
    const parents = editor.parentMap()
    if (!ids.every(id => isStack(doc.nodes[parents.get(id)!]))) return
    const ignore = ids.some(id => !doc.nodes[id].sizing?.absolute)
    editor.updateProperties(ids, node => setAbsolutePositioning(node, ignore), '切换忽略层叠')
    return
  }
  if (!ids.every(id => isStack(doc.nodes[id]) && !doc.nodes[id].instance)) return
  editor.updateProperties(ids, node => setLayoutProperties(node, stackEdits[command], true), '修改层叠布局')
}

/** Move through the layout in visual order, keeping independent and hidden
 * children in their storage slots. undefined delegates to ordinary movement.
 * Empty plans (including a cross-axis key) must not unpin a stack item. */
export function sketchStackArrowPlan(editor: Editor, key: string, edge: boolean): Map<string, string[]> | undefined {
  const { doc } = editor.state
  const parents = editor.parentMap()
  const selected = new Set(editor.topSelection())
  const stacks = new Set<string>()
  for (const id of selected) {
    const parent = parents.get(id)
    if (!parent || !isStack(doc.nodes[parent]) || doc.nodes[id].sizing?.absolute) return
    stacks.add(parent)
  }
  const plans = new Map<string, string[]>()
  if (lockedSelectionIds(editor).length || [...selected].some(id => doc.nodes[id].instanceOrigin)) return plans
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
  const towardEnd = key === 'ArrowRight' || key === 'ArrowDown'
  for (const id of stacks) {
    const parent = doc.nodes[id]
    if (parent.instance || parent.instanceOrigin || horizontal !== (parent.layout!.mode === 'horizontal')) continue
    const items = parent.children.filter(child => !doc.nodes[child].sizing?.absolute &&
      (doc.nodes[child].visible || sketchReservesSpace(doc, doc.nodes[child])))
    const slots = new Set(items)
    let order = displayedLayerChildren(parent, items, true)
    if (towardEnd) order.reverse()
    if (edge) order = [...order.filter(child => selected.has(child)), ...order.filter(child => !selected.has(child))]
    else for (let i = 1; i < order.length; i++) {
      if (selected.has(order[i]) && !selected.has(order[i - 1])) [order[i - 1], order[i]] = [order[i], order[i - 1]]
    }
    const storage = displayedLayerChildren(parent, towardEnd ? order.reverse() : order, true)
    if (storage.every((child, i) => child === items[i])) continue
    let cursor = 0
    plans.set(id, parent.children.map(child => slots.has(child) ? storage[cursor++] : child))
  }
  return plans
}
