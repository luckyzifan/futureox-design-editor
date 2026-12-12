import { expect, it } from 'vitest'
import { blank, node } from './model'
import {
  initialSketchGrids, layoutColumns, layoutColumnWidth, sketchGridFor, sketchGridMap,
  validSketchLayout, writeSketchGrid,
} from './sketch-canvas-grids'

it('treats outside gutters as two halves of one gutter and centers the same total width', () => {
  const grid = { ...initialSketchGrids.layout, totalWidth: 960, offset: 20, columns: 12, gutterWidth: 20 }
  expect(layoutColumnWidth(grid)).toBe(60)
  const outside = layoutColumns(grid)
  expect(outside[0]).toEqual({ x: 30, width: 60 })
  expect(outside.at(-1)!.x + outside.at(-1)!.width).toBe(970)
  const inside = layoutColumns({ ...grid, outsideGutter: false })
  expect(inside[0].x).toBe(20)
  expect(inside.at(-1)!.x + inside.at(-1)!.width).toBeCloseTo(980, 10)
  expect(validSketchLayout({ ...grid, totalWidth: 10 })).toBe(false)
})

it('stores independent settings for the page and the frame while preserving the authored layers', () => {
  const doc = blank()
  const frame = node('frame', 20, 40, 420, 280)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const pageId = doc.pages[0].id
  const geometry = JSON.stringify(doc.nodes)
  const square = { ...initialSketchGrids.square, blockSize: 13, thickEvery: 5 }
  writeSketchGrid(doc, pageId, 'square', square)
  writeSketchGrid(doc, frame.id, 'square', { ...square, blockSize: 27 })
  writeSketchGrid(doc, frame.id, 'layout', { ...initialSketchGrids.layout, totalWidth: 360, style: 'outline' })
  expect(sketchGridFor(sketchGridMap(doc), pageId)).toEqual({ square })
  expect(sketchGridFor(sketchGridMap(doc), frame.id)).toMatchObject({ square: { blockSize: 27 }, layout: { totalWidth: 360 } })
  expect(JSON.stringify(doc.nodes)).toBe(geometry)
  expect(() => writeSketchGrid(doc, frame.id, 'square', { ...square, dark: 'url(external)' })).toThrow()
  expect(sketchGridFor(sketchGridMap(doc), frame.id).square?.dark).toBe(square.dark)
})
