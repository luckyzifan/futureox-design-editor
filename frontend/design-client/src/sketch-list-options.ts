import type { Editor } from './engine'
import {
  MAX_LIST_AFFIX,
  MAX_LIST_START,
  validListAffix,
  validListBullet,
  validListNumberStyle,
  validListStart,
  type TextListNumberStyle,
} from './list-options'
import { commitPendingEdits } from './pending-edits'
import { applyWholeTextStyle } from './text'

export type SketchListOptionsValue = {
  kind: 'none' | 'bullet' | 'ordered'
  level: number
  start: number
  prefix: string
  suffix: string
  bullet: string
  numberStyle: TextListNumberStyle | ''
}

export function sketchListOptionsError(value: SketchListOptionsValue): string {
  if (!['none', 'bullet', 'ordered'].includes(value.kind)) return '列表类型无效'
  if (!Number.isInteger(value.level) || value.level < 0 || value.level > 4) return '嵌套层级需为 0–4'
  if (value.kind === 'none') return ''
  if (!validListAffix(value.prefix) || !validListAffix(value.suffix)) {
    return `列表前缀和后缀不能包含控制字符，且最多 ${MAX_LIST_AFFIX} 个字符`
  }
  if (value.kind === 'ordered') {
    if (!validListStart(value.start)) return `起始编号需为 1–${MAX_LIST_START} 的整数`
    if (value.numberStyle !== '' && !validListNumberStyle(value.numberStyle)) return '编号样式无效'
  } else if (value.bullet !== '' && !validListBullet(value.bullet)) {
    return '自定义项目符号需为 1–8 个可见字符'
  }
  return ''
}

export function applySketchListOptions(
  editor: Editor,
  targetIds: readonly string[],
  value: SketchListOptionsValue,
): boolean {
  const error = sketchListOptionsError(value)
  if (error) throw new Error(error)
  const doc = editor.state.doc
  const ids = targetIds.filter(id => doc.nodes[id]?.kind === 'text')
  if (!ids.length) throw new Error('请先选择需要设置列表选项的文字图层')
  const parents = editor.parentMap(doc)
  const isLockedInHierarchy = (id: string): boolean => {
    for (let current: string | undefined = id; current && doc.nodes[current]; current = parents.get(current)) {
      if (doc.nodes[current].locked) return true
    }
    return false
  }
  if (targetIds.some(id => doc.nodes[id] && isLockedInHierarchy(id))) {
    throw new Error('所选图层包含已锁定图层，无法修改列表选项')
  }
  const version = editor.state.version
  editor.updateProperties(ids, node => {
    if (value.kind === 'none') {
      applyWholeTextStyle(node, {
        list: undefined,
        listLevel: undefined,
        listStart: undefined, listStartOffset: undefined, checklistChecked: undefined, isFirstLineOfList: undefined,
        listPrefix: undefined,
        listSuffix: undefined,
        listBullet: undefined,
        listNumberStyle: undefined,
      })
      return
    }
    applyWholeTextStyle(node, {
      list: value.kind,
      listLevel: value.level > 0 ? value.level : undefined,
      listStartOffset: undefined, checklistChecked: undefined, isFirstLineOfList: undefined,
      listStart: value.kind === 'ordered' && value.start !== 1 ? value.start : undefined,
      listPrefix: value.prefix || undefined,
      listSuffix: value.suffix || undefined,
      listBullet: value.kind === 'bullet' && value.bullet ? value.bullet : undefined,
      listNumberStyle: value.kind === 'ordered' && value.numberStyle ? value.numberStyle : undefined,
    })
  }, '修改列表选项')
  return editor.state.version !== version
}

type ListOptionsRequest = { editor: Editor; id: number }
const listeners = new Set<(request: ListOptionsRequest) => void>()
let nextRequestId = 1

export function subscribeSketchListOptionsDialog(listener: (request: ListOptionsRequest) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function requestSketchListOptionsDialog(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
  const ids = editor.topSelection().filter(id => editor.state.doc.nodes[id]?.kind === 'text')
  if (!ids.length) return false
  const request = { editor, id: nextRequestId++ }
  for (const listener of [...listeners]) listener(request)
  return listeners.size > 0
}

export function sketchListOptionsValueFromStyle(style: {
  list?: 'bullet' | 'ordered' | 'checklist'
  listStartOffset?: number
  listLevel?: number
  listStart?: number
  listPrefix?: string
  listSuffix?: string
  listBullet?: string
  listNumberStyle?: TextListNumberStyle
} | undefined): SketchListOptionsValue {
  return {
    kind: style?.list === 'checklist' ? 'bullet' : style?.list ?? 'none',
    level: style?.listLevel ?? 0,
    start: style?.listStartOffset ?? style?.listStart ?? 1,
    prefix: style?.listPrefix ?? '',
    suffix: style?.listSuffix ?? '',
    bullet: style?.listBullet ?? '',
    numberStyle: style?.listNumberStyle ?? '',
  }
}
