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

test('#7657 failed deletion preserves both dataset owners and explicit keys cannot escape the selected slot', async () => {
  const { registerSketchDataset, removeSketchDataset, sketchDataRegistrySnapshot, insertSketchData } = await import('./sketch-data')
  const doc = blank()
  const card = node('frame',0,0,200,100), name = node('text',0,0,100,40), role = node('text',0,45,100,40)
  name.name = 'Name'; name.text = 'Keep'
  role.name = 'Role'; role.text = 'Before'
  card.children = [name.id,role.id]
  doc.nodes = { [card.id]:card,[name.id]:name,[role.id]:role }
  doc.pages[0].children = [card.id]
  const editor = new Editor(doc)
  const data = {id:'record-7657',name:'People',kind:'json' as const,items:['Ada'],fields:['name','role'],records:[{name:'Ada',role:'Designer'}]}
  try {
    registerGlobalSketchDataset(data)
    registerSketchDataset(editor,data)
    const options = {datasetId:data.id,targetIds:[card.id]}
    const before = editor.authoredDocument
    for (const field of ['constructor','__proto__']) {
      expect(() => populateSketchData(editor,{...options,field})).toThrow()
      expect(() => insertSketchData(editor,{...options,field})).toThrow()
    }
    expect(editor.authoredDocument).toBe(before)
    populateSketchData(editor,{...options,field:'role'})
    expect(editor.authoredDocument.nodes[name.id].text).toBe('Keep')
    expect(editor.authoredDocument.nodes[role.id].text).toBe('Designer')
    editor.setMutationRestriction('Read only')
    expect(() => removeSketchDataset(editor,data.id)).toThrow()
    editor.setMutationRestriction()
    editor.change('Lock', draft => { draft.nodes[card.id].locked = true })
    expect(() => removeSketchDataset(editor,data.id)).toThrow()
    expect(editor.authoredDocument.nodes[card.id].sketchData?.datasetId).toBe(data.id)
    expect(sketchDataRegistrySnapshot().datasets.some(item => item.id === data.id)).toBe(true)
  } finally {
    editor.dispose()
    removeGlobalSketchDataset(data.id)
  }
})

test('#7657 supplier result must be an image before any document mutation', async () => {
  const { prepareSketchDataSupplier } = await import('./sketch-data')
  const doc = blank(), rect = node('rectangle',0,0,50,50)
  doc.pages[0].children.push(rect.id)
  doc.nodes[rect.id] = rect
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    const before = editor.authoredDocument
    const request = prepareSketchDataSupplier(editor,'image', () => 'missing data')
    expect(() => request.apply(['resource'])).toThrow(/图像|image/i)
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
