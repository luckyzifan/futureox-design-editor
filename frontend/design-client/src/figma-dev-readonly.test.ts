import { describe, expect, it } from 'vitest'
import { setDevStatus } from './dev-status'
import { Editor } from './engine'
import { blank, node } from './model'

describe('host read-only and Dev Mode mutation gate', () => {
  it('rejects design edits, allows the ready-for-dev toggle, and lets a file lock override it', () => {
    const doc = blank('只读')
    const rect = node('rectangle', 10, 10, 40, 40)
    doc.pages[0].children.push(rect.id)
    doc.nodes[rect.id] = rect
    const editor = new Editor(doc)
    try {
      editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
      expect(editor.change('删除', document => { document.pages[0].children = [] }).status).toBe('rejected')
      expect(editor.state.doc.pages[0].children).toEqual([rect.id])
      editor.setMutationRestriction(undefined, 'figma-dev')
      const frame = node('frame', 0, 0, 80, 80)
      expect(editor.change('添加画板', document => {
        document.nodes[frame.id] = frame
        document.pages[0].children.push(frame.id)
      }).status).toBe('committed')
      editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
      expect(setDevStatus(editor, [frame.id], 'ready').status).toBe('committed')
      expect(editor.state.doc.nodes[frame.id].devStatus).toBe('ready')
      editor.undo()
      expect(editor.state.doc.nodes[frame.id].devStatus).toBeUndefined()
      editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
      expect(setDevStatus(editor, [frame.id], 'ready').status).toBe('rejected')
      expect(editor.state.doc.nodes[frame.id].devStatus).toBeUndefined()
    } finally {
      editor.dispose()
    }
  })
})
