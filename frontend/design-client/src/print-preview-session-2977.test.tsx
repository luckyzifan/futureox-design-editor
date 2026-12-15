// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { PrintDialog } from './PrintDialog'
import type { DesktopPrintRequest } from './desktop'

const mocks = vi.hoisted(() => ({
  createExportSession: vi.fn(),
  exportImage: vi.fn(),
  dispose: vi.fn(),
}))

vi.mock('./export', async importOriginal => {
  const actual = await importOriginal<typeof import('./export')>()
  return { ...actual, createExportSession: mocks.createExportSession }
})

let dom: JSDOM
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor() {
  const doc = blank('Shared print session')
  const first = node('frame', 0, 0, 300, 200)
  first.name = 'Home'
  const second = node('frame', 360, 0, 300, 200)
  second.name = 'Checkout'
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.pages[0].children.push(first.id, second.id)
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found as HTMLButtonElement
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Element', 'Event',
    'KeyboardEvent', 'MouseEvent', 'StorageEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear()
  mocks.createExportSession.mockReset()
  mocks.exportImage.mockReset()
  mocks.dispose.mockReset()
  mocks.createExportSession.mockImplementation(() => ({
    exportImage: mocks.exportImage,
    exportPdfVector: vi.fn(),
    exportRasterBatch: vi.fn(),
    dispose: mocks.dispose,
  }))
  mocks.exportImage.mockImplementation(async (_pageId: string, _format: string, scale: number) => ({
    name: 'sheet.png',
    blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    width: 300,
    height: 200,
    scale,
  }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  delete (window as unknown as Record<string, unknown>).coreDesktop
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#2977/#2978 preview and PDF reuse one export session per run instead of one worker per sheet', async () => {
  const editor = makeEditor()
  const printDocument = vi.fn(async (_request: DesktopPrintRequest) => ({ status: 'ok' as const, displayName: 'out.pdf' }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      printDocument,
      setProgressBar: async () => ({ status: 'ok' }),
    },
  })

  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} />)
  })
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(2))
  await vi.waitFor(() => expect(button('生成预览').disabled).toBe(false))

  expect(mocks.createExportSession).toHaveBeenCalledTimes(1)
  expect(mocks.exportImage).toHaveBeenCalledTimes(2)
  expect(mocks.dispose).toHaveBeenCalledTimes(1)
  const previewScales = mocks.exportImage.mock.calls.map(call => call[2] as number)
  expect(previewScales.every(scale => scale > 0 && scale < 2)).toBe(true)
  expect(mocks.exportImage.mock.calls.map(call => call[4])).toEqual([
    { kind: 'selection', nodeIds: [editor.state.doc.pages[0].children[0]] },
    { kind: 'selection', nodeIds: [editor.state.doc.pages[0].children[1]] },
  ])

  await act(async () => { button('存储为 PDF…').click() })
  await vi.waitFor(() => expect(printDocument).toHaveBeenCalledTimes(1))
  expect(mocks.createExportSession).toHaveBeenCalledTimes(2)
  expect(mocks.exportImage).toHaveBeenCalledTimes(4)
  expect(mocks.dispose).toHaveBeenCalledTimes(2)
  expect(mocks.exportImage.mock.calls.slice(2).map(call => call[2])).toEqual([2, 2])
  expect(printDocument.mock.calls[0][0].html).toContain('data:image/png;base64,')
  expect(printDocument.mock.calls[0][0].requestId).toBeTruthy()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('已保存打印 PDF')
})
