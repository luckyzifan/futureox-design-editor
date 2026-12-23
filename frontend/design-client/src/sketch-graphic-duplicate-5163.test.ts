import { afterEach, expect, test } from 'vitest'
import { createDesignAutomation } from './automation/core'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke } from './model'
import { sketchLayerPreference } from './sketch-layer-preference'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  sketchLayerPreference.reset()
  interfacePreference.reset()
})

function fixture(name = '图形 3') {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Graphic duplicate 5163')
  doc.schemaVersion = 23
  const graphic = node('frame', 743, 285, 160, 90)
  graphic.name = name
  graphic.graphic = true
  graphic.clip = true
  graphic.fills = []
  graphic.opacity = 0.5
  const child = node('rectangle', 0, 0, 160, 90)
  child.name = 'SVG Rect'
  child.fills = [paint('#336699')]
  child.strokes = [stroke('#112233', 2)]
  child.opacity = 0.8
  graphic.children = [child.id]
  doc.nodes = { [graphic.id]: graphic, [child.id]: child }
  doc.pages[0].children = [graphic.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, graphic, child, before: editor.state.doc }
}

const pressCmdD = (editor: Editor) => dispatchEditorShortcut(editor, {
  key: 'd', code: 'KeyD', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false,
  repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {},
}, { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' })

test('#5163 Sketch top-level graphic continuous Cmd+D steps right by width + 50, keeps y/children/styles, and advances the generated name', async () => {
  const { editor, graphic, child, before } = fixture()
  editor.select([graphic.id])

  expect(await pressCmdD(editor)).toBe(true)
  const firstId = editor.state.selection[0]
  expect(firstId).not.toBe(graphic.id)
  const first = editor.state.doc.nodes[firstId]
  expect(first).toMatchObject({
    kind: 'frame', graphic: true, clip: true, name: '图形 4', opacity: 0.5,
    transform: [1, 0, 0, 1, 953, 285], width: 160, height: 90,
  })
  expect(first.children).toHaveLength(1)
  const firstChild = editor.state.doc.nodes[first.children[0]]
  const sourceChild = before.nodes[child.id]
  expect(firstChild.id).not.toBe(child.id)
  expect({ ...firstChild, id: sourceChild.id }).toEqual(sourceChild)
  expect(editor.state.doc.nodes[graphic.id]).toEqual(before.nodes[graphic.id])
  expect(editor.state.doc.nodes[child.id]).toEqual(sourceChild)
  expect(editor.state.doc.pages[0].children).toEqual([graphic.id, firstId])

  expect(await pressCmdD(editor)).toBe(true)
  const secondId = editor.state.selection[0]
  expect(secondId).not.toBe(firstId)
  const second = editor.state.doc.nodes[secondId]
  expect(second).toMatchObject({
    kind: 'frame', graphic: true, clip: true, name: '图形 5', opacity: 0.5,
    transform: [1, 0, 0, 1, 1163, 285], width: 160, height: 90,
  })
  expect(second.children).toHaveLength(1)
  const secondChild = editor.state.doc.nodes[second.children[0]]
  expect(secondChild.id).not.toBe(firstChild.id)
  expect(secondChild.id).not.toBe(child.id)
  expect({ ...secondChild, id: sourceChild.id }).toEqual(sourceChild)
  expect(editor.state.doc.nodes[firstId]).toEqual(first)
  expect(editor.state.doc.nodes[graphic.id]).toEqual(before.nodes[graphic.id])
  expect(editor.state.doc.pages[0].children).toEqual([graphic.id, firstId, secondId])

  // Each Cmd+D remains one history action and restores source/copy selection.
  editor.undo()
  expect(editor.state.doc.nodes[secondId]).toBeUndefined()
  expect(editor.state.selection).toEqual([firstId])
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.selection).toEqual([graphic.id])
  editor.redo()
  expect(editor.state.selection).toEqual([firstId])
  expect(editor.state.doc.nodes[firstId].name).toBe('图形 4')
  editor.redo()
  expect(editor.state.selection).toEqual([secondId])
  expect(editor.state.doc.nodes[secondId].name).toBe('图形 5')
})

test('#5163 explicit world offsets and Sketch duplicate preferences keep their established placement', () => {
  const { editor, graphic } = fixture()
  const response = createDesignAutomation(editor).execute({
    method: 'node.duplicate',
    params: { ids: [graphic.id], offsetX: 50, offsetY: 0 },
    documentId: editor.state.doc.id, session: editor.sessionGeneration, expectedRevision: editor.state.version,
  })
  expect(response.ok, JSON.stringify(response)).toBe(true)
  if (!response.ok) throw Error(response.error.message)
  const explicitId = (response.result as { operations: { result: { ids: string[] } }[] }).operations[0].result.ids[0]
  expect(editor.state.doc.nodes[explicitId]).toMatchObject({
    name: '图形 3', transform: [1, 0, 0, 1, 793, 285],
  })
  editor.undo()

  // The offset preference changes only where the copy lands; the generated
  // name still advances from the first copy (#5383).
  sketchLayerPreference.set({ duplicateOffset: true, renameDuplicates: true })
  editor.select([graphic.id])
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]]).toMatchObject({
    name: '图形 4', transform: [1, 0, 0, 1, 753, 295],
  })
  editor.undo()

  sketchLayerPreference.set({ duplicateOffset: false, renameDuplicates: false })
  editor.select([graphic.id])
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]]).toMatchObject({
    name: '图形 3', transform: [1, 0, 0, 1, 953, 285],
  })
})

test('#5163 custom graphic names still use the Sketch backup suffix while ordinary, nested, and Figma duplicate rules stay intact', () => {
  const { editor, graphic, before } = fixture('Hero')
  editor.select([graphic.id])
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]]).toMatchObject({
    name: 'Hero备份', transform: [1, 0, 0, 1, 953, 285],
  })
  editor.undo()
  expect(editor.state.doc).toEqual(before)

  // Ordinary page-root layers still duplicate in place with the backup suffix.
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const shape = node('rectangle', 100, 120, 40, 30)
  shape.name = '矩形 3'
  const nestedGraphic = node('frame', 20, 30, 80, 60)
  nestedGraphic.name = '图形 7'
  nestedGraphic.graphic = true
  const host = node('frame', 400, 40, 300, 220)
  host.children = [nestedGraphic.id]
  editor.change('add fixtures', draft => {
    draft.nodes[shape.id] = shape
    draft.nodes[host.id] = host
    draft.nodes[nestedGraphic.id] = nestedGraphic
    draft.pages[0].children.push(shape.id, host.id)
  })
  editor.select([shape.id])
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]]).toMatchObject({
    name: '矩形 3备份', transform: [1, 0, 0, 1, 100, 120],
  })
  editor.select([nestedGraphic.id])
  editor.duplicate()
  expect(editor.state.doc.nodes[editor.state.selection[0]]).toMatchObject({
    name: '图形 7备份', transform: [1, 0, 0, 1, 30, 40],
  })

  // Figma's top-level graphic placement and naming are unchanged.
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Figma graphic duplicate')
  doc.schemaVersion = 23
  const figmaGraphic = node('frame', 743, 285, 160, 90)
  figmaGraphic.name = '图形 3'
  figmaGraphic.graphic = true
  doc.nodes[figmaGraphic.id] = figmaGraphic
  doc.pages[0].children = [figmaGraphic.id]
  const figma = new Editor(doc)
  editors.push(figma)
  figma.select([figmaGraphic.id])
  figma.duplicate()
  expect(figma.state.doc.nodes[figma.state.selection[0]]).toMatchObject({
    name: '图形 3', transform: [1, 0, 0, 1, 943, 285],
  })
})
