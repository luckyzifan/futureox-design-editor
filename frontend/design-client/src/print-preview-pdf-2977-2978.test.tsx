// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { PrintDialog } from './PrintDialog'
import { collectPrintableSheets, type RenderedPrintSheet } from './print-setup'
import type { DesktopPrintRequest } from './desktop'

let dom: JSDOM
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(withFrames = true) {
  const doc = blank('Print preview regression')
  if (withFrames) {
    const first = node('frame', 20, 20, 300, 400)
    first.name = '01_Dashboard'
    const second = node('frame', 360, 20, 300, 400)
    second.name = '02_E-Commerce_Products'
    doc.nodes[first.id] = first
    doc.nodes[second.id] = second
    doc.pages[0].children.push(first.id, second.id)
  }
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function sheetFor(plan: ReturnType<typeof collectPrintableSheets>[number]): RenderedPrintSheet {
  return {
    id: plan.id,
    title: plan.title,
    pageName: plan.pageName,
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    width: plan.width,
    height: plan.height,
  }
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found as HTMLButtonElement
}

function stubDesktop(
  printDocument: (request: DesktopPrintRequest) => Promise<unknown>,
  cancelPrintDocument: (requestId: string) => Promise<unknown> = async () => ({ status: 'ok' }),
  setProgressBar: (value: number) => Promise<unknown> = async () => ({ status: 'ok' }),
) {
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      printDocument,
      cancelPrintDocument,
      setProgressBar,
    },
  })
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

test('#2977 print preview captures artboard thumbnails as soon as the range is known', async () => {
  const editor = makeEditor()
  const renderSheet = vi.fn(async (plan: ReturnType<typeof collectPrintableSheets>[number]) => sheetFor(plan))

  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />)
  })
  await vi.waitFor(() => {
    expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(2)
  })
  expect(renderSheet).toHaveBeenCalledTimes(2)
  for (const image of document.querySelectorAll<HTMLImageElement>('[data-testid="print-sheet-card"] img')) {
    expect(image.src.startsWith('data:image/png;base64,')).toBe(true)
  }
  expect(document.querySelector('[data-testid="print-preview-error"]')).toBeNull()
})

test('#2977 a failed thumbnail capture reports a structured error instead of a blank page', async () => {
  const editor = makeEditor()
  const renderSheet = vi.fn(async () => {
    throw new Error('CPU capture failed')
  })

  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />)
  })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="print-preview-error"]')?.textContent).toContain('打印预览生成失败')
  })
  expect(document.querySelector('[data-testid="print-preview-error"]')?.textContent).toContain('CPU capture failed')
  expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(0)
  const cards = document.querySelectorAll('[data-testid="print-sheet-card"]')
  expect(cards).toHaveLength(2)
  for (const card of cards) expect(card.getAttribute('data-preview-state')).toBe('failed')
})

test('#2978 Cancel aborts an in-flight PDF generation and closes the dialog', async () => {
  const editor = makeEditor()
  let resolvePrint: ((value: { status: 'ok' }) => void) | undefined
  const printDocument = vi.fn((_request: DesktopPrintRequest) => new Promise<{ status: 'ok' }>(resolve => {
    resolvePrint = resolve
  }))
  const cancelPrintDocument = vi.fn(async (_requestId: string) => ({ status: 'ok' as const }))
  stubDesktop(printDocument, cancelPrintDocument)
  const onClose = vi.fn()
  const renderSheet = vi.fn(async (plan: ReturnType<typeof collectPrintableSheets>[number]) => sheetFor(plan))

  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={onClose} renderSheet={renderSheet} />)
  })
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(2))

  await act(async () => { button('存储为 PDF…').click() })
  await vi.waitFor(() => expect(printDocument).toHaveBeenCalledTimes(1))
  expect(printDocument.mock.calls[0][0].mode).toBe('pdf')
  expect(document.querySelector('[role="status"]')?.textContent).toContain('正在生成打印 PDF')

  expect(button('取消').disabled).toBe(false)
  expect(document.querySelector<HTMLButtonElement>('.dialog-close-btn')?.disabled).toBe(false)

  await act(async () => { button('取消').click() })
  expect(onClose).toHaveBeenCalledTimes(1)
  const requestId = printDocument.mock.calls[0][0].requestId
  expect(requestId).toBeTruthy()
  expect(cancelPrintDocument).toHaveBeenCalledWith(requestId)
  resolvePrint?.({ status: 'ok' })
})

test('#2978 the close button and Escape still dismiss the dialog during PDF generation', async () => {
  const editor = makeEditor()
  const printDocument = vi.fn((_request: DesktopPrintRequest) => new Promise<{ status: 'ok' }>(() => {}))
  const cancelPrintDocument = vi.fn(async (_requestId: string) => ({ status: 'ok' as const }))
  stubDesktop(printDocument, cancelPrintDocument)
  const onClose = vi.fn()
  const renderSheet = vi.fn(async (plan: ReturnType<typeof collectPrintableSheets>[number]) => sheetFor(plan))

  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={onClose} renderSheet={renderSheet} />)
  })
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(2))

  await act(async () => { button('存储为 PDF…').click() })
  await vi.waitFor(() => expect(printDocument).toHaveBeenCalledTimes(1))

  const close = document.querySelector<HTMLButtonElement>('.dialog-close-btn')!
  expect(close.disabled).toBe(false)
  await act(async () => { close.click() })
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(cancelPrintDocument).toHaveBeenCalledWith(printDocument.mock.calls[0][0].requestId)
})

test('#2978 cancelling releases native progress immediately and late completion cannot clear a subsequent print job progress', async () => {
  const editor = makeEditor()
  const progressCalls: number[] = []
  const setProgressBar = vi.fn(async (value: number) => {
    progressCalls.push(value)
    return { status: 'ok' }
  })
  const resolvers: Array<(value: { status: 'ok' | 'cancelled' }) => void> = []
  const printDocument = vi.fn((_request: DesktopPrintRequest) => new Promise<{ status: 'ok' | 'cancelled' }>(resolve => {
    resolvers.push(resolve)
  }))
  const cancelPrintDocument = vi.fn(async (_requestId: string) => ({ status: 'ok' as const }))
  stubDesktop(printDocument, cancelPrintDocument, setProgressBar)
  const renderSheet = vi.fn(async (plan: ReturnType<typeof collectPrintableSheets>[number]) => sheetFor(plan))

  // Job 1: reaches 0.85 while awaiting desktop.printDocument
  await act(async () => {
    root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />)
  })
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(2))
  await act(async () => { button('存储为 PDF…').click() })
  await vi.waitFor(() => expect(printDocument).toHaveBeenCalledTimes(1))
  expect(progressCalls.at(-1)).toBe(0.85)

  // Cancel job 1: progress MUST reset to -1 immediately (not stay at 0.85)
  await act(async () => { button('取消').click() })
  expect(progressCalls.at(-1)).toBe(-1)

  // Reopen dialog and start job 2 while job 1's host promise is still unsettled
  await act(async () => {
    root.render(<PrintDialog key="second" editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />)
  })
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="print-sheet-card"] img')).toHaveLength(2))
  await act(async () => { button('存储为 PDF…').click() })
  await vi.waitFor(() => expect(printDocument).toHaveBeenCalledTimes(2))
  expect(progressCalls.at(-1)).toBe(0.85)
  const callsBeforeStaleResolve = progressCalls.length

  // Job 1 settles late: MUST NOT overwrite job 2's progress with -1
  await act(async () => {
    resolvers[0]({ status: 'cancelled' })
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(progressCalls.slice(callsBeforeStaleResolve)).toEqual([])

  // Job 2 completes normally: now progress resets cleanly to -1
  await act(async () => {
    resolvers[1]({ status: 'ok' })
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(progressCalls.at(-1)).toBe(-1)
})
