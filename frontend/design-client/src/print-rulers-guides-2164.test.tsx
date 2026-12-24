// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { scene } from './geometry'
import { blank, node } from './model'
import { CanvasGuides } from './CanvasGuides'
import { rulerTicks } from './canvas-ruler'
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
  setRulerOrigin,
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
  for (const name of ['attachEvent', 'detachEvent'] as const) {
    Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true, value: () => {} })
  }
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
    const origin = getRulerOrigin(editor)
    const zeroHTick = rulerTicks('x', view, size, origin, 1).find(tick => tick.label === 0)
    const zeroVTick = rulerTicks('y', view, size, origin, 1).find(tick => tick.label === 0)
    expect(zeroHTick?.at).toBe(120)
    expect(zeroVTick?.at).toBe(80)
    expect(host.querySelectorAll('[data-testid="horizontal-ruler"] span')).toHaveLength(0)
    expect(host.querySelector('[data-testid="horizontal-ruler"] canvas')).not.toBeNull()
    expect(host.querySelector('[data-testid="vertical-ruler"] canvas')).not.toBeNull()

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

test('Sketch vertical ruler ticks align with the canvas guide y coordinate (#4739)', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const editor = makeEditor(false)
  editor.set({ rulers: true })
  editor.change('add horizontal guide', doc => {
    doc.pages[0].guides = [{ id: 'guide-y', axis: 'y', position: 100 }]
  })
  const skewedView = { x: 30, y: 40, zoom: 2 }
  await act(async () => {
    root.render(<CanvasGuides editor={editor} view={skewedView} size={size} intercept={() => false} />)
  })
  const guideLine = host.querySelector<SVGLineElement>('[data-testid="ruler-guide"] line')!
  const guideY = Number(guideLine.getAttribute('y1'))
  expect(guideY).toBe(100 * skewedView.zoom + skewedView.y)
  const tick = rulerTicks('y', skewedView, size, getRulerOrigin(editor), 1).find(item => item.label === 100)
  expect(tick).toBeDefined()
  // The vertical ruler keeps the canvas y=0 origin (CSS clips the toolbar band),
  // so its tick position matches the horizontal guide screen coordinate exactly.
  expect(tick!.at).toBe(guideY)
  expect(tick!.at).toBe(Number(guideLine.getAttribute('y1')))
})

test('panning repaints ruler ticks on Canvas 2D without DOM tick rebuilds or style geometry', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const editor = makeEditor(false)
  editor.set({ rulers: true })
  const lines: { x: number; y: number }[] = []
  const labels: string[] = []
  const ctx = {
    clearRect() {}, setTransform() {}, beginPath() {}, stroke() {}, save() {}, restore() {}, translate() {}, rotate() {},
    moveTo(x: number, y: number) { lines.push({ x, y }) },
    lineTo() {},
    fillText(text: string) { labels.push(text) },
    strokeStyle: '', fillStyle: '', lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'top',
  }
  const contextSpy = vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  const render = (camera: { x: number; y: number; zoom: number }) => act(async () => {
    root.render(<CanvasGuides editor={editor} view={camera} size={size} intercept={() => false} />)
  })
  await render({ x: 0, y: 0, zoom: 1 })
  const canvases = [...host.querySelectorAll<HTMLCanvasElement>('.canvas-ruler canvas')]
  expect(canvases).toHaveLength(2)
  expect(host.querySelectorAll('.canvas-ruler span')).toHaveLength(0)
  const dimensions = canvases.map(canvas => [canvas.width, canvas.height])
  const origin = getRulerOrigin(editor)
  lines.length = 0
  labels.length = 0
  const view2 = { x: 30, y: 40, zoom: 2 }
  await render(view2)
  expect(contextSpy).toHaveBeenCalled()
  const expectedX = rulerTicks('x', view2, size, origin, 1).map(tick => tick.at)
  const expectedY = rulerTicks('y', view2, size, origin, 1).map(tick => tick.at)
  expect(lines.slice(0, expectedX.length).map(point => point.x)).toEqual(expectedX)
  expect(lines.slice(expectedX.length, expectedX.length + expectedY.length).map(point => point.y)).toEqual(expectedY)
  expect(labels.length).toBe(expectedX.length + expectedY.length)
  expect(canvases.map(canvas => [canvas.width, canvas.height])).toEqual(dimensions)
  expect(canvases.every(canvas => canvas.style.width === '' && canvas.style.height === '')).toBe(true)
  contextSpy.mockRestore()
})

test('dragging from a ruler creates guides while a non-selection drawing tool is active', async () => {
  const editor = makeEditor(false)
  editor.set({ rulers: true, tool: 'rectangle' })
  await act(async () => {
    root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={() => false} />)
  })
  const layer = host.querySelector('.canvas-guide-layer')!
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  })
  await act(async () => {
    firePointer(host.querySelector('[data-testid="horizontal-ruler"]')!, 'pointerdown', 40, 5)
    firePointer(layer, 'pointermove', 40, 80.4)
    firePointer(layer, 'pointerup', 40, 80.4)
  })
  expect(editor.state.tool).toBe('rectangle')
  expect(editor.state.doc.pages[0].guides).toHaveLength(1)
  expect(editor.state.doc.pages[0].guides![0].position).toBe(80)
})

test('custom ruler origin applies to page guides but not frame-local guide coordinates', async () => {
  const editor = makeEditor(false)
  const frame = node('frame', 100, 100, 220, 140)
  editor.change('frame fixture', doc => {
    doc.schemaVersion = 11
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
  })
  editor.select([frame.id])
  editor.set({ rulers: true, tool: 'select' })
  setRulerOrigin(editor, { x: 120, y: 60 })
  await act(async () => {
    root.render(<CanvasGuides editor={editor} entries={scene(editor.state.doc, editor.state.page)} view={view} size={size} intercept={() => false} />)
  })
  const layer = host.querySelector('.canvas-guide-layer')!
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  })
  await act(async () => {
    firePointer(host.querySelector('[data-testid="horizontal-ruler"]')!, 'pointerdown', 40, 5)
    firePointer(layer, 'pointermove', 150, 140)
    firePointer(layer, 'pointerup', 150, 140)
  })
  expect(editor.state.doc.nodes[frame.id].guides).toHaveLength(1)
  expect(editor.state.doc.nodes[frame.id].guides![0].position).toBe(40)
  expect(editor.state.doc.pages[0].guides ?? []).toHaveLength(0)
  const input = host.querySelector<HTMLInputElement>('.guide-properties input')!
  expect(input.value).toBe('40')
  // Page guides still follow the custom origin; the same origin must not be
  // added to frame-local guide positions.
  const pageGuideInput = () => host.querySelector<HTMLInputElement>('.guide-properties input')!
  expect(pageGuideInput().getAttribute('aria-label')).toBe('参考线位置')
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

test('#5849 ruler origin drag starts history only after movement threshold and commits only if started', async () => {
  const editor = makeEditor(false)
  editor.set({ rulers: true, tool: 'select' })
  await act(async () => root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={() => false} />))
  const layer = host.querySelector('.canvas-guide-layer')!
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  })
  const corner = host.querySelector('[data-testid="ruler-origin"]')!
  await act(async () => {
    firePointer(corner, 'pointerdown', 10, 10)
    firePointer(layer, 'pointermove', 11, 11)
    firePointer(layer, 'pointerup', 11, 11)
  })
  expect(getRulerOrigin(editor)).toEqual({ x: 0, y: 0 })
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)

  await act(async () => {
    firePointer(corner, 'pointerdown', 10, 10)
    firePointer(layer, 'pointermove', 120, 80)
    firePointer(layer, 'pointerup', 120, 80)
  })
  expect(getRulerOrigin(editor)).toEqual({ x: 120, y: 80 })
  expect(editor.state.version).toBe(1)
  expect(editor.canUndo).toBe(true)
})

test('#5849 locked guides block origin reset and stay hit-testable for context menu unlock', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const editor = makeEditor(false)
  editor.set({ rulers: true, tool: 'select' })
  editor.change('guide', doc => { doc.pages[0].guides = [{ id: 'g-locked-hit', axis: 'x', position: 120 }] })
  setRulerOrigin(editor, { x: 40, y: 30 })
  guidesLockedPreference.set(true)
  await act(async () => root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={() => false} />))
  const corner = host.querySelector('[data-testid="ruler-origin"]')!
  await act(async () => {
    corner.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  })
  expect(getRulerOrigin(editor)).toEqual({ x: 40, y: 30 })

  const layer = host.querySelector('.canvas-guide-layer')!
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  })
  await act(async () => {
    host.querySelector('[data-testid="horizontal-ruler"]')!.dispatchEvent(
      new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 12, button: 2 }),
    )
  })
  const rulerMenu = document.querySelector('.guide-ruler-menu')!
  const reset = [...rulerMenu.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Reset Ruler Origins'))!
  expect(reset.disabled).toBe(true)
  await act(async () => { reset.click() })
  expect(getRulerOrigin(editor)).toEqual({ x: 40, y: 30 })

  const guide = host.querySelector('[data-testid="ruler-guide"]')!
  const hitLine = guide.querySelectorAll('line')[1]!
  expect(hitLine.getAttribute('pointer-events')).toBe('stroke')
  await act(async () => {
    guide.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160, button: 2 }))
  })
  const guideMenu = document.querySelector('.guide-line-menu')!
  expect(guideMenu).toBeTruthy()
  const deleteBtn = guideMenu.querySelector<HTMLButtonElement>('[data-menu-command="delete-guide"]')!
  expect(deleteBtn.disabled).toBe(true)
  const toggleLock = guideMenu.querySelector<HTMLButtonElement>('[data-menu-command="toggle-lock-guides"]')!
  await act(async () => { toggleLock.click() })
  expect(guidesLockedPreference.getSnapshot()).toBe(false)
  expect(document.querySelector('.guide-line-menu')).toBeNull()
})
