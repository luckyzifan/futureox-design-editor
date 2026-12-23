import { unzipSync, strFromU8 } from 'fflate'
import { afterEach, expect, test } from 'vitest'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { parseDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { scene } from './geometry'
import { blank, node, uid, validateDocument } from './model'
import {
  initialSketchGrids, layoutColumns, sketchGridFor, sketchGridMap, writeSketchGrid,
} from './sketch-canvas-grids'
import { createCanvasGuideIndex } from './canvas-guide-index'
import { removePagesAtomic } from './page-batch-commands'
import { layoutGridSnapTargets, smartGuidesSnapWorld } from './canvas-smart-guides'
import { getRulerOrigin, resetRulerOrigin, setRulerOrigin } from './guides-preferences'
import { interfacePreference } from './interface-preference'
import type { Drag } from './canvas-types'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function sketchPages(bytes: Uint8Array) {
  return Object.entries(unzipSync(bytes))
    .filter(([name]) => name.startsWith('pages/') && name.endsWith('.json'))
    .map(([, data]) => JSON.parse(strFromU8(data)))
}

test('Sketch grid settings export to native page and artboard fields without leaking and reimport', () => {
  const doc = blank('Grid roundtrip')
  const page = doc.pages[0]
  page.name = 'Grid page'
  const frame = node('frame', 24, 36, 320, 240)
  frame.name = 'Grid artboard'
  doc.nodes[frame.id] = frame
  page.children = [frame.id]
  const layout = {
    ...initialSketchGrids.layout,
    totalWidth: 320, offset: 24, columns: 4, outsideGutter: false, gutterWidth: 16,
    rowsEnabled: true, rowHeight: 48, gutterHeight: 8, horizontalLines: true,
    style: 'outline' as const,
  }
  const square = { ...initialSketchGrids.square, blockSize: 12, thickEvery: 5 }
  writeSketchGrid(doc, frame.id, 'layout', layout)
  writeSketchGrid(doc, frame.id, 'square', square)
  writeSketchGrid(doc, page.id, 'layout', {
    ...layout, columns: 6, totalWidth: 280, offset: 10, outsideGutter: true, gutterWidth: 12,
    rowsEnabled: false,
  })
  const originalMap = structuredClone(sketchGridMap(doc))
  const bytes = new Uint8Array(export_sketch_json(JSON.stringify(doc)))
  const files = unzipSync(bytes)
  const documentJson = JSON.parse(strFromU8(files['document.json']))
  expect('sketchCanvasGrids' in documentJson).toBe(false)
  expect(documentJson.userInfo['com.futureox.design-kernel'].sketchCanvasGrids).toEqual(originalMap)

  const exportedPage = sketchPages(bytes).find(p => p.name === 'Grid page')
  expect(exportedPage.layout).toMatchObject({
    _class: 'layoutGrid', numberOfColumns: 6, gutterWidth: 12, guttersOutside: true,
  })
  const exportedFrame = exportedPage.layers.find((layer: { name?: string }) => layer.name === 'Grid artboard')
  expect(exportedFrame.layout).toMatchObject({
    _class: 'layoutGrid', numberOfColumns: 4, gutterWidth: 16, guttersOutside: false,
    drawHorizontal: true, drawHorizontalLines: true, isEnabled: true,
  })
  expect(exportedFrame.layout.columnWidth).toBeCloseTo(68, 10)
  expect(exportedFrame.grid).toMatchObject({
    _class: 'simpleGrid', isEnabled: true, gridSize: 12, thickGridTimes: 5,
  })

  const reopened = validateDocument(parseDocumentJson(import_sketch_json(bytes)).document)
  expect(sketchGridMap(reopened)).toEqual(originalMap)
  expect(sketchGridFor(sketchGridMap(reopened), frame.id)).toEqual({ layout, square })
  expect(reopened.pages[0].id).toBe(page.id)
})

test('ruler origin stays page-local and round-trips through .sketch including double-click reset', () => {
  const doc = blank('Ruler origins')
  const first = doc.pages[0]
  first.name = 'First'
  const second = { id: uid(), name: 'Second', background: '#ffffff', children: [] as string[] }
  doc.pages.push(second)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.switchPage(first.id)
  setRulerOrigin(editor, { x: 120, y: 80 })
  expect(getRulerOrigin(editor)).toEqual({ x: 120, y: 80 })
  editor.switchPage(second.id)
  expect(getRulerOrigin(editor)).toEqual({ x: 0, y: 0 })
  setRulerOrigin(editor, { x: -15, y: 40 })
  editor.switchPage(first.id)
  expect(getRulerOrigin(editor)).toEqual({ x: 120, y: 80 })

  const bytes = new Uint8Array(export_sketch_json(JSON.stringify(editor.authoredDocument)))
  const exportedPages = sketchPages(bytes)
  const firstPage = exportedPages.find(page => page.name === 'First')
  const secondPage = exportedPages.find(page => page.name === 'Second')
  expect(firstPage.horizontalRulerData.base).toBe(120)
  expect(firstPage.verticalRulerData.base).toBe(80)
  expect(secondPage.horizontalRulerData.base).toBe(-15)
  expect(secondPage.verticalRulerData.base).toBe(40)

  const reopened = validateDocument(parseDocumentJson(import_sketch_json(bytes)).document)
  const reopenedEditor = new Editor(reopened)
  editors.push(reopenedEditor)
  reopenedEditor.switchPage(first.id)
  expect(getRulerOrigin(reopenedEditor)).toEqual({ x: 120, y: 80 })
  reopenedEditor.switchPage(second.id)
  expect(getRulerOrigin(reopenedEditor)).toEqual({ x: -15, y: 40 })

  reopenedEditor.switchPage(first.id)
  expect(resetRulerOrigin(reopenedEditor)).toBe(true)
  expect(getRulerOrigin(reopenedEditor)).toEqual({ x: 0, y: 0 })
  const resetBytes = new Uint8Array(export_sketch_json(JSON.stringify(reopenedEditor.authoredDocument)))
  const resetFirst = sketchPages(resetBytes).find(page => page.name === 'First')
  expect(resetFirst.horizontalRulerData.base).toBe(0)
  expect(resetFirst.verticalRulerData.base).toBe(0)
  const resetReopened = validateDocument(parseDocumentJson(import_sketch_json(resetBytes)).document)
  const resetEditor = new Editor(resetReopened)
  editors.push(resetEditor)
  resetEditor.switchPage(first.id)
  expect(getRulerOrigin(resetEditor)).toEqual({ x: 0, y: 0 })
})

test('atomic batch page deletion restores the surviving page on redo', () => {
  const doc = blank('Batch pages')
  const editor = new Editor(doc)
  editors.push(editor)
  editor.addPage()
  editor.addPage()
  const originalPages = editor.state.doc.pages.map(page => page.id)
  const active = editor.state.page
  const deleted = new Set([active, originalPages[0]])
  expect(removePagesAtomic(editor, [...deleted])).toBe(true)
  const remaining = editor.state.doc.pages.map(page => page.id)
  expect(remaining).toEqual(originalPages.filter(id => !deleted.has(id)))
  expect(editor.state.page).toBe(remaining[0])
  editor.undo()
  expect(editor.state.doc.pages.map(page => page.id)).toEqual(originalPages)
  expect(editor.state.page).toBe(active)
  editor.redo()
  expect(editor.state.doc.pages.map(page => page.id)).toEqual(remaining)
  expect(editor.state.page).toBe(remaining[0])
})

test('Sketch canvas layout grids supply snap lines, hide legacy grids and stay out of dimension targets', () => {
  interfacePreference.set({ uiMode: 'sketch', sketchGuides: true })
  const doc = blank('Grid snapping')
  const page = doc.pages[0]
  const frame = node('frame', 40, 30, 320, 240)
  frame.name = 'Snap frame'
  frame.layoutGrid = {
    axis: 'column', count: 2, gutter: 0, margin: 0, color: '#ff0000', visible: true, opacity: 0.1,
  }
  const moving = node('rectangle', 100, 100, 40, 40)
  const sibling = node('rectangle', 300, 100, 80, 60)
  doc.nodes[frame.id] = frame
  doc.nodes[moving.id] = moving
  doc.nodes[sibling.id] = sibling
  page.children = [frame.id, moving.id, sibling.id]
  expect(layoutGridSnapTargets(doc, [frame.id]).some(target => target.x === 40)).toBe(true)

  const layout = {
    ...initialSketchGrids.layout, totalWidth: 280, offset: 20, columns: 3,
    outsideGutter: false, gutterWidth: 20, rowsEnabled: false,
  }
  writeSketchGrid(doc, frame.id, 'layout', layout)
  const targets = layoutGridSnapTargets(doc, [frame.id])
  expect(targets.map(target => target.x)).toEqual([60, 140, 160, 240, 260, 340])
  expect(targets.some(target => target.x === 40)).toBe(false)
  const frameSnap = smartGuidesSnapWorld({ x: 63, y: 50, width: 20, height: 20 }, undefined, targets, 5)
  expect(frameSnap.dx).toBe(-3)
  expect(frameSnap.guides[0]?.position).toBe(60)

  const pageLayout = {
    ...initialSketchGrids.layout, totalWidth: 200, offset: 0, columns: 2,
    outsideGutter: false, gutterWidth: 10, rowsEnabled: false,
  }
  writeSketchGrid(doc, page.id, 'layout', pageLayout)
  const pageTargets = layoutGridSnapTargets(doc, [page.id])
  expect(pageTargets.map(target => target.x)).toEqual(
    layoutColumns(pageLayout).flatMap(column => [column.x, column.x + column.width]),
  )

  doc.schemaVersion = 12
  page.guides = [{ id: uid(), axis: 'x', position: 102 }]
  writeSketchGrid(doc, page.id, 'layout', { ...pageLayout, totalWidth: 100, offset: 500, columns: 1 })
  const editor = new Editor(doc)
  editors.push(editor)
  editor.set({ rulers: true })
  const entries = scene(editor.state.doc, editor.state.page)
  const drag = { kind: 'move', ids: [moving.id], originalIds: [moving.id] } as unknown as Drag
  const visible = createCanvasGuideIndex(editor, entries, drag, 'sketch')
  try {
    expect(visible.rulers).toBe(true)
    expect(visible.dimensionTargets?.length).toBeGreaterThan(0)
    expect(visible.dimensionTargets?.every(target => target.width > 0 && target.height > 0)).toBe(true)
    const snapped = visible.index?.snap({ x: 103, y: 100, width: 20, height: 20 }, 5)
    expect(snapped?.dx).toBe(-1)
    expect(snapped?.guides[0]?.position).toBe(102)
  } finally {
    visible.index?.free()
  }

  interfacePreference.set({ sketchGuides: false })
  const hidden = createCanvasGuideIndex(editor, entries, drag, 'sketch')
  try {
    expect(hidden.rulers).toBe(false)
    const snapped = hidden.index?.snap({ x: 103, y: 100, width: 20, height: 20 }, 5)
    expect(snapped?.dx).toBe(0)
  } finally {
    hidden.index?.free()
  }
})
