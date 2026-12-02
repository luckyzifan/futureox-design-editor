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
