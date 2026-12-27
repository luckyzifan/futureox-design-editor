import { expect, test } from 'vitest'
import { Editor } from './engine'
import { clearGridPlacement, clearNonLayoutSizing, restoreCanvasDropSizing } from './layout-sizing'
import { blank, defaultLayout, defaultSizing, node } from './model'

function gridChildFixture() {
  const doc = blank('Grid placement cleanup')
  doc.schemaVersion = 38
  const grid = node('frame', 0, 0, 300, 180)
  grid.layout = {
    ...defaultLayout(),
    mode: 'grid',
    columns: 3,
    fillRows: true,
    gap: 0,
    lineGap: 0,
    padding: [0, 0, 0, 0],
  }
  const child = node('rectangle', 0, 0, 40, 30)
  child.sizing = {
    ...defaultSizing(),
    width: 'fill',
    height: 'fixed',
    minWidth: 5,
    maxWidth: 200,
    minHeight: 6,
    maxHeight: 150,
    alignSelf: 'center',
    justifySelf: 'end',
    columnStart: 2,
    rowStart: 1,
    columnSpan: 2,
    rowSpan: 2,
  }
  grid.children = [child.id]
  doc.nodes = { [grid.id]: grid, [child.id]: child }
  doc.pages[0].children = [grid.id]
  return { doc, grid, child }
}

test('clearNonLayoutSizing clears grid placement while preserving non-grid sizing fields', () => {
  const dirty = {
    ...defaultSizing(),
    width: 'fill' as const,
    height: 'relative' as const,
    widthRatio: 50,
    heightRatio: 25,
    absolute: true,
    minWidth: 12,
    maxWidth: 345,
    minHeight: 6,
    maxHeight: 234,
    alignSelf: 'center' as const,
    justifySelf: 'end' as const,
    columnStart: 2,
    rowStart: 3,
    columnSpan: 3,
    rowSpan: 2,
  }
  // #5813: the canonical authored default includes explicit justifySelf:null.
  // A detached/free sizing record is clean once that grid-only slot is gone.
  const detachedDefault = clearNonLayoutSizing(defaultSizing())
  expect(detachedDefault).not.toBeNull()
  expect(detachedDefault).not.toHaveProperty('justifySelf')
  if (!detachedDefault) throw new Error('expected explicit grid default to be removed')
  expect(clearNonLayoutSizing(detachedDefault)).toBeNull()
  expect(clearNonLayoutSizing({ ...detachedDefault, alignSelf: 'end' })).toBeNull()

  const cleaned = clearNonLayoutSizing(dirty)
  if (!cleaned) throw new Error('expected dirty sizing to be cleaned')
  expect(cleaned).toMatchObject({
    width: 'fixed',
    height: 'fixed',
    absolute: false,
    minWidth: 12,
    maxWidth: 345,
    minHeight: 6,
    maxHeight: 234,
    alignSelf: 'center',
    columnSpan: 1,
    rowSpan: 1,
  })
  expect(cleaned).not.toHaveProperty('widthRatio')
  expect(cleaned).not.toHaveProperty('heightRatio')
  expect(cleaned).not.toHaveProperty('columnStart')
  expect(cleaned).not.toHaveProperty('rowStart')
  expect(cleaned).not.toHaveProperty('justifySelf')
  expect(clearNonLayoutSizing(cleaned)).toBeNull()

  const explicitNull = { ...defaultSizing(), justifySelf: null }
  expect(clearGridPlacement(explicitNull)).toBe(true)
  expect(explicitNull).not.toHaveProperty('justifySelf')
  expect(clearGridPlacement(explicitNull)).toBe(false)
})

test('restoreCanvasDropSizing clears grid placement on a free destination', () => {
  const { doc, grid, child } = gridChildFixture()
  const saved = structuredClone(child.sizing)
  const dropped = structuredClone(doc)
  dropped.nodes[grid.id].children = []
  dropped.pages[0].children.push(child.id)

  restoreCanvasDropSizing(dropped, new Map([[child.id, saved]]), [child.id], false)
  const restored = dropped.nodes[child.id].sizing
  expect(restored).toMatchObject({
    width: 'fixed',
    height: 'fixed',
    absolute: false,
    minWidth: 5,
    maxWidth: 200,
    minHeight: 6,
    maxHeight: 150,
    alignSelf: 'center',
    columnSpan: 1,
    rowSpan: 1,
  })
  expect(restored).not.toHaveProperty('columnStart')
  expect(restored).not.toHaveProperty('rowStart')
  expect(restored).not.toHaveProperty('justifySelf')
})

test('restoreCanvasDropSizing clears stale grid placement and non-layout sizing without parked sizing on a free destination', () => {
  const { doc, grid, child } = gridChildFixture()
  const dropped = structuredClone(doc)
  dropped.nodes[grid.id].children = []
  dropped.pages[0].children.push(child.id)

  restoreCanvasDropSizing(dropped, new Map(), [child.id], true)
  const restored = dropped.nodes[child.id].sizing
  expect(restored?.width).toBe('fixed')
  expect(restored?.absolute).toBe(false)
  expect(restored).toMatchObject({ columnSpan: 1, rowSpan: 1 })
  expect(restored).not.toHaveProperty('columnStart')
  expect(restored).not.toHaveProperty('rowStart')
  expect(restored).not.toHaveProperty('justifySelf')
})

test('restoreCanvasDropSizing keeps flow grid placement and clears stale grid placement on absolute drops', () => {
  const { doc, child } = gridChildFixture()
  const saved = structuredClone(child.sizing)
  const flow = structuredClone(doc)
  restoreCanvasDropSizing(flow, new Map([[child.id, saved]]), [child.id], false)
  expect(flow.nodes[child.id].sizing).toEqual(saved)

  // #7882: absolute children do not participate in grid tracks, so restoring an
  // absolute drop clears parked grid placement fields instead of leaking them.
  const absolute = structuredClone(doc)
  restoreCanvasDropSizing(absolute, new Map([[child.id, saved]]), [child.id], true)
  expect(absolute.nodes[child.id].sizing).toMatchObject({
    width: 'fixed',
    height: 'fixed',
    absolute: true,
    columnSpan: 1,
    rowSpan: 1,
  })
  expect(absolute.nodes[child.id].sizing).not.toHaveProperty('columnStart')
  expect(absolute.nodes[child.id].sizing).not.toHaveProperty('rowStart')
  expect(absolute.nodes[child.id].sizing).not.toHaveProperty('justifySelf')
})

test.each(['grid', 'horizontal', 'vertical'] as const)(
  'applyLayoutRemove clears child grid placement after freezing %s dimensions and keeps transforms',
  mode => {
    const doc = blank('Layout remove grid placement')
    doc.schemaVersion = 38
    const frame = node('frame', 30, 50, 300, 180)
    frame.layout = mode === 'grid'
      ? {
          ...defaultLayout(),
          mode,
          columns: 3,
          fillRows: true,
          align: 'stretch',
          gap: 0,
          lineGap: 0,
          padding: [0, 0, 0, 0],
        }
      : { ...defaultLayout(), mode, align: 'stretch', gap: 10, padding: [10, 10, 10, 10] }
    const child = node('rectangle', 10, 15, 40, 30)
    child.sizing = {
      ...defaultSizing(),
      width: 'fill',
      height: 'fill',
      minWidth: 5,
      maxWidth: 400,
      minHeight: 6,
      maxHeight: 300,
      alignSelf: 'center',
      justifySelf: 'end',
      columnStart: 2,
      rowStart: 1,
      columnSpan: 2,
      rowSpan: 2,
    }
    child.transform = [0.6, 0.8, -0.8, 0.6, 10, 15]
    frame.children = [child.id]
    doc.nodes = { [frame.id]: frame, [child.id]: child }
    doc.pages[0].children = [frame.id]

    const editor = new Editor(doc)
    try {
      editor.select([frame.id])
      const before = structuredClone(editor.state.doc)
      editor.autoLayout('none')
      const after = editor.state.doc
      expect(after.nodes[frame.id].layout).toBeUndefined()
      expect(after.nodes[child.id].transform).toEqual(before.nodes[child.id].transform)
      expect([after.nodes[child.id].width, after.nodes[child.id].height])
        .toEqual([before.nodes[child.id].width, before.nodes[child.id].height])
      const sizing = after.nodes[child.id].sizing
      expect(sizing).toMatchObject({
        width: 'fixed',
        height: 'fixed',
        minWidth: 5,
        maxWidth: 400,
        minHeight: 6,
        maxHeight: 300,
        alignSelf: 'center',
        columnSpan: 1,
        rowSpan: 1,
      })
      expect(sizing).not.toHaveProperty('columnStart')
      expect(sizing).not.toHaveProperty('rowStart')
      expect(sizing).not.toHaveProperty('justifySelf')
      editor.undo()
      expect(editor.state.doc).toEqual(before)
    } finally {
      editor.dispose()
    }
  },
)
