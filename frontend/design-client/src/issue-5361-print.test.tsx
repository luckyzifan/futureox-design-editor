import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defaultColorSettings } from './color'
import type { DesktopPrintRequest } from './desktop'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { PrintDialog } from './PrintDialog'
import { installDom, installTestGlobals } from './test-dom'
import { buildPrintableHtmlDocument, normalizePageSetup } from './print-setup'

const mocks = vi.hoisted(() => ({
  createExportSession: vi.fn(),
  exportImage: vi.fn(),
  dispose: vi.fn(),
}))

vi.mock('./export', async importOriginal => {
  const actual = await importOriginal<typeof import('./export')>()
  return { ...actual, createExportSession: mocks.createExportSession }
})

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found as HTMLButtonElement
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'Document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Node', 'Element',
    'Event', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'StorageEvent', 'localStorage', 'FileReader',
  ])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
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

test('#5361 unchecking print backgrounds exports transparent sheets and uses 8-bit sRGB for managed docs', async () => {
  const doc = blank('Print background')
  doc.schemaVersion = 10
  doc.colorManagement = defaultColorSettings()
  const frame = node('frame', 0, 0, 300, 200)
  frame.name = 'Card'
  frame.fills = [paint('#ff0000')]
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  const editor = new Editor(doc)
  editors.push(editor)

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
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(1))

  const backgrounds = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect(backgrounds.checked).toBe(true)
  await act(async () => { backgrounds.click() })
  expect(backgrounds.checked).toBe(false)
  await vi.waitFor(() => expect(mocks.exportImage).toHaveBeenCalled())
  // Let the preview triggered by the checkbox settle, then inspect the print run.
  await act(async () => { await Promise.resolve() })
  mocks.exportImage.mockClear()

  await act(async () => { button('存储为 PDF…').click() })
  await vi.waitFor(() => expect(printDocument).toHaveBeenCalledTimes(1))
  const call = mocks.exportImage.mock.calls.at(-1)!
  expect(call[3]).toEqual({ space: 'srgb', toneMap: 'clip', bitDepth: 8 })
  expect(call[4]).toMatchObject({
    kind: 'selection',
    nodeIds: [frame.id],
    transparentBackground: true,
  })
})

test('#5361 page setup clamps custom margins inside the printable sheet', () => {
  const setup = normalizePageSetup({
    paperSize: 'custom',
    customWidthMm: 80,
    customHeightMm: 80,
    orientation: 'portrait',
    marginPreset: 'custom',
    marginsMm: { top: 50, right: 50, bottom: 50, left: 50 },
  })
  const width = setup.customWidthMm - setup.marginsMm.left - setup.marginsMm.right
  const height = setup.customHeightMm - setup.marginsMm.top - setup.marginsMm.bottom
  expect(width).toBeGreaterThan(0)
  expect(height).toBeGreaterThan(0)
  const html = buildPrintableHtmlDocument([], setup, 'Margins')
  expect(html).not.toContain('margin: 50mm 50mm 50mm 50mm;')
  expect(html).toMatch(/@page \{ size: 80mm 80mm; margin: [0-9.]+mm [0-9.]+mm [0-9.]+mm [0-9.]+mm; \}/)
})
