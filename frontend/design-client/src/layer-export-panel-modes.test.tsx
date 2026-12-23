// @ts-expect-error jsdom is a test-only runtime dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import * as exportApi from './export'
import { setSketchExportSize } from './export-metadata'
import { interfacePreference } from './interface-preference'
import {
  FIGMA_LAYER_EXPORT_FORMATS,
  SKETCH_LAYER_EXPORT_FORMATS,
  layerExportFormatOptions,
  nextFigmaExportSuffix,
} from './layer-export-choices'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { NodeExportPanel } from './NodeExportPanel'
import { blank, node, uid } from './model'
import { PendingEditContext } from './pending-edit-context'

const editors: Editor[] = []
let dom: JSDOM
let root: Root

beforeEach(async () => {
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function layer(format: 'png' | 'eps' | 'webp' = 'png') {
  const doc = blank()
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.exportSettings = [{ id: uid(), format, scale: 1, suffix: '' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, shape }
}

test('format lists stay on their mode, and an imported foreign format stays visible', () => {
  const support=vi.spyOn(exportApi,'supportsAvifEncode').mockReturnValue(true)
  expect(layerExportFormatOptions(false, 'png')).toEqual([...SKETCH_LAYER_EXPORT_FORMATS])
  expect(layerExportFormatOptions(true, 'png')).toEqual([...FIGMA_LAYER_EXPORT_FORMATS])
  expect(layerExportFormatOptions(true, 'eps')).toEqual([...FIGMA_LAYER_EXPORT_FORMATS, 'eps'])
  expect(layerExportFormatOptions(true, 'webp')).toEqual([...FIGMA_LAYER_EXPORT_FORMATS, 'webp'])
  support.mockReturnValue(false)
  expect(layerExportFormatOptions(false,'png')).toEqual(SKETCH_LAYER_EXPORT_FORMATS.filter(format=>format!=='avif'))
  expect(layerExportFormatOptions(false,'avif')).toEqual([...SKETCH_LAYER_EXPORT_FORMATS])
  expect(layerExportFormatOptions(true,'avif')).toEqual([...FIGMA_LAYER_EXPORT_FORMATS,'avif'])
  expect(nextFigmaExportSuffix('', { unit: 'x', value: 1 }, { unit: 'x', value: 2 })).toBe('@2x')
  expect(nextFigmaExportSuffix('@2x', { unit: 'x', value: 2 }, { unit: 'x', value: 1 })).toBe('')
  expect(nextFigmaExportSuffix('-detail', { unit: 'x', value: 1 }, { unit: 'x', value: 2 })).toBe('-detail')
  expect(nextFigmaExportSuffix('@2x', { unit: 'x', value: 2 }, { unit: 'w', value: 512 })).toBe('')
  expect(nextFigmaExportSuffix('-detail', { unit: 'x', value: 2 }, { unit: 'w', value: 512 })).toBe('-detail')
})

test('Figma hides Sketch formats and shows an imported 512w preset instead of scale 0', async () => {
  vi.spyOn(exportApi,'supportsAvifEncode').mockReturnValue(true)
  const { editor, shape } = layer()
  setSketchExportSize(editor.state.doc, editor.state.doc.nodes[shape.id], 0, { unit: 'w', value: 512 })
  const figma = renderToStaticMarkup(createElement(NodeExportPanel, {
    editor, node: editor.state.doc.nodes[shape.id], figmaMode: true,
  }))
  expect(figma).toContain('aria-label="导出格式 1"')
  expect(figma).toContain('aria-label="导出预设"')
  expect(figma).not.toContain('前后缀模式')
  expect(figma).toContain('data-value="512w"')
  expect(figma).toContain('>512w<')
  expect(figma).not.toContain('data-value="0x"')

  const sketch = renderToStaticMarkup(createElement(NodeExportPanel, {
    editor, node: editor.state.doc.nodes[shape.id], figmaMode: false,
  }))
  expect(sketch).toContain('aria-label="导出格式 1"')
  expect(sketch).toContain('aria-label="导出预设"')
  expect(sketch).toContain('前后缀模式 1')

  // Export formats are an in-app MenuSelect listbox (#3483): open it to read the options.
  const formatOptions = async (figmaMode: boolean) => {
    await act(async () => {
      root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[shape.id]} figmaMode={figmaMode} />)
    })
    const trigger = () => document.querySelector<HTMLButtonElement>('button[aria-label="导出格式 1"]')!
    expect(trigger().classList.contains('menu-select-trigger')).toBe(true)
    await act(async () => { trigger().click() })
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="导出格式 1"] [role="option"]')]
      .map(option => [option.dataset.value, option.textContent])
    await act(async () => { trigger().click() })
    return options
  }
  expect(await formatOptions(true)).toEqual([['png', 'PNG'], ['jpeg', 'JPG'], ['svg', 'SVG'], ['pdf', 'PDF']])
  expect(await formatOptions(false)).toEqual([
    ['png', 'PNG'], ['svg', 'SVG'], ['jpeg', 'JPEG'], ['jpg', 'JPG（Sketch）'], ['webp', 'WebP'], ['avif', 'AVIF'],
    ['pdf', 'PDF'], ['pdf-vector', 'PDF（矢量）'], ['tiff', 'TIFF'], ['heic', 'HEIC'], ['eps', 'EPS（仅 Sketch 往返）'],
  ])
})

test('choosing 2x in Figma fills @2x and 512w stores the absolute size', async () => {
  const { editor, shape } = layer()
  await act(async () => {
    root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[shape.id]} figmaMode />)
  })
  const choose = async (value: string) => {
    const preset = document.querySelector<HTMLButtonElement>('button[aria-label="导出倍率预设 1"]')!
    await act(async () => { preset.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)!.click() })
    await act(async () => {
      root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[shape.id]} figmaMode />)
    })
  }
  await choose('2x')
  expect(editor.state.doc.nodes[shape.id].exportSettings?.[0]).toMatchObject({ scale: 2, suffix: '@2x' })
  await choose('512w')
  const stored = editor.state.doc.nodes[shape.id]
  expect(stored.exportSettings?.[0].scale).toBe(0)
  expect(stored.exportSettings?.[0].suffix).toBe('')
  const size = document.querySelector<HTMLInputElement>('input[aria-label="导出倍率 1"]')!
  expect(size.value).toContain('512w')
  expect(size.value).not.toBe('0')
})

test('a multi-selection can add the same Figma scale preset', async () => {
  const doc = blank()
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('ellipse', 80, 0, 40, 40)
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([a.id, b.id])
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const render = () => root.render(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[a.id, b.id].map(id => editor.state.doc.nodes[id])} />
    </PendingEditContext.Provider>,
  )
  await act(async () => { render() })
  expect(document.querySelector('[data-property-section="export"]')).not.toBeNull()
  expect(document.querySelector('select[aria-label="所选图层导出预设"]')).toBeNull()
  expect(document.querySelector('select[aria-label="所选图层导出倍率"]')).toBeNull()
  const scale = document.querySelector<HTMLButtonElement>('button[aria-label="所选图层导出倍率"]')!
  expect(scale.getAttribute('role')).toBe('combobox')
  await act(async () => { scale.click() })
  const option = document.querySelector<HTMLButtonElement>(
    '[role="listbox"][aria-label="所选图层导出倍率"] [role="option"][data-value="512w"]',
  )!
  expect(option).not.toBeNull()
  await act(async () => { option.click() })
  for (const id of [a.id, b.id]) {
    const setting = editor.state.doc.nodes[id].exportSettings?.[0]
    expect(setting?.scale).toBe(0)
    expect(setting?.suffix).toBe('')
    const metadata = editor.state.doc.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, string> }> | undefined
    const fields = JSON.parse(metadata?.[id]?.bindings?.sketchExportFormatFields ?? '[]')
    expect(fields).toEqual([{ index: 0, fields: { absoluteSize: 512, visibleScaleType: 1 } }])
  }
})
