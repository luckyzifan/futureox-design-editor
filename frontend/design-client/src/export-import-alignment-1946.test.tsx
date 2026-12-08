// @ts-expect-error jsdom is a test-only runtime dependency
import { JSDOM } from 'jsdom'
import React, { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { planAllAssets } from './all-assets-plan'
import { Editor } from './engine'
import {
  applySketchExportPreset,
  readLayerExportOptions,
  setLayerExportOptions,
} from './export-metadata'
import { figExportSettings } from './import-fig-properties'
import { interfacePreference } from './interface-preference'
import { RASTER_FILE_ACCEPT, RASTER_IMPORT_EXTENSION, RASTER_MIME_TYPES } from './embedded-raster'
import { NodeExportPanel } from './NodeExportPanel'
import { blank, node, paint, uid } from './model'

const editors: Editor[] = []
let dom: JSDOM
let root: Root

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'Event']) {
    vi.stubGlobal(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  root = createRoot(document.getElementById('root')!)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

test('#1946: Figma NodeExportPanel renders per-row options popover, single Export button, and collapsible Preview', async () => {
  const doc = blank()
  const rect = node('rectangle', 0, 0, 120, 80)
  rect.name = 'Card'
  rect.fills = [paint('#3b82f6')]
  rect.exportSettings = [{ id: uid(), format: 'svg', scale: 1, suffix: '' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)

  await act(async () => {
    root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[rect.id]} figmaMode />)
  })

  // Single primary Export [LayerName] button in Figma mode (no duplicate preview+export buttons)
  const buttons = [...document.querySelectorAll('button')].map(b => b.textContent?.trim())
  expect(buttons).toContain('导出 Card')
  expect(buttons).not.toContain('导出此图层…')
  expect(buttons).not.toContain('预览并导出此图层')
  // Collapsible live Preview section present
  expect(document.querySelector('details.node-export-live-preview summary')?.textContent).toBe('预览')

  // Open per-row ⋯ export options popover
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="导出选项 1"]')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.click())
  const popover = document.querySelector('[aria-label="导出选项面板 1"]')!
  expect(popover).not.toBeNull()
  expect(popover.textContent).toContain('忽略重叠图层')
  expect(popover.textContent).toContain('包含边界框')
  expect(popover.textContent).toContain('包含 "id" 属性')
  expect(popover.textContent).toContain('文字转轮廓')
  expect(popover.textContent).toContain('简化描边')

  const includeIdCheckbox = [...popover.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][2]
  await act(async () => includeIdCheckbox.click())
  expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[rect.id], 0).svgIncludeId).toBe(true)
})

test('#1946: Sketch NodeExportPanel exposes JPG quality slider and Android mdpi/ subdirectory presets', () => {
  const doc = blank()
  doc.schemaVersion = 10
  const rect = node('rectangle', 0, 0, 100, 60)
  rect.name = 'Photo'
  rect.exportSettings = [{ id: uid(), format: 'jpeg', scale: 1, suffix: '' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  setLayerExportOptions(doc, rect, 0, { jpegQuality: 85 })
  const editor = new Editor(doc)
  editors.push(editor)

  const html = renderToStaticMarkup(createElement(NodeExportPanel, {
    editor, node: editor.state.doc.nodes[rect.id], figmaMode: false,
  }))
  expect(html).toContain('aria-label="JPG 质量 1"')
  expect(html).toContain('85%')

  applySketchExportPreset(editor.state.doc, editor.state.doc.nodes[rect.id], 'android')
  const plan = planAllAssets(editor.state.doc, { scope: 'page', pageId: doc.pages[0].id, revision: 1 })
  expect(plan.tasks[0].path).toBe('mdpi/Photo.png')
  expect(plan.tasks[0].width).toBe(100)
  expect(plan.tasks[0].height).toBe(60)
})

test('#1946: FIG import retains per-row Figma export options without marking supported options incomplete', () => {
  const imported = figExportSettings([{
    imageType: 'SVG',
    constraint: { type: 'SCALE', value: 2 },
    suffix: '@2x',
    useAbsoluteBounds: true,
    contentsOnly: false,
    colorProfile: 'DISPLAY_P3',
    svgIdAttribute: true,
    svgOutlineText: false,
    svgSimplifyStroke: false,
  }], true)
  expect(imported.incomplete).toBe(false)
  expect(imported.retainedFields?.[0].fields).toMatchObject({
    useAbsoluteBounds: true,
    contentsOnly: false,
    colorProfile: 'DISPLAY_P3',
    svgIncludeId: true,
    svgOutlineText: false,
    svgSimplifyStroke: false,
  })
})

test('#1946: AllAssetsExport shows checkerboard thumbnails, pixel dimensions, layer focus, and desktop folder export', async () => {
  const doc = blank()
  const rect = node('rectangle', 20, 30, 120, 80)
  rect.name = 'Hero'
  rect.exportSettings = [{ id: uid(), format: 'png', scale: 2, suffix: '@2x' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)

  const exportAssetsDirectory = vi.fn(async () => ({ status: 'ok' as const, count: 1, displayName: 'out' }))
  ;(dom.window as unknown as Record<string, unknown>).coreDesktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    exportAssetsDirectory,
  }

  await act(async () => {
    root.render(<AllAssetsExport editor={editor} encode={async () => ({ bytes: new Uint8Array([137, 80, 78, 71]), width: 240, height: 160 })} />)
  })
  expect(document.querySelector('.all-assets-thumb.export-checkerboard-thumb')).not.toBeNull()
  expect(document.body.textContent).toContain('240 × 160')
  const focusBtn = document.querySelector<HTMLButtonElement>('.all-assets-layer-focus')!
  await act(async () => focusBtn.click())
  expect(editor.state.selection).toEqual([rect.id])

  const folderBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('导出到文件夹'))!
  expect(folderBtn).toBeDefined()
  await act(async () => folderBtn.click())
  expect(exportAssetsDirectory).toHaveBeenCalledOnce()
})

test('#1946: embedded raster admission includes HEIC alongside PNG, JPEG, WebP, GIF, and TIFF', () => {
  expect(RASTER_MIME_TYPES).toContain('image/heic')
  expect(RASTER_FILE_ACCEPT).toContain('.heic')
  expect(RASTER_IMPORT_EXTENSION.test('photo.heic')).toBe(true)
  expect(RASTER_IMPORT_EXTENSION.test('photo.heif')).toBe(true)
})
