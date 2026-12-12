// Real Editor/kernel outline conversion; no Electron or GPU claim.
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, validateDocument, type Network } from './model'
import { sketchConvertToOutlines } from './sketch-flatten-bitmap'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()) })

function textEditor(text: string) {
  const doc = blank('Outlines')
  const layer = node('text', 0, 0, 240, 60)
  layer.text = text
  layer.fontSize = 32
  layer.textStyle = defaultTextStyle()
  layer.fills = [paint('#000000')]
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([layer.id])
  return { editor, layer, doc }
}

test('converting path text deletes its text binding instead of failing kernel validation', async () => {
  const { editor, layer, doc } = textEditor('Path')
  doc.schemaVersion = 10
  const network: Network = {
    vertices: [{ id: 'v0', x: 0, y: 40 }, { id: 'v1', x: 200, y: 40 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
    fillRule: 'nonzero',
  }
  editor.change('path fixture', draft => {
    draft.nodes[layer.id].textPath = { network, offset: 0, normal: 0, reverse: false }
  })
  await expect(sketchConvertToOutlines(editor)).resolves.toBeUndefined()
  const converted = editor.state.doc.nodes[layer.id]
  expect(converted.kind).toBe('vector')
  expect(converted.textPath).toBeUndefined()
  expect(converted.text).toBe('')
  expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
})

test('multicolor rich text keeps one vector fill per authored color segment', async () => {
  const { editor, layer } = textEditor('Hello World')
  editor.change('rich color fixture', draft => {
    const text = draft.nodes[layer.id]
    text.textRuns = [
      { start: 0, end: 6, color: '#000000' },
      { start: 6, end: 11, color: '#ff0000' },
    ]
  })
  await sketchConvertToOutlines(editor)
  const vectors = Object.values(editor.state.doc.nodes).filter(n => n.kind === 'vector' && n.text === '')
  expect(vectors).toHaveLength(2)
  expect(vectors.map(n => n.fills[0]?.color).sort()).toEqual(['#000000', '#ff0000'])
  expect(editor.state.doc.nodes[layer.id].fills[0]?.color).toBe('#000000')
  expect(editor.state.selection).toEqual(expect.arrayContaining(vectors.map(n => n.id)))
})
