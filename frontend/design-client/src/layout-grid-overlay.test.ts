import { expect, test } from 'vitest'
import { blank, node, defaultLayoutGrid } from './model'
import { layoutGridGuideLines, layoutGridRectangles } from './grid-overlay'

const documentWithFrame = (width: number, height: number) => {
  const d = blank()
  const frame = node('frame', 0, 0, width, height)
  d.nodes[frame.id] = frame
  d.pages[0].children = [frame.id]
  return { d, frame }
}

test('column grids lay lit bands through the kernel section predicate', () => {
  const { d, frame } = documentWithFrame(300, 200)
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'column', count: 3, gutter: 20, margin: 30, sectionSize: undefined }
  const bands = layoutGridRectangles(frame.layoutGrid, frame.id, d)
  // 3 columns, all lit (equal tracks): x = 30, 30+90, 30+180, width 70.
  // track = (300 - 2*30 - 2*20) / 3 = 100/3? -> 300-60-40=200, /3 = 66.67
  const track = (300 - 60 - 40) / 3
  expect(bands).toHaveLength(3)
  expect(bands[0].x).toBeCloseTo(30, 6)
  expect(bands[0].y).toBeCloseTo(0, 6)
  expect(bands[0].width).toBeCloseTo(track, 6)
  expect(bands[0].height).toBeCloseTo(200, 6)
  expect(bands[1].x).toBeCloseTo(30 + track + 20, 6)
  expect(bands[2].x).toBeCloseTo(30 + 2 * (track + 20), 6)
})

test('row and uniform grids cover both axis shapes', () => {
  const { d, frame } = documentWithFrame(200, 120)
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'row', count: 4, gutter: 0, margin: 0, sectionSize: undefined }
  const rows = layoutGridRectangles(frame.layoutGrid, frame.id, d)
  expect(rows).toHaveLength(4)
  expect(rows[0].height).toBeCloseTo(30, 6)
  expect(rows[3].y).toBeCloseTo(90, 6)

  // A continuous uniform grid (gutter 0) renders crisp boundary lines instead
  // of filled cells: 6 vertical boundaries plus 6 horizontal ones across the
  // 5 x 24px square spans.
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'uniform', count: 5, gutter: 0, margin: 0, sectionSize: undefined }
  const lines = layoutGridRectangles(frame.layoutGrid, frame.id, d)
  expect(lines).toHaveLength(12)
  expect(lines.every(line => line.width === 0 || line.height === 0)).toBe(true)
  expect(lines.filter(line => line.width === 0).map(line => line.x)).toEqual([0, 24, 48, 72, 96, 120])
  expect(lines.filter(line => line.width === 0).every(line => line.height === 120)).toBe(true)
  expect(lines.filter(line => line.height === 0).map(line => line.y)).toEqual([0, 24, 48, 72, 96, 120])
  expect(lines.filter(line => line.height === 0).every(line => line.width === 200)).toBe(true)

  // With a gutter the uniform grid still lays bounded square cells.
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'uniform', count: 5, gutter: 4, margin: 0, sectionSize: undefined }
  const cells = layoutGridRectangles(frame.layoutGrid, frame.id, d)
  expect(cells).toHaveLength(25)
  expect(cells.every(cell => cell.width > 0 && cell.height > 0)).toBe(true)
  expect(cells[0].width).toBeCloseTo(20.8, 6)
  expect(cells[24].x).toBeCloseTo(99.2, 6)
  expect(cells[24].y).toBeCloseTo(99.2, 6)
})

test('invisible grids render nothing', () => {
  const { d, frame } = documentWithFrame(200, 200)
  frame.layoutGrid = { ...defaultLayoutGrid(), visible: false }
  expect(layoutGridRectangles(frame.layoutGrid, frame.id, d)).toEqual([])
})

test('fixed and auto guides keep their section sizes when the frame changes', () => {
  const { d, frame } = documentWithFrame(1440, 1640)
  const column = { ...defaultLayoutGrid(), axis: 'column', alignment: 'start', sectionSize: 93,
    count: 12, gutter: 30 } as const
  const row = { ...column, axis: 'row', sectionSize: 300, count: 0 } as const
  expect(layoutGridRectangles(column, frame.id, d).map(rect => rect.width)).toEqual([...Array(11).fill(93),87])
  expect(layoutGridRectangles(row, frame.id, d).map(rect => rect.y)).toEqual([0,330,660,990,1320])
  frame.height = 1000
  expect(layoutGridRectangles(row, frame.id, d).map(rect => [rect.y,rect.height]))
    .toEqual([[0,300],[330,300],[660,300],[990,10]])
})

test('dense 8px and 16px uniform grids on a 1440x900 frame render bounded boundary lines', () => {
  const { d, frame } = documentWithFrame(1440, 900)
  for (const size of [8, 16]) {
    frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'uniform', alignment: 'start', sectionSize: size,
      count: 0, gutter: 0, margin: 0 }
    const lines = layoutGridRectangles(frame.layoutGrid, frame.id, d)
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.length).toBeLessThan(400)
    expect(lines.every(rect => rect.width <= 1e-9 || rect.height <= 1e-9)).toBe(true)
    expect(lines.some(rect => rect.width > 0 && rect.height <= 1e-9)).toBe(true)
    expect(lines.some(rect => rect.height > 0 && rect.width <= 1e-9)).toBe(true)
  }
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'uniform', alignment: 'start', sectionSize: 32,
    count: 0, gutter: 0, margin: 0 }
  // The coarse gutter-free grid joins the same boundary-line rendering.
  const coarse = layoutGridRectangles(frame.layoutGrid, frame.id, d)
  expect(coarse.length).toBeGreaterThan(0)
  expect(coarse.every(rect => rect.width <= 1e-9 || rect.height <= 1e-9)).toBe(true)
  expect(coarse.some(rect => rect.width > 0 && rect.height <= 1e-9)).toBe(true)
  expect(coarse.some(rect => rect.height > 0 && rect.width <= 1e-9)).toBe(true)
})

test('layout grid guide lines expose column and row boundaries for snapping', () => {
  const { d, frame } = documentWithFrame(300, 200)
  frame.transform = [1, 0, 0, 1, 40, 30]
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'column', count: 3, gutter: 20, margin: 30, sectionSize: undefined }
  const track = (300 - 60 - 40) / 3
  const vertical = layoutGridGuideLines(frame.layoutGrid, frame.id, d)
  expect(vertical.every(line => line.width === 0 && line.height === 200)).toBe(true)
  expect(vertical.map(line => Math.round(line.x * 1000) / 1000)).toContain(70)
  expect(vertical.map(line => Math.round(line.x * 1000) / 1000)).toContain(Math.round((40 + 30 + track + 20) * 1000) / 1000)
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'row', count: 2, gutter: 10, margin: 20, sectionSize: undefined }
  const horizontal = layoutGridGuideLines(frame.layoutGrid, frame.id, d)
  expect(horizontal.every(line => line.height === 0 && line.width === 300)).toBe(true)
  expect(horizontal.map(line => line.y)).toContain(50)
  frame.layoutGrid = { ...defaultLayoutGrid(), axis: 'column', visible: false }
  expect(layoutGridGuideLines(frame.layoutGrid, frame.id, d)).toEqual([])
})
