// Real Editor/kernel outline conversion through the Sketch ⌥⌘O entry; no Electron or GPU claim.
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, stroke, validateDocument } from './model'
import { defaultSketchFade } from './sketch-shared-fade'
import { sketchConvertToOutlines } from './sketch-flatten-bitmap'
import { interfacePreference } from './interface-preference'
import { geometry_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

/** The default Sketch `R` rectangle: fill plus a 1px border. */
function outlinedRectangle() {
  const doc = blank('5832')
  const rect = node('rectangle', 40, 40, 120, 80)
  rect.name = 'Rect'
  rect.fills = [paint('#ff0000')]
  rect.strokes = [{ ...stroke('#000000', 1), align: 'center' as const }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

function editorFor(doc: ReturnType<typeof blank>, uiMode: 'figma' | 'sketch') {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  const editor = new Editor(doc)
  editors.push(editor)
  Object.assign(editor, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  editor.select([...doc.pages[0].children])
  return editor
}

test('#5832 Sketch 布局 ⌥⌘O 把带填充+边框的矩形转为普通编组，不产生画框', async () => {
  const { doc, rect } = outlinedRectangle()
  const editor = editorFor(doc, 'sketch')
  await sketchConvertToOutlines(editor)
  // The source slot is replaced; the command selects the new container root.
  expect(editor.state.doc.nodes[rect.id]).toBeUndefined()
  const container = editor.state.doc.nodes[editor.state.selection[0]]
  expect(container.kind).toBe('group')
  expect(container.children.map(id => editor.state.doc.nodes[id].kind)).toEqual(['rectangle', 'vector'])
  validateDocument(structuredClone(editor.state.doc))
})

test('#5832 Sketch 布局 ⌥⌘O 保留 maskChain 与 sketchFade', async () => {
  const { doc, rect } = outlinedRectangle()
  rect.maskChain = 'break'
  rect.sketchFade = defaultSketchFade()
  const editor = editorFor(doc, 'sketch')
  await sketchConvertToOutlines(editor)
  const container = editor.state.doc.nodes[editor.state.selection[0]]
  expect(container.kind).toBe('group')
  expect(container.maskChain).toBe('break')
  expect(container.sketchFade).toEqual(defaultSketchFade())
  validateDocument(structuredClone(editor.state.doc))
})

test('#5832 Figma 布局 ⌥⌘O 保留 maskChain 与 sketchFade', async () => {
  const { doc, rect } = outlinedRectangle()
  rect.maskChain = 'break'
  rect.sketchFade = defaultSketchFade()
  const editor = editorFor(doc, 'figma')
  await sketchConvertToOutlines(editor)
  const container = editor.state.doc.nodes[editor.state.selection[0]]
  expect(container.maskChain).toBe('break')
  expect(container.sketchFade).toEqual(defaultSketchFade())
  validateDocument(structuredClone(editor.state.doc))
})

test('#5832 仅描边矩形转轮廓后单矢量子层继承 maskChain 与 sketchFade', async () => {
  const { doc, rect } = outlinedRectangle()
  rect.fills = []
  rect.maskChain = 'break'
  rect.sketchFade = defaultSketchFade()
  const editor = editorFor(doc, 'sketch')
  await sketchConvertToOutlines(editor)
  const outline = editor.state.doc.nodes[editor.state.selection[0]]
  expect(outline.kind).toBe('vector')
  expect(outline.maskChain).toBe('break')
  expect(outline.sketchFade).toEqual(defaultSketchFade())
  validateDocument(structuredClone(editor.state.doc))
})
