import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, validateDocument } from './model'

const W = 33.44486618041992
const H = 19.43405914306641
const GAP = 499
const HUG = 2 * W + GAP

afterEach(() => interfacePreference.reset())

function fixture() {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('5661')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, HUG, H)
  frame.name = 'Frame'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: GAP, padding: [0, 0, 0, 0] }
  frame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  const a = node('rectangle', 0, 0, W, H)
  a.name = 'A'
  const b = node('rectangle', W + GAP, 0, W, H)
  b.name = 'B'
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [frame.id]
  validateDocument(doc)
  return { doc, frame, a, b }
}

test('#5661 horizontal two-child hug flow switches to grid with two columns and keeps width/positions', () => {
  const { doc, frame, a, b } = fixture()
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(HUG, 2)
    const before = structuredClone(editor.state.doc)

    expect(editor.autoLayout('grid')).toMatchObject({ status: 'committed' })
    const grid = editor.state.doc.nodes[frame.id]
    expect(grid.layout).toMatchObject({ mode: 'grid', columns: 2, gap: GAP, padding: [0, 0, 0, 0] })
    expect(grid.sizing).toMatchObject({ width: 'hug', height: 'hug' })
    expect(grid.width).toBeCloseTo(HUG, 2)
    expect(editor.state.doc.nodes[a.id].transform[4]).toBeCloseTo(0, 2)
    expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(W + GAP, 2)
    expect(editor.state.doc.nodes[a.id].transform[5]).toBeCloseTo(0, 2)
    expect(editor.state.doc.nodes[b.id].transform[5]).toBeCloseTo(0, 2)
    validateDocument(editor.state.doc)
    const after = structuredClone(editor.state.doc)

    editor.undo()
    expect(editor.state.doc).toEqual(before)
    editor.redo()
    expect(editor.state.doc).toEqual(after)
  } finally {
    editor.dispose()
  }
})

test('#5661 hidden flow children do not create empty columns when switching to grid', () => {
  const { doc, frame, a, b } = fixture()
  const hidden = node('rectangle', 0, 0, W, H)
  hidden.name = 'Hidden'
  hidden.visible = false
  frame.children.push(hidden.id)
  doc.nodes[hidden.id] = hidden
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    editor.autoLayout('grid')
    expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ mode: 'grid', columns: 2 })
    expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(HUG, 2)
    expect(editor.state.doc.nodes[a.id].transform[4]).toBeCloseTo(0, 2)
    expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(W + GAP, 2)
    expect(editor.state.doc.nodes[hidden.id].transform[4]).toBeCloseTo(0, 2)
  } finally {
    editor.dispose()
  }
})

test('#5661 vertical flow switches to a single grid column without widening a hug frame', () => {
  const { doc, frame } = fixture()
  frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 10, lineGap: 10, padding: [0, 0, 0, 0] }
  doc.nodes[frame.id].layout = frame.layout
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(W, 2)
    editor.autoLayout('grid')
    expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ mode: 'grid', columns: 1 })
    expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(W, 2)
  } finally {
    editor.dispose()
  }
})

test('#5661 switching a flow with explicit grid columns keeps track count valid', () => {
  const { doc, frame } = fixture()
  frame.layout = {
    ...frame.layout!,
    columns: 3,
    gridColumns: [{ mode: 'fixed', value: 10 }, { mode: 'hug' }, { mode: 'flex', value: 1 }],
  }
  doc.nodes[frame.id].layout = frame.layout
  validateDocument(doc)
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    editor.autoLayout('grid')
    expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({
      mode: 'grid',
      columns: 2,
      gridColumns: [{ mode: 'fixed', value: 10 }, { mode: 'hug' }],
    })
    validateDocument(editor.state.doc)
    editor.undo()
    expect(editor.state.doc).toEqual(doc)
    editor.redo()
    expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({
      mode: 'grid',
      columns: 2,
      gridColumns: [{ mode: 'fixed', value: 10 }, { mode: 'hug' }],
    })
  } finally {
    editor.dispose()
  }
})

test('#5661 an already-grid three-column frame keeps its explicit column count', () => {
  const { doc, frame } = fixture()
  frame.layout = { ...frame.layout!, mode: 'grid', columns: 3 }
  doc.nodes[frame.id].layout = frame.layout
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    editor.autoLayout('grid')
    expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ mode: 'grid', columns: 3 })
    expect(editor.state.doc.nodes[frame.id].width).toBeCloseTo(3 * W + 2 * GAP, 2)
  } finally {
    editor.dispose()
  }
})
