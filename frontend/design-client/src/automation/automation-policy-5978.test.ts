import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { changeAnnotation, changeComment, changeDevStatus } from '../editor-mutation-policy'
import { createEditorDesignAutomation } from './index'

const cleanups: Array<() => void> = []
afterEach(() => cleanups.splice(0).reverse().forEach(fn => fn()))

function fixture() {
  const document = blank('Dev mode policy')
  const rect = node('rectangle', 10, 20, 30, 40)
  document.nodes[rect.id] = rect
  document.pages[0].children.push(rect.id)
  const editor = new Editor(document)
  cleanups.push(() => editor.dispose())
  const api = createEditorDesignAutomation(editor)
  cleanups.push(() => api.dispose())
  const call = (method: string, params: Record<string, unknown> = {}) => api.execute({
    method, params, expectedRevision: editor.state.version,
    documentId: editor.state.doc.id, session: editor.sessionGeneration,
  })
  return { editor, api, rect, call }
}

describe('#5978 host-owned Dev Mode mutation exemptions', () => {
  it('rejects batch.apply with a spoofed allowed label in Figma Dev Mode readOnly', () => {
    const { editor, rect, call } = fixture()
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    const created = '11111111-1111-4111-8111-111111111111'
    const create = call('batch.apply', {
      label: '添加标注',
      operations: [{ method: 'node.create', params: { id: created, kind: 'frame', x: 0, y: 0, width: 100, height: 100 } }],
    })
    expect(create.ok).toBe(false)
    expect(editor.state.doc.nodes[created]).toBeUndefined()
    const mutate = call('batch.apply', {
      label: '添加标注',
      operations: [
        { method: 'node.update', params: { ids: [rect.id], patch: { name: 'Bypassed' } } },
        { method: 'node.delete', params: { ids: [rect.id] } },
      ],
    })
    expect(mutate.ok).toBe(false)
    expect(editor.state.doc.nodes[rect.id]?.name).toBe(rect.name)
  })

  it('does not let a spoofed history label bypass undo/redo readOnly gating', () => {
    const { editor, rect, call } = fixture()
    expect(call('batch.apply', {
      label: '添加标注',
      operations: [{ method: 'node.update', params: { ids: [rect.id], patch: { name: 'Labeled automation edit' } } }],
    }).ok).toBe(true)
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    const undo = call('history.undo')
    expect(undo.ok).toBe(false)
    expect(editor.state.doc.nodes[rect.id].name).toBe('Labeled automation edit')
  })

  it('keeps trusted annotation, comment and handoff-status commands usable in Dev Mode', () => {
    const { editor, rect } = fixture()
    const frame = node('frame', 0, 0, 100, 100)
    editor.change('Seed frame', doc => { doc.nodes[frame.id] = frame; doc.pages[0].children.push(frame.id) })
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    editor.change('添加标注', doc => { doc.reviews = [] })
    expect(editor.state.doc.reviews).toBeUndefined()
    const annotation = changeAnnotation(editor, '添加标注', doc => {
      ;(doc.reviews ??= []).push({ id: 'annotation-1', pageId: doc.pages[0].id, nodeId: rect.id,
        position: { x: 0, y: 0 }, kind: 'annotation', resolved: false,
        messages: [{ id: 'message-1', author: 'Tester', text: 'Dev note', createdAt: 1 }] })
    })
    expect(annotation.status).toBe('committed')
    expect(editor.state.doc.reviews).toHaveLength(1)
    const comment = changeComment(editor, '回复本地评论', doc => {
      doc.reviews![0].messages.push({ id: 'message-2', author: 'Tester', text: 'Follow up', createdAt: 2 })
    })
    expect(comment.status).toBe('committed')
    expect(editor.state.doc.reviews![0].messages).toHaveLength(2)
    const status = changeDevStatus(editor, '标记待开发', doc => { doc.nodes[frame.id].devStatus = 'ready' })
    expect(status.status).toBe('committed')
    expect(editor.state.doc.nodes[frame.id].devStatus).toBe('ready')
    editor.undo()
    expect(editor.state.doc.nodes[frame.id].devStatus).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.reviews![0].messages).toHaveLength(1)
    editor.redo()
    expect(editor.state.doc.reviews![0].messages).toHaveLength(2)
    editor.redo()
    expect(editor.state.doc.nodes[frame.id].devStatus).toBe('ready')
  })

  it('rejects an exemption whose label does not match the trusted operation kind', () => {
    const { editor } = fixture()
    editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
    expect(changeAnnotation(editor, '添加标注', doc => { doc.reviews = [] }).status).toBe('rejected')
    editor.setMutationRestriction(undefined, 'file-readonly')
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    expect(changeAnnotation(editor, '添加本地评论', doc => { doc.reviews = [] }).status).toBe('rejected')
    expect(changeComment(editor, '删除标注', doc => { doc.reviews = [] }).status).toBe('rejected')
    expect(editor.state.doc.reviews).toBeUndefined()
  })
})
