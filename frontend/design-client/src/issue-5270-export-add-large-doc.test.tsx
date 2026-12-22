import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom } from './test-dom'
import { NodeExportPanel } from './NodeExportPanel'
import { Editor } from './engine'
import { blank, defaultLayerExportSetting, effect, node, paint, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import * as exportMetadata from './export-metadata'
import { pdfVectorIssues } from './export-metadata'
import * as geometry from './geometry'
import * as picking from './kernel/picking'
import * as compact from './document-compact-json'
import { prepareDocument } from './prepared-document'

let dom: ReturnType<typeof installDom>
let root: Root | null = null
const editors: Editor[] = []
const globals = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
  'Node', 'Event', 'KeyboardEvent',
]

beforeEach(() => {
  dom = installDom(globals, '<!doctype html><html><body><div id="root"></div></body></html>', 'https://design.invalid/')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

function openEditor(doc: DesignDocument) {
  const editor = new Editor(blank('opening placeholder'))
  editors.push(editor)
  editor.load(prepareDocument(doc))
  return editor
}

async function mountPanel(editor: Editor, rectId: string, figmaMode = true) {
  const { createRoot } = await import('react-dom/client')
  if (!root) root = createRoot(document.getElementById('root')!)
  const render = async () => {
    const current = editor.state.doc.nodes[rectId]
    if (!current) throw new Error('missing selected rectangle')
    await act(async () => {
      root?.render(<NodeExportPanel key={rectId} editor={editor} node={current} figmaMode={figmaMode} />)
    })
  }
  await render()
  return render
}

/** A Typography-style page with a small red rectangle nested in a Plugin
 * sample artboard plus thousands of unrelated layers. */
function largeDocument(): { doc: DesignDocument; rectId: string } {
  const doc = blank('Design system .italia - UI Kit Italia - source')
  doc.schemaVersion = 38
  const page = doc.pages[0]
  page.name = 'Typography'
  const artboard = node('frame', 0, 0, 1440, 2400)
  artboard.name = 'Plugin sample'
  const section = node('frame', 40, 40, 1200, 1800)
  section.name = 'Typography scale'
  const red = node('rectangle', 204, 476.97, 12, 12)
  red.name = 'red-rectangle'
  red.fills = [paint('#ff1f2d')]
  const extra = node('rectangle', 60, 60, 320, 120)
  extra.name = 'Specimen'
  doc.nodes[artboard.id] = artboard
  doc.nodes[section.id] = section
  doc.nodes[red.id] = red
  doc.nodes[extra.id] = extra
  section.children = [red.id, extra.id]
  artboard.children = [section.id]
  page.children = [artboard.id]
  for (let index = 0; index < 2000; index++) {
    const shape = node('rectangle', (index % 40) * 36, Math.floor(index / 40) * 24, 24, 16)
    shape.name = `Row ${index}`
    doc.nodes[shape.id] = shape
    page.children.push(shape.id)
  }
  return { doc, rectId: red.id }
}

describe('#5270 adding a layer export on a large document', () => {
  test('selection vector preflight walks only the selected subtree, not the whole page scene', () => {
    const { doc, rectId } = largeDocument()
    const scene = vi.spyOn(geometry, 'scene')
    const spatial = vi.spyOn(picking, 'kernelSpatialDocument')
    const rect = doc.nodes[rectId]
    rect.effects.push(effect('blur'))
    expect(pdfVectorIssues(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [rectId] }, true))
      .toContain('滤镜效果')
    expect(scene).not.toHaveBeenCalled()
    expect(spatial).not.toHaveBeenCalled()
  })

  test('clicking + next to Export in Figma layout adds an export setting without rebuilding the document', async () => {
    const { doc, rectId } = largeDocument()
    const editor = openEditor(doc)
    editor.select([rectId])
    const scene = vi.spyOn(geometry, 'scene')
    const spatial = vi.spyOn(picking, 'kernelSpatialDocument')
    const serialize = vi.spyOn(compact, 'serializeDocumentJson')
    const render = await mountPanel(editor, rectId)
    expect(scene).not.toHaveBeenCalled()
    const add = document.querySelector<HTMLButtonElement>('button[aria-label="添加图层导出设置"]')
    expect(add).not.toBeNull()
    await act(async () => { add?.click() })
    await render()
    expect(editor.state.doc.nodes[rectId].exportSettings).toHaveLength(1)
    expect(document.querySelector('[data-property-section="export"]')).not.toBeNull()
    expect(document.querySelector('button[aria-label="导出格式 1"]')).not.toBeNull()
    expect(scene).not.toHaveBeenCalled()
    expect(spatial).not.toHaveBeenCalled()
    expect(serialize).not.toHaveBeenCalled()
  })

  test('flat metadata edits reuse the spatial flat view without re-serializing the document', () => {
    const { doc, rectId } = largeDocument()
    const editor = openEditor(doc)
    const beforeView = picking.kernelSpatialDocument(editor.state.doc)
    expect(beforeView).toBe(editor.state.doc)
    const serialize = vi.spyOn(compact, 'serializeDocumentJson')
    editor.updateProperties([rectId], target => {
      target.exportSettings = [defaultLayerExportSetting()]
    }, '修改图层导出设置')
    const after = editor.state.doc
    expect(picking.kernelSpatialDocument(after)).toBe(after)
    expect(serialize).not.toHaveBeenCalled()
  })

  test('vector PDF preflight failure is caught and fails closed while keeping the panel mounted', async () => {
    const doc = blank('Vector preflight failure')
    doc.schemaVersion = 10
    const shape = node('rectangle', 0, 0, 80, 60)
    shape.exportSettings = [{ id: 'svg-export', format: 'pdf-vector', scale: 1, suffix: '' }]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = openEditor(doc)
    vi.spyOn(exportMetadata, 'pdfVectorIssues').mockImplementation(() => {
      throw new Error('preflight-budget-exhausted')
    })
    await mountPanel(editor, shape.id, false)
    const alert = document.querySelector('[data-testid="node-export-vector-preflight-error"]')
    expect(alert?.textContent).toContain('preflight-budget-exhausted')
    expect(alert?.textContent).toContain('矢量 PDF')
    expect(document.querySelector('[data-property-section="export"]')).not.toBeNull()
    expect(document.querySelector('button[aria-label="导出格式 1"]')).not.toBeNull()
    const format = document.querySelector<HTMLButtonElement>('button[aria-label="导出格式 1"]')
    await act(async () => { format?.click() })
    const option = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="pdf-vector"]')
    expect(option?.disabled).toBe(true)
    const exportButton = [...document.querySelectorAll<HTMLButtonElement>('button.wide-button')]
      .find(button => button.textContent?.includes('导出此图层'))
    expect(exportButton?.disabled).toBe(true)
  })
})
