// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { ExportPanel } from './ExportPanel'
import { defaultExportRegion, exportPixelSize, previewRasterScale } from './export-pixel-size'
import { rasterExportBounds, svgSource } from './export'
import { layerPresetTarget } from './export-metadata'
import { importFig } from './import-fig'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { layerPreviewCaptionSize } from './NodeExportPanel'

afterEach(() => interfacePreference.reset())

function pageDoc() {
  const doc = blank('Page bounds')
  const frame = node('frame', 100, 50, 1440, 1030)
  frame.name = 'Board'
  const accent = node('rectangle', 8, 8, 40, 24)
  accent.fills = [paint('#1ce0eb')]
  frame.children = [accent.id]
  doc.nodes[frame.id] = frame
  doc.nodes[accent.id] = accent
  doc.pages[0].children = [frame.id]
  return { doc, frame, pageId: doc.pages[0].id }
}

test('#3266 an untouched custom region defaults to the current page content, not a 24 × 24 patch', () => {
  const { doc, frame, pageId } = pageDoc()
  expect(defaultExportRegion(doc, pageId)).toEqual({ x: 100, y: 50, width: 1440, height: 1030 })
  expect(defaultExportRegion(doc, pageId, [frame.id])).toEqual({ x: 100, y: 50, width: 1440, height: 1030 })
  const empty = blank('Empty')
  expect(defaultExportRegion(empty, empty.pages[0].id)).toEqual({ x: 0, y: 0, width: 24, height: 24 })
})

test('#3266 page preview uses page content plus padding and the custom region matches the page content', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, pageId } = pageDoc()
  expect(exportPixelSize(rasterExportBounds(doc, pageId, { kind: 'page', padding: 40 }, 'png'), 1))
    .toEqual({ width: 1520, height: 1110 })
  expect(previewRasterScale(rasterExportBounds(doc, pageId, { kind: 'page', padding: 40 }, 'png'))).toBeCloseTo(192 / 1520)

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  const globals = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'Document']
  for (const name of globals) vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Worker', undefined)
  const editor = new Editor(doc)
  const root = createRoot(dom.window.document.getElementById('root')!)
  try {
    await act(async () => { root.render(<ExportPanel editor={editor} onClose={() => {}} />) })
    await vi.waitFor(() => {
      expect(dom.window.document.querySelector('[data-export-pixel-size]')?.textContent).toBe('1520 × 1110 px')
    })
    // Preview rendering status is shown while the raster preview is pending.
    expect(dom.window.document.querySelector('.export-live-preview-status')?.textContent).toBe('正在生成预览…')

    const radios = [...dom.window.document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')]
    await act(async () => { radios[2].click() })
    const inputs = [...dom.window.document.querySelectorAll<HTMLInputElement>('input[aria-label^="切片 "]')]
    const values = Object.fromEntries(inputs.map(input => [input.getAttribute('aria-label'), input.value]))
    expect(values).toMatchObject({ '切片 x': '100', '切片 y': '50', '切片 width': '1440', '切片 height': '1030' })
    await vi.waitFor(() => {
      expect(dom.window.document.querySelector('[data-export-pixel-size]')?.textContent).toBe('1440 × 1030 px')
    })
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
    vi.unstubAllGlobals()
  }
})

test('#3228 the real Style Guide vector previews 180 × 130 without an added SVG stroke border', async () => {
  const bytes = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/01有料素材.fig', import.meta.url))
  const imported = importFig(new Uint8Array(bytes), '01有料素材.fig')
  const doc = imported.document
  const page = doc.pages.find(item => item.name === 'Style Guide')!
  const swatch = Object.values(doc.nodes).find(item => item.name === '#1CE0EB')!
  expect(swatch.width).toBe(180)
  expect(swatch.height).toBe(130)
  expect(swatch.strokes).toEqual([])
  const setting = { format: 'svg' as const, scale: 1, suffix: '', includeBoundingBox: false }
  for (const figmaMode of [true, false]) {
    const target = layerPresetTarget(doc, swatch, setting, figmaMode)
    const box = rasterExportBounds(doc, page.id, target, 'svg')
    expect(box).toMatchObject({ width: 180, height: 130 })
    expect(layerPreviewCaptionSize(doc, swatch, target, box, 1)).toEqual({ width: 180, height: 130 })
    const { source } = svgSource(doc, page.id, target, 1)
    expect(source).toContain('width="180" height="130"')
    expect(source).not.toContain('stroke')
    expect(source.toLowerCase()).not.toContain('303344')
  }
})

test('#3329 the Welcome frame selection and matching custom region share the 345 × 21 viewport', async () => {
  const bytes = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/01有料素材.fig', import.meta.url))
  const imported = importFig(new Uint8Array(bytes), '01有料素材.fig')
  const doc = imported.document
  const page = doc.pages[0]
  const frame = Object.values(doc.nodes).find(item =>
    item.kind === 'frame' && item.name === 'Welcome text' && Math.round(item.width) === 345 && Math.round(item.height) === 21)
  expect(frame).toBeTruthy()
  const selectionBox = rasterExportBounds(doc, page.id, { kind: 'selection', nodeIds: [frame!.id] }, 'png')
  expect(selectionBox).toMatchObject({ width: 345, height: 21 })
  const region = { x: selectionBox.x, y: selectionBox.y, width: selectionBox.width, height: selectionBox.height }
  expect(rasterExportBounds(doc, page.id, { kind: 'slice', bounds: region }, 'png')).toEqual(region)
  // Keep the fixture contract anchored to the real layer coordinates.
  const target = { kind: 'selection' as const, nodeIds: [frame!.id], boundsMode: 'layer-box' as const }
  const box = rasterExportBounds(doc, page.id, target, 'png')
  expect(box.width).toBe(345)
  expect(box.height).toBe(21)
})
