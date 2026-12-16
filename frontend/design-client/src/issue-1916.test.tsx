// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { ExportPanel } from './ExportPanel'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchFindColor } from './SketchFindColor'
import { Editor } from './engine'
import { exportPixelExtent } from './export-pixel-size'
import { interfacePreference } from './interface-preference'
import { emptySystem } from './design-system'
import { blank, node, paint, uid, type DesignDocument } from './model'
import { documentColorChoices } from './sketch-find-color'
import { sketchComponentEntries, sketchSymbolItems } from './sketch-variants'

afterEach(() => interfacePreference.reset())

test('a variant set whose first child is not a component still lists every variant', () => {
  const doc = blank('Variants')
  const label = node('text', 0, 0, 80, 20)
  label.name = 'Title'
  const on = node('frame', 0, 28, 40, 40)
  on.name = 'On'
  on.component = { variants: { State: 'On' }, properties: {} }
  const off = node('frame', 48, 28, 40, 40)
  off.name = 'Off'
  off.component = { variants: { State: 'Off' }, properties: {} }
  const set = node('section', 0, 0, 100, 80)
  set.name = 'Button'
  set.componentSet = true
  set.children = [label.id, on.id, off.id]
  doc.nodes = { [label.id]: label, [on.id]: on, [off.id]: off, [set.id]: set }
  doc.pages[0].children = [set.id]
  expect(sketchComponentEntries(doc).map(item => item.name)).toEqual(['Button'])
  expect(sketchSymbolItems(doc).map(item => item.name).sort()).toEqual(['Button', 'Button/Off'])
})

test('document colors and color variables are selectable together', () => {
  const doc = blank('Colors')
  const swatch = uid()
  const system = emptySystem()
  system.collections.brand = { name: 'Brand', modes: ['light'], defaultMode: 'light' }
  system.variables[swatch] = { name: 'Accent', kind: 'color', collection: 'brand', values: { light: '#3366ff' } }
  system.activeModes.brand = 'light'
  doc.designSystem = system
  const shape = node('rectangle', 0, 0, 20, 20)
  shape.fills = [paint('#cc2200')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const choices = documentColorChoices(doc)
  expect(choices.map(choice => choice.label)).toEqual(expect.arrayContaining(['Brand / Accent', '#cc2200']))
})

test('export pixel extent matches the kernel outward rounding', () => {
  expect(exportPixelExtent(40, 1)).toBe(40)
  expect(exportPixelExtent(10.1, 1)).toBe(11)
  expect(exportPixelExtent(10, 2)).toBe(20)
  expect(exportPixelExtent(0, 1)).toBe(0)
})

test('components view lists a created component and variant, and the search field is one ring', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const editor = new Editor(blank('Components'))
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root: Root = createRoot(dom.window.document.getElementById('root')!)
  try {
    let id = ''
    editor.change('添加矩形', draft => {
      const shape = node('rectangle', 12, 16, 48, 32)
      shape.name = 'Badge'
      shape.fills = [paint('#2255aa')]
      draft.nodes[shape.id] = shape
      draft.pages[0].children.push(shape.id)
      id = shape.id
    })
    editor.select([id])
    const main = editor.createComponent()
    expect(editor.state.doc.nodes[main].component).toBeTruthy()
    editor.addVariant(main)
    const search = createRef<HTMLInputElement>()
    await act(async () => {
      root.render(<SketchComponentsView document={editor.authoredDocument} editor={editor} category="symbols"
        onCategory={() => {}} searchField={search} onInsert={() => {}} />)
    })
    const labels = [...dom.window.document.querySelectorAll('.asset-select')].map(node => node.getAttribute('aria-label'))
    expect(labels.some(label => label?.includes('Badge'))).toBe(true)
    expect(labels.length).toBeGreaterThan(1)
    expect(dom.window.document.querySelector('input.sketch-component-search')).toBeTruthy()
    expect(dom.window.document.body.textContent).not.toContain('此类别暂无本地资源')
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    vi.unstubAllGlobals()
    dom.window.close()
  }
})

test('find and replace lists document colors, and the export dialog shows depth and pixel size', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc: DesignDocument = blank('Export')
  const frame = node('frame', 0, 0, 120, 80)
  frame.name = 'Poster'
  const shape = node('rectangle', 8, 8, 40, 24)
  shape.fills = [paint('#cc2200')]
  frame.children = [shape.id]
  doc.nodes[frame.id] = frame
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dom.window.HTMLElement.prototype.focus = () => {}
  const root = createRoot(dom.window.document.getElementById('root')!)
  try {
    await act(async () => {
      root.render(<SketchFindColor editor={editor} doc={editor.state.doc} close={() => {}} />)
    })
    const finds = dom.window.document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="查找文档颜色"]')
    expect(finds).toBeTruthy()
    expect(dom.window.document.querySelector('select[aria-label="查找文档颜色"]')).toBeNull()
    await act(async () => { finds!.click() })
    const findOptions = [...dom.window.document.querySelectorAll('[role="listbox"] [role="option"]')]
      .map(option => option.textContent)
    expect(findOptions).toContain('#cc2200')
    await act(async () => {
      root.render(<ExportPanel editor={editor} onClose={() => {}} />)
    })
    expect(dom.window.document.querySelector('select[aria-label="导出色深"]')).toBeNull()
    const depth = dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="导出色深"]')
    expect(depth).toBeTruthy()
    expect(depth?.getAttribute('role')).toBe('combobox')
    expect(depth?.querySelector('.app-select-label')?.textContent).toBe('8-bit')
    await act(async () => { depth!.click() })
    const depthOptions = [...dom.window.document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="导出色深"] [role="option"]')]
    expect(depthOptions.map(option => option.dataset.value)).toEqual(['8', '16'])
    expect(depthOptions.map(option => option.textContent)).toEqual(['8-bit', '16-bit'])
    await act(async () => { depthOptions[0].click() })
    expect(dom.window.document.body.textContent).toContain('Poster')
    await vi.waitFor(() => {
      const size = dom.window.document.querySelector('[data-export-pixel-size]')
      expect(size?.textContent ?? '').toMatch(/\d+ × \d+ px/)
    }, { timeout: 20000 })
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    vi.unstubAllGlobals()
    dom.window.close()
  }
})
