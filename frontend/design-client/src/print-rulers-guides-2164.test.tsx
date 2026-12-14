// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid } from './model'
import { CanvasGuides } from './CanvasGuides'
import { PrintDialog } from './PrintDialog'
import {
  buildPrintableHtmlDocument,
  collectPrintableSheets,
  loadPageSetup,
  pageDimensionsMm,
  PRINT_PAGE_SETUP_KEY,
  savePageSetup,
  toDesktopPrintRequest,
} from './print-setup'
import {
  getRulerOrigin,
  GUIDES_LOCKED_KEY,
  guidesLockedPreference,
  resetRulerOrigin,
} from './guides-preferences'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { commandSearchEntries } from './command-search'
import type { DesktopPrintRequest } from './desktop'
import { bindPrintDialogRequest } from './print-request'

let dom: JSDOM
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []
const view = { x: 0, y: 0, zoom: 1 }
const size = { width: 800, height: 600 }

function makeEditor(withFrames = true) {
  const doc = blank('Print & Guides Test')
  if (withFrames) {
    const f1 = node('frame', 20, 20, 300, 400)
    f1.name = 'Home Screen'
    const f2 = node('frame', 360, 20, 300, 400)
    f2.name = 'Checkout'
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children.push(f1.id, f2.id)
  }
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function firePointer(el: Element, type: string, x: number, y: number, extra: MouseEventInit = {}) {
  const ev = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra })
  Object.defineProperty(ev, 'pointerId', { value: 1 })
  el.dispatchEvent(ev)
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
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  localStorage.clear()
  interfacePreference.reset()
  guidesLockedPreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(ed => ed.dispose())
  guidesLockedPreference.reset()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('page setup persists to localStorage, builds static CSP print HTML, and maps to desktop print request', () => {
  const saved = savePageSetup({
    paperSize: 'Letter',
    customWidthMm: 210,
    customHeightMm: 297,
    orientation: 'landscape',
    marginPreset: 'custom',
    marginsMm: { top: 12.7, right: 12.7, bottom: 12.7, left: 12.7 },
    scaleMode: 'custom',
    scalePercent: 85,
    printBackground: true,
    showFrameTitles: true,
  })
  expect(saved).toBe(true)
  expect(localStorage.getItem(PRINT_PAGE_SETUP_KEY)).toBeTruthy()
  const loaded = loadPageSetup()
  expect(loaded.paperSize).toBe('Letter')
  expect(loaded.orientation).toBe('landscape')
  expect(loaded.scalePercent).toBe(85)
  const dims = pageDimensionsMm(loaded)
  expect(dims.widthMm).toBeCloseTo(279.4, 1)
  expect(dims.heightMm).toBeCloseTo(215.9, 1)

  const html = buildPrintableHtmlDocument(
    [{ id: '1', title: 'Screen <1>', pageName: 'Page 1', dataUrl: 'data:image/png;base64,AA==', width: 300, height: 400 }],
    loaded,
    'Spec Sheet',
  )
  expect(html).toContain('Content-Security-Policy')
  expect(html).toContain('Screen &lt;1&gt;')
  expect(html).not.toContain('<script')

  const req = toDesktopPrintRequest(loaded, { mode: 'pdf', html, filename: 'Spec.pdf' })
  expect(req.mode).toBe('pdf')
  expect(req.landscape).toBe(true)
  expect(req.pageSize).toBe('Letter')
  expect(req.scaleFactor).toBe(85)
  expect(req.margins?.top).toBeCloseTo(0.5, 2)
})

test('PrintDialog invokes desktop printDocument & PDF with progress bar cleanup, and falls back to window.print on Web', async () => {
  const editor = makeEditor(true)
  const sheets = collectPrintableSheets(editor.state.doc, editor.state.page, [], 'page-frames')
  expect(sheets).toHaveLength(2)

  // Desktop mode with printDocument + setProgressBar
  const progressCalls: number[] = []
  const printDocument = vi.fn(async (_req: DesktopPrintRequest) => ({ status: 'ok' as const, displayName: 'Printed.pdf' }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      printDocument,
      setProgressBar: async (v: number) => {
        progressCalls.push(v)
        return { status: 'ok' }
      },
    },
  })

  const stubRender = vi.fn(async (plan: (typeof sheets)[number]) => ({
    id: plan.id,
    title: plan.title,
    pageName: plan.pageName,
    dataUrl: 'data:image/png;base64,AA==',
    width: plan.width,
    height: plan.height,
  }))

  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={stubRender} />)
  })

  expect(document.querySelectorAll('[data-testid="print-sheet-card"]')).toHaveLength(2)
  const printBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '打印…')!
  await act(async () => { printBtn.click() })
  expect(printDocument).toHaveBeenCalledTimes(1)
  expect(printDocument.mock.calls[0][0].mode).toBe('print')
  expect(progressCalls.some(v => v > 0 && v <= 1)).toBe(true)
  expect(progressCalls.at(-1)).toBe(-1)

  const pdfBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '存储为 PDF…')!
  await act(async () => { pdfBtn.click() })
  expect(printDocument).toHaveBeenCalledTimes(2)
  expect(printDocument.mock.calls[1][0].mode).toBe('pdf')
  expect(progressCalls.at(-1)).toBe(-1)

  // Web fallback when coreDesktop is absent
  delete (window as unknown as Record<string, unknown>).coreDesktop
  const webPrint = vi.fn()
  Object.defineProperty(window, 'print', { configurable: true, value: webPrint })
  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={stubRender} />)
  })
  const webPrintBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '打印…')!
  await act(async () => { webPrintBtn.click() })
  expect(webPrint).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[data-print-portal="true"]')).toBeNull()
})

test('opening the print dialog fills the sheet thumbnails without a manual Preview click (#2977)', async () => {
  const editor = makeEditor(true)
  const sheets = collectPrintableSheets(editor.state.doc, editor.state.page, [], 'page-frames')
  const stubRender = vi.fn(async (plan: (typeof sheets)[number]) => ({
    id: plan.id, title: plan.title, pageName: plan.pageName,
    dataUrl: 'data:image/png;base64,AA==', width: plan.width, height: plan.height,
  }))
  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={stubRender} />)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(stubRender).toHaveBeenCalledTimes(2)
  const images = [...document.querySelectorAll<HTMLImageElement>('[data-testid="print-sheet-card"] img')]
  expect(images).toHaveLength(2)
  expect(images[0].src).toContain('data:image/png')
  expect(images[0].alt).toBe(sheets[0].title)
})

test('changing print scope preempts the in-flight exact preview (#2977)', async () => {
  const editor = makeEditor(true)
  const sheets = collectPrintableSheets(editor.state.doc, editor.state.page, [], 'page-frames')
  const gates: Array<() => void> = []
  const renderSheet = vi.fn((plan: (typeof sheets)[number]) => {
    const sheet = {
      id: plan.id, title: plan.title, pageName: plan.pageName,
      dataUrl: 'data:image/png;base64,AA==', width: plan.width, height: plan.height,
    }
    if (plan.id.startsWith('page:')) return Promise.resolve(sheet)
    return new Promise<typeof sheet>(resolve => { gates.push(() => resolve(sheet)) })
  })
  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(renderSheet).toHaveBeenCalledTimes(1)
  expect(gates).toHaveLength(1)
  const scope = document.querySelector<HTMLSelectElement>('select[aria-label="打印范围"]')!
  await act(async () => {
    scope.value = 'current-page'
    scope.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  // The scope change aborts the blocked frame render and starts the page plan.
  expect(renderSheet.mock.calls.some(([plan]) => plan.id.startsWith('page:'))).toBe(true)
  for (const release of gates) release()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const images = [...document.querySelectorAll<HTMLImageElement>('[data-testid="print-sheet-card"] img')]
  expect(images).toHaveLength(1)
  expect(images[0].alt).toBe(editor.state.doc.pages[0].name)
})

test('a pending print PDF leaves Cancel and Close usable (#2978)', async () => {
  const editor = makeEditor(true)
  const sheets = collectPrintableSheets(editor.state.doc, editor.state.page, [], 'page-frames')
  const printDocument = vi.fn(() => new Promise<never>(() => {}))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, printDocument, setProgressBar: async () => ({ status: 'ok' }) },
  })
  const onClose = vi.fn()
  const stubRender = vi.fn(async (plan: (typeof sheets)[number]) => ({
    id: plan.id, title: plan.title, pageName: plan.pageName,
    dataUrl: 'data:image/png;base64,AA==', width: plan.width, height: plan.height,
  }))
  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={onClose} renderSheet={stubRender} />)
  })
  const pdfBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '存储为 PDF…')!
  await act(async () => { pdfBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
  expect(printDocument).toHaveBeenCalledTimes(1)
  const close = document.querySelector<HTMLButtonElement>('.dialog-close-btn')!
  const cancel = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '取消')!
  expect(close.disabled).toBe(false)
  expect(cancel.disabled).toBe(false)
  await act(async () => { cancel.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('ruler origin drag & double-click reset work in both Figma and Sketch modes and reflect in ticks & commands', async () => {
  const editor = makeEditor(false)
  editor.set({ rulers: true })

  for (const uiMode of ['figma', 'sketch'] as const) {
    await act(async () => {
      interfacePreference.set({ uiMode })
      root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={() => false} />)
    })
    const layer = host.querySelector('.canvas-guide-layer')!
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
    })
    const corner = host.querySelector('[data-testid="ruler-origin"]')!
    await act(async () => {
      firePointer(corner, 'pointerdown', 10, 10)
      firePointer(layer, 'pointermove', 120, 80)
      firePointer(layer, 'pointerup', 120, 80)
    })
    expect(getRulerOrigin(editor)).toEqual({ x: 120, y: 80 })
    expect(corner.getAttribute('data-origin-custom')).toBe('true')
    const zeroHTick = [...host.querySelectorAll<HTMLSpanElement>('[data-testid="horizontal-ruler"] span')].find(el => el.textContent === '0')
    const zeroVTick = [...host.querySelectorAll<HTMLSpanElement>('[data-testid="vertical-ruler"] span')].find(el => el.textContent === '0')
    expect(zeroHTick?.style.left).toBe('120px')
    expect(zeroVTick?.style.top).toBe('80px')

    // Double-click corner resets origin back to (0, 0)
    await act(async () => {
      corner.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(getRulerOrigin(editor)).toEqual({ x: 0, y: 0 })
    expect(corner.getAttribute('data-origin-custom')).toBe('false')

    // Drag again and reset via editor command
    await act(async () => {
      firePointer(corner, 'pointerdown', 10, 10)
      firePointer(layer, 'pointermove', 60, 40)
      firePointer(layer, 'pointerup', 60, 40)
    })
    expect(getRulerOrigin(editor)).toEqual({ x: 60, y: 40 })
    await act(async () => {
      await dispatchEditorCommand(editor, 'reset-ruler-origin')
    })
    expect(getRulerOrigin(editor)).toEqual({ x: 0, y: 0 })
    await act(async () => {
      resetRulerOrigin(editor)
    })
  }
})

test('Figma ruler menu adds guides, Lock Guides persists & blocks drag/delete/edit, and English locale translates Guide position', async () => {
  const editor = makeEditor(false)
  editor.set({ rulers: true })
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const syncedDesktopLocks: boolean[] = []
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      setGuidesLocked: async (locked: boolean) => {
        syncedDesktopLocks.push(locked)
        return { status: 'ok' }
      },
    },
  })

  await act(async () => {
    root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={() => false} />)
  })
  const layer = host.querySelector('.canvas-guide-layer')!
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  })

  // Open Figma ruler context menu and click Add horizontal guide
  await act(async () => {
    host.querySelector('[data-testid="horizontal-ruler"]')!.dispatchEvent(
      new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 12, button: 2 }),
    )
  })
  const menu = document.querySelector('.guide-ruler-menu')!
  const addH = [...menu.querySelectorAll('button')].find(b => b.textContent?.includes('Add horizontal guide'))!
  expect(addH).toBeTruthy()
  await act(async () => { addH.click() })
  expect(editor.state.doc.pages[0].guides).toHaveLength(1)

  // Verify English i18n fix for Guide position input
  const guidePosInput = host.querySelector<HTMLInputElement>('.guide-properties input[aria-label="Guide position"]')!
  expect(guidePosInput).not.toBeNull()
  expect(guidePosInput.disabled).toBe(false)

  // Toggle persistent Lock Guides via command
  await act(async () => {
    await dispatchEditorCommand(editor, 'toggle-lock-guides')
  })
  expect(guidesLockedPreference.getSnapshot()).toBe(true)
  expect(localStorage.getItem(GUIDES_LOCKED_KEY)).toBe('true')
  expect(syncedDesktopLocks.at(-1)).toBe(true)
  expect(guidePosInput.disabled).toBe(true)

  // Locked guides cannot be deleted via Delete key or dragged from ruler
  const countBefore = editor.state.doc.pages[0].guides!.length
  const guidePosBefore = editor.state.doc.pages[0].guides![0].position
  await act(async () => {
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    firePointer(host.querySelector('[data-testid="horizontal-ruler"]')!, 'pointerdown', 60, 10)
    firePointer(layer, 'pointermove', 60, 140)
    firePointer(layer, 'pointerup', 60, 140)
  })
  expect(editor.state.doc.pages[0].guides).toHaveLength(countBefore)
  expect(editor.state.doc.pages[0].guides![0].position).toBe(guidePosBefore)

  // Verify Print, Page Setup, Lock Guides, Reset Ruler Origin in ⌘K Command Bar
  const entries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }, 'en')
  const ids = entries.map(e => e.action.kind === 'command' ? e.action.command : '')
  expect(ids).toContain('page-setup')
  expect(ids).toContain('print-document')
  expect(ids).toContain('toggle-lock-guides')
  expect(ids).toContain('reset-ruler-origin')

  // Verify print-request binding works through dispatchEditorCommand
  const openedModes: string[] = []
  const unbind = bindPrintDialogRequest(editor, mode => openedModes.push(mode))
  await dispatchEditorCommand(editor, 'page-setup')
  await dispatchEditorCommand(editor, 'print-document')
  unbind()
  expect(openedModes).toEqual(['page-setup', 'print'])
})
