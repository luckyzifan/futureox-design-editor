// @vitest-environment jsdom
// Regression tests for Linux export status issues #3264, #3268, #3270 and #3271.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { canvasStatusLabel, presentKernelStatus } from './canvas-status-label'
import { presentExportError } from './export-error-text'
import { ExportLivePreview } from './ExportLivePreview'
import { NodeExportPanel } from './NodeExportPanel'
import { Editor } from './engine'
import { blank, node } from './model'
import { resourceLimits } from './resource-budget'
import { interfacePreference } from './interface-preference'
import * as exportModule from './export'

let host: HTMLDivElement
let root: Root
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  interfacePreference.reset()
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#3264 PREVIEW_CANCELLED is presented as a plain localized cancellation, never as an internal code', () => {
  for (const message of ['PREVIEW_CANCELLED', 'Error: PREVIEW_CANCELLED', 'Worker aborted: PREVIEW_CANCELLED']) {
    expect(canvasStatusLabel(message)).toBe('预览已取消')
    expect(presentKernelStatus(message, 'zh-CN')).toBe('预览已取消')
    expect(presentKernelStatus(message, 'en')).toBe('Preview cancelled.')
  }
})

test('#3268 export preview failure explains the scene path budget in the interface language', async () => {
  const doc = blank('Page export')
  const frame = node('frame', 0, 0, 120, 80)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  vi.stubGlobal('Worker', class {})
  const spy = vi.spyOn(exportModule, 'exportImage').mockRejectedValue(new Error('Scene path budget exceeded'))

  await act(async () => {
    root.render(<ExportLivePreview doc={doc} pageId={doc.pages[0].id} target={{ kind: 'page', padding: 0 }} scale={1} format="png" label={zh => zh} />)
  })
  await vi.waitFor(() => expect(host.querySelector('.dialog-status-note')?.textContent)
    .toBe('场景路径数量超过内核预算，无法生成此导出预览。请选择较小的区域或图层。'))
  expect(host.textContent).not.toContain('Scene path budget exceeded')
  expect(spy).toHaveBeenCalled()

  await act(async () => {
    root.render(<ExportLivePreview doc={doc} pageId={doc.pages[0].id} target={{ kind: 'page', padding: 0 }} scale={1} format="png" label={(_zh, en) => en} />)
  })
  await vi.waitFor(() => expect(host.querySelector('.dialog-status-note')?.textContent)
    .toBe('Scene path budget exceeded, so this export preview cannot be rendered. Choose a smaller area or layer.'))
})

test('presentExportError keeps unknown diagnostics verbatim and leaves English maxNodes wording intact', () => {
  expect(presentExportError('Invalid bounds', zh => zh)).toBe('Invalid bounds')
  expect(presentExportError('Code export exceeds maxNodes (500); select a smaller subtree', (_zh, en) => en))
    .toBe('Code export exceeds maxNodes (500); select a smaller subtree')
  expect(presentExportError('Code export exceeds maxNodes (500); select a smaller subtree', zh => zh))
    .toBe('导出的节点数量超过上限（500 个），请选择较小的图层或画板。')
})

test.each([false, true])('#3270/#3271 copy as HTML explains the node limit in Chinese in %s layout without raw maxNodes text', async figmaMode => {
  const limit = resourceLimits().maxHtmlExportNodes
  const doc = blank('Over budget')
  const frame = node('frame', 0, 0, 400, 300)
  for (let index = 0; index < limit + 1; index++) {
    const child = node('rectangle', index % 10 * 40, Math.floor(index / 10) * 40, 20, 20)
    frame.children.push(child.id)
    doc.nodes[child.id] = child
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)

  interfacePreference.set({ locale: 'zh-CN' })
  await act(async () => {
    root.render(<NodeExportPanel editor={editor!} node={editor!.state.doc.nodes[frame.id]} figmaMode={figmaMode} />)
  })
  const copy = [...host.querySelectorAll('button')].find(button => button.textContent === '复制为 HTML')!
  await act(async () => {
    copy.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  const status = host.querySelector('.node-export-status')?.textContent ?? ''
  expect(status).toBe(`导出的节点数量超过上限（${limit} 个），请选择较小的图层或画板。`)
  expect(status).not.toContain('maxNodes')

  await act(async () => {
    interfacePreference.set({ locale: 'en' })
    root.render(<NodeExportPanel editor={editor!} node={editor!.state.doc.nodes[frame.id]} figmaMode={figmaMode} />)
  })
  const copyEn = [...host.querySelectorAll('button')].find(button => button.textContent === 'Copy as HTML')!
  await act(async () => {
    copyEn.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(host.querySelector('.node-export-status')?.textContent)
    .toBe(`Code export exceeds maxNodes (${limit}); select a smaller subtree`)
})
