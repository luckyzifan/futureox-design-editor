import { installDom } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { PrintDialog } from './PrintDialog'
import * as exportApi from './export'
import { interfacePreference } from './interface-preference'
import { collectPrintableSheets, loadPageSetup, normalizePageSetup } from './print-setup'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
let editors: Editor[] = []

function makeEditor(doc = blank('Print dialog #5979')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInput(input: HTMLInputElement, value: string) {
  return act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    input.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'Unidentified', bubbles: true }))
  })
}

function blurInput(input: HTMLInputElement) {
  return act(async () => { input.blur() })
}

async function chooseSelect(triggerTestId: string, menuTestId: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`[data-testid="${triggerTestId}"]`)
  expect(trigger, `${triggerTestId} trigger`).not.toBeNull()
  await act(async () => { trigger?.click() })
  const option = document.querySelector<HTMLButtonElement>(`[data-testid="${menuTestId}"] [data-value="${value}"]`)
  expect(option, `${menuTestId}=${value} option`).not.toBeNull()
  await act(async () => { option?.click() })
}

function input(label: string): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (!found) throw new Error(`Missing input: ${label}`)
  return found
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(item => item.textContent?.trim() === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}

async function settle() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Node', 'Element', 'Event', 'KeyboardEvent',
    'MouseEvent', 'FocusEvent', 'localStorage', 'FileReader', 'Document',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(dom.window.HTMLElement.prototype, 'attachEvent', { configurable: true, value: () => {} })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'detachEvent', { configurable: true, value: () => {} })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  editors = []
  host = document.createElement('div')
  host.id = 'root'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const editor of editors) editor.dispose()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

test('#5979 PrintDialog refreshes all normalized margin drafts so UI equals saved setup', async () => {
  const editor = makeEditor(blank('Draft desync'))
  const onClose = vi.fn()
  await act(async () => root.render(<PrintDialog editor={editor} initialMode="page-setup" onClose={onClose} />))

  await chooseSelect('print-paper-size', 'print-paper-size-menu', 'custom')
  const width = input('自定义纸张宽度')
  const height = input('自定义纸张高度')
  await setInput(width, '50')
  await blurInput(width)
  await setInput(height, '50')
  await blurInput(height)

  await chooseSelect('print-margins', 'print-margins-menu', 'custom')
  expect(document.querySelector('.print-dialog')?.parentElement?.parentElement).toBe(document.body)
  expect(document.querySelector('.print-dialog input[type="number"]')).toBeNull()
  const top = input('上边距')
  const bottom = input('下边距')
  await setInput(top, '40')
  expect(top.value).toBe('40')
  expect(bottom.value).toBe('10')
  await blurInput(top)
  expect(top.value).toBe('39.2')
  expect(bottom.value).toBe('9.8')
  expect(Number(top.value) + Number(bottom.value)).toBeLessThanOrEqual(49)

  await setInput(bottom, '40')
  await blurInput(bottom)
  const expected = normalizePageSetup({
    paperSize: 'custom',
    customWidthMm: 50,
    customHeightMm: 50,
    orientation: 'portrait',
    marginPreset: 'custom',
    marginsMm: { top: 39.2, right: 10, bottom: 40, left: 10 },
  })
  expect(top.value).toBe(String(expected.marginsMm.top))
  expect(bottom.value).toBe(String(expected.marginsMm.bottom))
  expect(Number(top.value) + Number(bottom.value)).toBeLessThanOrEqual(49)

  await act(async () => { button('保存设置').click() })
  const saved = loadPageSetup(dom.window.localStorage)
  expect(saved.marginsMm).toEqual(expected.marginsMm)
  expect({ top: Number(top.value), bottom: Number(bottom.value) })
    .toEqual({ top: saved.marginsMm.top, bottom: saved.marginsMm.bottom })
})

test('#5979 PrintDialog refreshes drafts when paper size and orientation clamp margins', async () => {
  const editor = makeEditor(blank('Draft clamp'))
  await act(async () => root.render(<PrintDialog editor={editor} initialMode="page-setup" onClose={() => {}} />))
  await chooseSelect('print-margins', 'print-margins-menu', 'custom')
  const left = input('左边距')
  const right = input('右边距')
  const top = input('上边距')
  const bottom = input('下边距')
  for (const [field, value] of [[left, '40'], [right, '40'], [top, '80'], [bottom, '80']] as const) {
    await setInput(field, value)
    await blurInput(field)
  }
  expect([left.value, right.value, top.value, bottom.value]).toEqual(['40', '40', '80', '80'])

  await chooseSelect('print-paper-size', 'print-paper-size-menu', 'custom')
  const width = input('自定义纸张宽度')
  const height = input('自定义纸张高度')
  await setInput(width, '100')
  await blurInput(width)
  await setInput(height, '50')
  await blurInput(height)
  expect([left.value, right.value, top.value, bottom.value]).toEqual(['40', '40', '24.5', '24.5'])

  await chooseSelect('print-orientation', 'print-orientation-menu', 'landscape')
  expect([left.value, right.value, top.value, bottom.value]).toEqual(['24.5', '24.5', '24.5', '24.5'])
})

test('#5979 current-page plan requests the page background and respects transparent print backgrounds', async () => {
  const doc = blank('Current page background')
  doc.pages[0].background = '#f2f2f2'
  const shape = node('rectangle', 20, 15, 30, 20)
  shape.fills = [paint('#ff0000')]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)

  const plans = collectPrintableSheets(doc, doc.pages[0].id, [], 'current-page')
  expect(plans).toHaveLength(1)
  expect(plans[0].target).toMatchObject({ kind: 'page', padding: 16, includePageBackground: true })

  const exportImage = vi.fn(async (_pageId: string, _format: string, scale: number, _colorOutput?: unknown, _target?: unknown) => ({
    name: 'sheet.png',
    blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    width: 100 * scale,
    height: 80 * scale,
    scale,
  }))
  vi.spyOn(exportApi, 'createExportSession').mockReturnValue({
    exportImage,
    exportPdfVector: vi.fn(),
    exportRasterBatch: vi.fn(),
    dispose: vi.fn(),
  } as unknown as ReturnType<typeof exportApi.createExportSession>)

  await act(async () => root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} />))
  await vi.waitFor(() => expect(exportImage).toHaveBeenCalled())
  expect(exportImage.mock.calls[0][4]).toMatchObject({
    kind: 'page',
    padding: 16,
    includePageBackground: true,
  })

  const backgrounds = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect(backgrounds.checked).toBe(true)
  await act(async () => { backgrounds.click() })
  expect(backgrounds.checked).toBe(false)
  await vi.waitFor(() => {
    const last = exportImage.mock.calls.at(-1)?.[4] as Record<string, unknown> | undefined
    expect(last?.transparentBackground).toBe(true)
  })
  const last = exportImage.mock.calls.at(-1)?.[4] as Record<string, unknown> | undefined
  expect(last).toMatchObject({ kind: 'page', includePageBackground: true, transparentBackground: true })
})

test('#5979 selected slice prints its slice target instead of an empty selection', async () => {
  const doc = blank('Slice print')
  doc.schemaVersion = 10
  const shape = node('rectangle', 20, 20, 30, 20)
  shape.fills = [paint('#ff0000')]
  const slice = node('slice', 10, 10, 60, 40)
  slice.name = 'Card slice'
  doc.nodes = { [shape.id]: shape, [slice.id]: slice }
  doc.pages[0].children = [shape.id, slice.id]
  const editor = makeEditor(doc)
  editor.select([slice.id])

  const plans = collectPrintableSheets(doc, doc.pages[0].id, [slice.id], 'selection')
  expect(plans).toHaveLength(1)
  expect(plans[0].target).toMatchObject({
    kind: 'slice',
    bounds: { x: 10, y: 10, width: 60, height: 40 },
  })
  expect([plans[0].width, plans[0].height]).toEqual([60, 40])

  const renderSheet = vi.fn(async (plan: ReturnType<typeof collectPrintableSheets>[number]) => ({
    id: plan.id,
    title: plan.title,
    pageName: plan.pageName,
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    width: plan.width,
    height: plan.height,
  }))
  await act(async () => root.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />))
  await vi.waitFor(() => expect(renderSheet).toHaveBeenCalled())
  expect(renderSheet.mock.calls[0][0].target).toMatchObject({ kind: 'slice' })
})

test('#5979 PrintDialog follows initialMode updates and switches Page Setup to Print', async () => {
  const editor = makeEditor(blank('Mode sync'))
  const onClose = vi.fn()
  const onModeChange = vi.fn()
  await act(async () => root.render(
    <PrintDialog editor={editor} initialMode="page-setup" onClose={onClose} onModeChange={onModeChange} />,
  ))
  expect(document.querySelector('[data-testid="print-dialog"]')?.getAttribute('aria-label')).toBe('打印设置')
  await act(async () => root.render(
    <PrintDialog editor={editor} initialMode="print" onClose={onClose} onModeChange={onModeChange} />,
  ))
  expect(document.querySelector('[data-testid="print-dialog"]')?.getAttribute('aria-label')).toBe('打印文档')

  await act(async () => root.render(
    <PrintDialog key="button" editor={editor} initialMode="page-setup" onClose={onClose} onModeChange={onModeChange} />,
  ))
  await act(async () => { button('前往打印…').click() })
  expect(document.querySelector('[data-testid="print-dialog"]')?.getAttribute('aria-label')).toBe('打印文档')
  expect(onModeChange).toHaveBeenCalledWith('print')

  await act(async () => root.render(
    <PrintDialog key="shortcut" editor={editor} initialMode="page-setup" onClose={onClose} onModeChange={onModeChange} />,
  ))
  onModeChange.mockClear()
  const close = document.querySelector<HTMLButtonElement>('.dialog-close-btn')!
  await act(async () => {
    close.dispatchEvent(new window.KeyboardEvent('keydown', {
      key: 'p', code: 'KeyP', metaKey: true, bubbles: true, cancelable: true,
    }))
  })
  await settle()
  expect(document.querySelector('[data-testid="print-dialog"]')?.getAttribute('aria-label')).toBe('打印文档')
  expect(onModeChange).toHaveBeenCalledWith('print')
})
