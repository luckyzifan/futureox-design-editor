// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { blank, node } from './model'
import { Editor } from './engine'
import { sketchAnchorPosition, sketchAnchorSize } from './sketch-numeric-anchor'
import { populateSketchData, refreshSketchData, registerGlobalSketchDataset, removeGlobalSketchDataset, parseTxtDataset } from './sketch-data'

test('#5363 sequential global data becomes a document snapshot and refresh skips the entire batch', () => {
  const doc = blank()
  const ids = Array.from({length: 3}, (_, i) => {
    const layer = node('text', i * 100, 0, 85, 20)
    layer.text = 'Placeholder'
    doc.nodes[layer.id] = layer
    return layer.id
  })
  doc.pages[0].children = ids
  const editor = new Editor(doc)
  const dataset = parseTxtDataset('Names', 'One\nTwo\nThree\nFour\nFive\nSix')
  const values = () => ids.map(id => editor.authoredDocument.nodes[id].text)
  try {
    registerGlobalSketchDataset(dataset)
    populateSketchData(editor, { datasetId: dataset.id, targetIds: ids, order: 'sequential' })
    expect(values()).toEqual(['One', 'Two', 'Three'])
    expect(editor.authoredDocument.designSystem?.sketchDatasets?.[dataset.id]).toEqual(dataset)
    removeGlobalSketchDataset(dataset.id)
    refreshSketchData(editor, ids)
    expect(values()).toEqual(['Four', 'Five', 'Six'])
    editor.undo()
    expect(values()).toEqual(['One', 'Two', 'Three'])
    editor.undo()
    expect(values()).toEqual(ids.map(() => 'Placeholder'))
    expect(editor.authoredDocument.designSystem?.sketchDatasets?.[dataset.id]).toBeUndefined()
  } finally { removeGlobalSketchDataset(dataset.id); editor.dispose() }
})

test('#5363 applying an image data source to a group fills the avatar without repainting the group', () => {
  const doc = blank(), group = node('group'), avatar = node('ellipse')
  avatar.name = 'Avatar'
  group.children = [avatar.id]
  doc.pages[0].children = [group.id]
  doc.nodes = { [group.id]: group, [avatar.id]: avatar }
  const editor = new Editor(doc)
  try {
    const before = editor.authoredDocument
    populateSketchData(editor, {datasetId:'builtin-avatars', targetIds:[group.id]})
    const fills = editor.authoredDocument.nodes[avatar.id].fills
    expect(fills.at(-1)).toMatchObject({ kind: 'image', fit: 'cover', image: expect.stringMatching(/^data:image\//) })
    expect(fills.slice(0, -1)).toEqual(before.nodes[avatar.id].fills)
    expect(editor.authoredDocument.nodes[group.id].fills).toEqual(group.fills)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  } finally { editor.dispose() }
})

test('#5363 relative positions use the requested edge while absolute percentages use the parent', () => {
  expect(sketchAnchorPosition('+10', 1, 50, 400, 100)).toBe(40)
  expect(sketchAnchorPosition('10', 1, 50, 400, 100)).toBe(290)
  expect(sketchAnchorPosition('0', 0.5, 50, 400, 100)).toBe(150)
  expect(sketchAnchorSize('50%', 100, 400)).toBe(200)
  expect(sketchAnchorSize('50%', 100, undefined)).toBe(50)
})
