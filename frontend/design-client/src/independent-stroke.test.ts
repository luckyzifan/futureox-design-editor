import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, node, uid } from './model'
import { freehandNode, defaultBrush } from './freehand'
import { independentStrokeAppend } from './page-edit-scope'
import { kernelLayout } from './kernel/picking'

function fixture() {
  const doc = blank()
  doc.schemaVersion = 28
  const parent = node('frame', 0, 0, 300, 200)
  doc.pages[0].children = [parent.id]
  doc.nodes[parent.id] = parent
  const stroke = freehandNode(uid(), [{x:35,y:32,pressure:.6},{x:51,y:56,pressure:.5},{x:84,y:48,pressure:.6}], defaultBrush(), 1, 'brush', 'figma')
  const after = { ...doc, nodes: { ...doc.nodes, [parent.id]:{...parent, children:[stroke.id]}, [stroke.id]: stroke }}
  return {doc,parent,stroke,after}
}

test('an ordinary top-level frame append agrees with full layout and can undo and redo', () => {
  const {doc, parent, stroke, after} = fixture()
  expect(independentStrokeAppend(doc,after,stroke.id)).toBe(true)
  const editor = new Editor(doc)
  try {
    const previous = editor.state.doc
    editor.addFreehand(stroke)
    const next = editor.state.doc
    expect(next.nodes[parent.id].children).toEqual([stroke.id])
    expect(kernelLayout(next)).toEqual(next)
    expect(editor.undo()?.status).toBe('committed')
    expect(editor.state.doc).toEqual(previous)
    expect(editor.redo()?.status).toBe('committed')
    expect(editor.state.doc).toEqual(next)
  } finally { editor.dispose() }
})

test('reflow, components, new references and simultaneous edits cannot use the append path', () => {
  const {doc, parent, stroke, after} = fixture()
  const eligible = () => independentStrokeAppend(doc,after,stroke.id)
  for (const changes of [
    {layout:{...defaultLayout(),mode:'horizontal' as const}},
    {autoCorners:true},
    {component:{properties:{},variants:{}}},
    {bindings:{sketchSmartLayout:'{}'}},
  ]) {
    const source = {...parent,...changes}
    const before = {...doc,nodes:{[parent.id]:source}}
    const candidate = {...after,nodes:{...after.nodes,[parent.id]:{...source, children:[stroke.id]}}}
    expect(independentStrokeAppend(before,candidate,stroke.id)).toBe(false)
  }
  after.nodes[parent.id].width++
  expect(eligible()).toBe(false)
  after.nodes[parent.id].width--
  stroke.children.push(parent.id)
  expect(eligible()).toBe(false)
})
