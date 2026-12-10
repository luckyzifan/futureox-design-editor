// @ts-expect-error jsdom is a test-only runtime dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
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

function optionValues(html: string, label: string) {
  const select = new RegExp(`aria-label="${label}"[\\s\\S]*?</select>`).exec(html)?.[0] ?? ''
  return [...select.matchAll(/value="([^"]+)"/g)].map(match => match[1])
}

test('format lists stay on their mode, and an imported foreign format stays visible', () => {
  expect(layerExportFormatOptions(false, 'png')).toEqual([...SKETCH_LAYER_EXPORT_FORMATS])
  expect(layerExportFormatOptions(true, 'png')).toEqual([...FIGMA_LAYER_EXPORT_FORMATS])
  expect(layerExportFormatOptions(true, 'eps')).toEqual([...FIGMA_LAYER_EXPORT_FORMATS, 'eps'])
  expect(layerExportFormatOptions(true, 'webp')).toEqual([...FIGMA_LAYER_EXPORT_FORMATS, 'webp'])
  expect(nextFigmaExportSuffix('', { unit: 'x', value: 1 }, { unit: 'x', value: 2 })).toBe('@2x')
  expect(nextFigmaExportSuffix('@2x', { unit: 'x', value: 2 }, { unit: 'x', value: 1 })).toBe('')
  expect(nextFigmaExportSuffix('-detail', { unit: 'x', value: 1 }, { unit: 'x', value: 2 })).toBe('-detail')
  expect(nextFigmaExportSuffix('@2x', { unit: 'x', value: 2 }, { unit: 'w', value: 512 })).toBe('')
  expect(nextFigmaExportSuffix('-detail', { unit: 'x', value: 2 }, { unit: 'w', value: 512 })).toBe('-detail')
})

test('Figma hides Sketch formats and shows an imported 512w preset instead of scale 0', () => {
  const { editor, shape } = layer()
  setSketchExportSize(editor.state.doc, editor.state.doc.nodes[shape.id], 0, { unit: 'w', value: 512 })
  const figma = renderToStaticMarkup(createElement(NodeExportPanel, {
    editor, node: editor.state.doc.nodes[shape.id], figmaMode: true,
  }))
  // Figma's PDF row is the vector writer with an exact bitmap fallback,
  // never the raster-only 'pdf' preset.
  expect(optionValues(figma, '导出格式 1')).toEqual(['png', 'jpeg', 'svg', 'pdf-vector'])
  expect(figma).toContain('>PDF<')
  expect(figma).toContain('>JPG<')
  expect(figma).not.toContain('EPS（仅 Sketch 往返）')
  expect(figma).not.toContain('导出预设')
  expect(figma).not.toContain('前后缀模式')
  expect(figma).toContain('value="512w"')
  expect(figma).toContain('512w')
  expect(figma).not.toContain('value="0x"')

  const sketch = renderToStaticMarkup(createElement(NodeExportPanel, {
    editor, node: editor.state.doc.nodes[shape.id],
  }))
  expect(optionValues(sketch, '导出格式 1')).toEqual([...SKETCH_LAYER_EXPORT_FORMATS])
  expect(sketch).toContain('aria-label="导出预设"')
  expect(sketch).toContain('前后缀模式 1')
})

test('choosing 2x in Figma fills @2x and 512w stores the absolute size', async () => {
  const { editor, shape } = layer()
  await act(async () => {
    root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[shape.id]} figmaMode />)
  })
  const choose = async (value: string) => {
    const preset = document.querySelector<HTMLSelectElement>('select[aria-label="导出倍率预设 1"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(preset, value)
      preset.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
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
  const scale = document.querySelector<HTMLSelectElement>('select[aria-label="所选图层导出倍率"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(scale, '512w')
    scale.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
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
