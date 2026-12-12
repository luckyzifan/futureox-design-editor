import { afterEach, expect, test } from 'vitest'
import { componentFixture } from './component-fixtures'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { node, uid } from './model'
import { bindSketchDetachPrompt, sketchDeleteImpact, type SketchDetachPrompt } from './sketch-detach'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function setup() {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const fixture = componentFixture()
  const editor = new Editor(fixture.doc)
  editors.push(editor)
  let prompt: SketchDetachPrompt | undefined
  const close = bindSketchDetachPrompt(editor, next => { prompt = next })
  return { ...fixture, editor, prompt: () => prompt, close }
}

test('Sketch asks before deleting a component source and keeps every dependency until confirmation', async () => {
  const { editor, ids, prompt, close } = setup()
  editor.select([ids.button])
  const before = editor.state.doc, version = editor.state.version
  await dispatchEditorCommand(editor, 'delete')
  expect(prompt()).toBeTruthy()
  expect(prompt()!.title).toBe('您确定要删除这个组件来源吗？')
  expect(prompt()!.body).toContain('2 个实例')
  expect(prompt()!.confirm).toBe('删除')
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  expect(editor.state.selection).toEqual([ids.button])

  prompt()!.remove()
  const after = editor.state.doc
  expect(after.nodes[ids.button]).toBeUndefined()
  for (const id of [ids.a, ids.b]) expect(after.nodes[id].instance).toBeUndefined()
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.doc.nodes[ids.a].instance?.componentId).toBe(ids.button)
  editor.redo()
  expect(editor.state.doc).toEqual(after)
  close()
})

test('the delete impact names other pages, nested instances and locked instances', async () => {
  const { editor, ids, prompt, close } = setup()
  const otherPage = { id: uid(), name: 'Other page', background: '#f5f5f5', children: [ids.b] }
  editor.change('move instance to another page', doc => {
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== ids.b)
    doc.pages.push(otherPage)
    doc.nodes[ids.a].locked = true
  })
  editor.select([ids.button])
  await dispatchEditorCommand(editor, 'delete')
  expect(editor.state.doc.pages).toHaveLength(2)
  expect(editor.state.doc.pages[1].children).toEqual([ids.b])
  expect(prompt()!.body).toContain('2 个实例')
  expect(prompt()!.body).toContain('1 个其他页面')
  expect(prompt()!.body).toContain('1 个锁定实例')
  prompt()!.remove()
  expect(editor.state.doc.nodes[ids.button]).toBeUndefined()
  close()
})

test('a selected inner source reports nested instances before detaching them', async () => {
  const { editor, ids, prompt, close } = setup()
  const impact = sketchDeleteImpact(editor.state.doc, [ids.iconA])
  expect(impact.sources).toEqual([ids.iconA])
  expect(impact.instances.some(instance => instance.nested)).toBe(true)
  editor.select([ids.iconA])
  await dispatchEditorCommand(editor, 'delete')
  expect(prompt()!.body).toContain('嵌套实例')
  prompt()!.remove()
  expect(editor.state.doc.nodes[ids.iconA]).toBeUndefined()
  expect(editor.state.doc.nodes[ids.button].component).toBeDefined()
  expect(Object.values(editor.state.doc.nodes).some(node => node.instance?.componentId === ids.iconA)).toBe(false)
  close()
})

test('a source without instances keeps the direct delete path', async () => {
  const { editor, prompt, close } = setup()
  const solo = node('frame', 420, 420, 40, 40)
  solo.component = { variants: {}, properties: {} }
  editor.change('add standalone source', doc => {
    doc.nodes[solo.id] = solo
    doc.pages[0].children.push(solo.id)
  })
  editor.select([solo.id])
  await dispatchEditorCommand(editor, 'delete')
  expect(prompt()).toBeUndefined()
  expect(editor.state.doc.nodes[solo.id]).toBeUndefined()
  editor.undo()
  expect(editor.state.doc.nodes[solo.id]).toBeDefined()
  editor.select([solo.id])
  await dispatchEditorCommand(editor, 'delete')
  expect(prompt()).toBeUndefined()
  expect(editor.state.doc.nodes[solo.id]).toBeUndefined()
  close()
})

test('Figma keeps its existing direct delete path without the Sketch confirmation', async () => {
  const { editor, ids, prompt, close } = setup()
  interfacePreference.set({ uiMode: 'figma' })
  editor.select([ids.button])
  await dispatchEditorCommand(editor, 'delete')
  expect(prompt()).toBeUndefined()
  expect(editor.state.doc.nodes[ids.button]).toBeUndefined()
  close()
})

test('a selection change while the prompt is open leaves the document and history untouched', async () => {
  const { editor, ids, prompt, close } = setup()
  editor.select([ids.button])
  await dispatchEditorCommand(editor, 'delete')
  const before = editor.state.doc, version = editor.state.version
  editor.select([ids.a])
  prompt()!.remove()
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  expect(editor.state.message).toContain('选区已变化')
  close()
})