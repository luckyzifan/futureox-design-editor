import { expect, test } from 'vitest'
import { Editor } from './engine'
import { initializePicking } from './kernel/picking'
import {
  blank,
  defaultLayout,
  defaultSizing,
  formatGridTrackTemplate,
  hasSchema38Features,
  node,
  parseGridTrackTemplate,
  validateDocument,
} from './model'
import { gridCellAt } from './layout-grid-drag'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { cachedFigGridTracks } from './fig-grid-import'
import { computeGridOccupancy } from './canvas-layout-handles'

function gridDocument() {
  const doc = blank('Grid drag')
  doc.schemaVersion = 38
  const grid = node('frame', 0, 0, 200, 100)
  grid.name = 'Grid'
  grid.layout = {
    ...defaultLayout(),
    mode: 'grid',
    columns: 2,
    fillRows: true,
    gap: 0,
    lineGap: 0,
    padding: [0, 0, 0, 0],
  }
  const children = [0, 1, 2, 3].map(index => {
    const child = node('rectangle', 0, 0, 20, 20)
    child.name = `Cell ${index + 1}`
    return child
  })
  grid.children = children.map(child => child.id)
  doc.nodes = { [grid.id]: grid, ...Object.fromEntries(children.map(child => [child.id, child])) }
  doc.pages[0].children = [grid.id]
  return { doc, grid, children }
}

test('minmax tracks parse, format, validate and raise schema 38', () => {
  const tracks = parseGridTrackTemplate('minmax(100px, 1fr) 2fr hug')
  expect(tracks).toEqual([
    { mode: 'flex', value: 1, min: 100 },
    { mode: 'flex', value: 2 },
    { mode: 'hug' },
  ])
  expect(formatGridTrackTemplate(tracks!)).toBe('minmax(100px, 1fr) 2fr hug')
  expect(parseGridTrackTemplate('minmax(300px, 100px)')).toBeNull()
  expect(parseGridTrackTemplate('minmax(1fr, 100px)')).toBeNull()
  expect(parseGridTrackTemplate('minmax(100px, 1fr')).toBeNull()

  const { doc, grid } = gridDocument()
  grid.sizing = { ...defaultSizing(), justifySelf: 'end' }
  doc.schemaVersion = 37
  expect(hasSchema38Features(doc)).toBe(true)
  expect(() => validateDocument(doc)).toThrow()
  doc.schemaVersion = 38
  expect(() => validateDocument(doc)).not.toThrow()
  grid.sizing = { ...defaultSizing(), justifySelf: 'baseline' as never }
  expect(() => validateDocument(doc)).toThrow()
})

test('FIG grid import preserves minmax bounds for fixed/fr and fixed/fixed tracks', () => {
  const id = (localID: number) => ({ sessionID: 1, localID })
  const record = (minSizing: unknown, maxSizing: unknown) => ({
    gridColumns: { entries: [{ id: id(1), position: '!' }] },
    gridRows: { entries: [{ id: id(2), position: '!' }] },
    gridColumnsSizing: { entries: [{ id: id(1), trackSize: { minSizing, maxSizing } }] },
    gridRowsSizing: { entries: [{ id: id(2), trackSize: { minSizing: { type: 'HUG' }, maxSizing: { type: 'HUG' } } }] },
  })
  const fixedFr = cachedFigGridTracks(record({ type: 'FIXED', value: 100 }, { type: 'FLEX', value: 1 }))
  expect(fixedFr).toMatchObject({
    columns: 1,
    fillRows: false,
    gridColumns: [{ mode: 'flex', value: 1, min: 100 }],
  })
  const fixedFixed = cachedFigGridTracks(record({ type: 'FIXED', value: 100 }, { type: 'FIXED', value: 300 }))
  expect(fixedFixed).toMatchObject({
    columns: 1,
    gridColumns: [{ mode: 'hug', min: 100, max: 300 }],
  })
  expect(cachedFigGridTracks(record({ type: 'FIXED', value: 300 }, { type: 'FIXED', value: 100 }))).toBe('unsupported')
})

test('grid occupancy follows reverse stacking order', () => {
  const doc = blank('Reverse grid')
  doc.schemaVersion = 38
  const grid = node('frame', 0, 0, 100, 100)
  grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, fillRows: true, stackingOrder: 'first-on-top' }
  const span = node('rectangle', 0, 0, 40, 40)
  span.sizing = { ...defaultSizing(), columnSpan: 2 }
  const single = node('rectangle', 0, 0, 40, 40)
  grid.children = [span.id, single.id]
  doc.nodes = { [grid.id]: grid, [span.id]: span, [single.id]: single }
  doc.pages[0].children = [grid.id]
  const { occupied } = computeGridOccupancy(doc, grid.id)
  expect(occupied).toEqual([[true, false], [true, true]])
  grid.layout = { ...grid.layout, stackingOrder: 'last-on-top' }
  expect(computeGridOccupancy(doc, grid.id).occupied).toEqual([[true, true], [true, false]])
})

test('compact JSON preserves explicit justifySelf and omits a cleared null value', () => {
  const { doc, grid } = gridDocument()
  grid.sizing = { ...defaultSizing(), justifySelf: 'end' }
  const compact = serializeDocumentJson(doc)
  expect(compact).toContain('"justifySelf":"end"')
  const parsed = parseDocumentJson(compact) as typeof doc
  expect(parsed.nodes[grid.id].sizing?.justifySelf).toBe('end')
  expect(serializeDocumentJson(parsed)).toBe(compact)
  grid.sizing = { ...defaultSizing(), justifySelf: null }
  const cleared = serializeDocumentJson(doc)
  expect(cleared).not.toContain('justifySelf')
  // Hydration restores the explicit null default and re-serialization strips
  // it byte-for-byte, so documents that never carry justifySelf stay stable.
  const reparsed = parseDocumentJson(cleared) as typeof doc
  expect(reparsed.nodes[grid.id].sizing?.justifySelf).toBeNull()
  expect(serializeDocumentJson(reparsed)).toBe(cleared)
})

test('grid drag preview targets empty cells, restores the original cell and commits one undo', async () => {
  await initializePicking()
  const { doc, grid, children } = gridDocument()
  const prepared = validateDocument(doc)
  const editor = new Editor(prepared)
  try {
    const first = children[0].id
    const base = editor.state.doc
    expect(gridCellAt(base, grid.id, { x: 150, y: 75 })).toEqual({ columnStart: 2, rowStart: 2 })
    expect(gridCellAt(base, grid.id, { x: 25, y: 25 })).toEqual({ columnStart: 1, rowStart: 1 })
    expect(editor.state.doc.nodes[first].sizing?.columnStart).toBeUndefined()

    editor.begin('布局内重排')
    expect(editor.previewLayoutOrder(first, { x: 150, y: 75 })).toBe(true)
    expect(editor.state.doc.nodes[first].sizing).toMatchObject({ columnStart: 2, rowStart: 2 })
    expect(editor.state.doc.nodes[first].transform[4]).toBeCloseTo(100)
    expect(editor.state.doc.nodes[first].transform[5]).toBeCloseTo(50)

    // Returning to the start cell restores the original auto placement.
    expect(editor.previewLayoutOrder(first, { x: 25, y: 25 })).toBe(true)
    expect(editor.state.doc.nodes[first].sizing?.columnStart).toBeUndefined()
    expect(editor.state.doc.nodes[first].transform[4]).toBeCloseTo(0)

    expect(editor.previewLayoutOrder(first, { x: 150, y: 75 })).toBe(true)
    editor.commit()
    expect(editor.state.doc.nodes[first].sizing).toMatchObject({ columnStart: 2, rowStart: 2 })
    expect(editor.state.doc.nodes[children[1].id].sizing?.columnStart).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[first].sizing?.columnStart).toBeUndefined()
    expect(editor.state.doc.nodes[first].sizing?.rowStart).toBeUndefined()
    expect(editor.state.doc.nodes[first].transform[4]).toBeCloseTo(0)
  } finally {
    editor.dispose()
  }
})

test('grid occupancy advances the auto flow cursor for explicit column-start items', () => {
  const doc = blank('Grid cursor')
  doc.schemaVersion = 38
  const grid = node('frame', 0, 0, 300, 300)
  grid.layout = { ...defaultLayout(), mode: 'grid', columns: 3, fillRows: true, gap: 0, lineGap: 0, padding: [0, 0, 0, 0] }
  const auto = node('rectangle', 0, 0, 20, 20)
  const explicit = node('rectangle', 0, 0, 20, 20)
  explicit.sizing = { ...defaultSizing(), columnStart: 1 }
  const tail = node('rectangle', 0, 0, 20, 20)
  grid.children = [auto.id, explicit.id, tail.id]
  doc.nodes = { [grid.id]: grid, [auto.id]: auto, [explicit.id]: explicit, [tail.id]: tail }
  doc.pages[0].children = [grid.id]
  // Rust Pass 3: auto at (0,0) leaves cursor=1; explicit column 1 starts at
  // row 1 and advances cursor to 4; tail lands at (1,1).
  expect(computeGridOccupancy(doc, grid.id).occupied).toEqual([
    [true, false, false],
    [true, true, false],
  ])
})
