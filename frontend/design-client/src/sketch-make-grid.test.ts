import { afterEach, expect, test } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint } from './model'
import { applySketchGrid, bindMakeGridDialog, canMakeSketchGrid, requestMakeGrid, validMakeGridOptions, type MakeGridTarget } from './sketch-make-grid'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.set({ uiMode: 'figma' })
})

function openGrid(editor: Editor): MakeGridTarget {
  let target: MakeGridTarget | undefined
  const unbind = bindMakeGridDialog(editor, selected => { target = selected })
  requestMakeGrid(editor)
  unbind()
  expect(target).toBeDefined()
  return target!
}

test('Make Grid keeps existing cells and copies the last selected subtree into empty cells', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Grid'), first = node('rectangle', 30, 40, 40, 30)
  const template = node('group', 90, 40, 40, 30), child = node('rectangle', 0, 0, 40, 30)
  first.fills = [paint('#111111')]
  child.fills = [paint('#3672a5')]
  child.effects = [effect('shadow')]
  template.children = [child.id]
  for (const layer of [first, template, child]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [first.id, template.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([first.id, template.id])
  const before = editor.authoredDocument
  const target = openGrid(editor)
  expect(target.source.existing).toMatchObject({ rows: 1, columns: 2, gapX: 20 })
  expect(applySketchGrid(editor, target, { rows: 2, columns: 3, gapX: 12, gapY: 9 })?.status).toBe('committed')
  const { selection } = editor.state
  expect(selection.slice(0, 2)).toEqual([first.id, template.id])
  expect(selection.map(id => editor.state.doc.nodes[id].transform.slice(4))).toEqual([
    [30, 40], [82, 40], [134, 40], [30, 79], [82, 79], [134, 79],
  ])
  for (const id of selection.slice(2)) {
    const parent = editor.state.doc.nodes[id]
    expect(parent.kind).toBe('group')
    expect(editor.state.doc.nodes[parent.children[0]]).toMatchObject({ fills: child.fills, effects: child.effects })
  }
  expect(editor.state.doc.nodes[child.id]).toEqual(before.nodes[child.id])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('Make Grid respects lock and instance boundaries and rejects stale targets', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Grid ownership'), master = node('frame', 90, 40, 60, 60)
  const child = node('rectangle', 0, 0, 40, 30), locked = node('rectangle', 20, 40, 40, 30)
  master.component = { variants: {}, properties: {} }
  master.children = [child.id]
  locked.locked = true
  for (const layer of [master, child, locked]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [locked.id, master.id]
  stampKeys(doc, master.id)
  const instance = insertInstance(doc, master.id, doc.pages[0].id, { x: 300, y: 40 })
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([locked.id])
  expect(canMakeSketchGrid(editor)).toBe(false)
  editor.select([editor.state.doc.nodes[instance].children[0]])
  expect(canMakeSketchGrid(editor)).toBe(false)

  editor.select([master.id])
  const target = openGrid(editor), before = editor.authoredDocument
  editor.select([instance])
  expect(applySketchGrid(editor, target, { rows: 2, columns: 2, gapX: 10, gapY: 10 })).toBeUndefined()
  expect(editor.authoredDocument).toBe(before)
  expect(editor.canUndo).toBe(false)
})


test('Make Grid accepts unequal-width columns whose pitch is below the widest layer and negative gaps', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Grid overlap'), narrow = node('rectangle', 0, 0, 60, 40), wide = node('rectangle', 80, 0, 100, 40)
  for (const layer of [narrow, wide]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [narrow.id, wide.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([narrow.id, wide.id])
  expect(canMakeSketchGrid(editor)).toBe(true)
  const target = openGrid(editor)
  expect(target.source.existing).toMatchObject({ rows: 1, columns: 2, gapX: -20 })
  expect(validMakeGridOptions(target, { rows: 2, columns: 2, gapX: -20, gapY: -10 })).toBe(true)
  expect(applySketchGrid(editor, target, { rows: 2, columns: 2, gapX: -20, gapY: -10 })?.status).toBe('committed')
  expect(editor.state.selection.map(id => editor.state.doc.nodes[id].transform.slice(4))).toEqual([
    [0, 0], [80, 0], [0, 30], [80, 30],
  ])
})

test('#7673 invalid spacing and negative section growth cannot move locked siblings',()=>{
  interfacePreference.set({uiMode:'sketch'})
  const doc=blank('Section guard')
  doc.schemaVersion=42
  const section=node('section',0,0,300,300),start=node('rectangle',20,20,40,40),locked=node('rectangle',140,80,20,20)
  locked.locked=true
  section.children=[start.id,locked.id]
  doc.nodes={[start.id]:start,[section.id]:section,[locked.id]:locked}
  doc.pages[0].children=[section.id]
  const editor=new Editor(doc); editors.push(editor)
  editor.select([start.id])
  const target=openGrid(editor),before=editor.authoredDocument
  const options={columns:2,rows:1,gapX:-120,gapY:0}
  expect(validMakeGridOptions(target,{...options,gapX:1e9})).toBe(false)
  expect(applySketchGrid(editor,target,options)?.status).toBe('rejected')
  expect(editor.authoredDocument).toBe(before)
  expect(editor.canUndo).toBe(false)
})
