// @vitest-environment jsdom
// Focused regression contract for #3576, #3577, #3578 and #3579: the
// "Export frames to PDF" dialog's Scope, Page order, Save as and Raster
// fallback resolution dropdowns are app-owned AppSelect listboxes, never
// native <select> controls whose Linux Electron popup is OS-drawn.
// jsdom DOM contracts only: no real Linux Electron window or visual
// acceptance was run.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { Editor } from './engine'
import * as exportFramesPdf from './export-frames-pdf'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import * as persistence from './persistence'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function makeEditor() {
  const doc = blank('PDF selects 3576')
  const first = node('frame', 0, 0, 120, 80)
  first.name = 'Red Card'
  first.fills = [paint('#ffffff')]
  const second = node('frame', 160, 0, 120, 80)
  second.name = 'Blue Card'
  second.fills = [paint('#ffffff')]
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.pages[0].children = [first.id, second.id]
  editor = new Editor(doc)
  return { editor, first, second }
}

async function mountDialog(options: { key?: string; locale?: 'zh-CN' | 'en'; uiMode?: 'figma' | 'sketch' } = {}) {
  const { locale = 'zh-CN', uiMode = 'figma' } = options
  interfacePreference.set({ locale, uiMode })
  editor?.dispose()
  editor = undefined
  const created = makeEditor()
  const onClose = vi.fn()
  await act(async () => {
    root!.render(<ExportFramesPdfDialog key={options.key ?? 'dialog'} editor={created.editor} onClose={onClose} />)
  })
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).not.toBeNull()
  return { dialog, onClose, ...created }
}

function trigger(dialog: HTMLElement, testId: string) {
  return dialog.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!
}

function menu(dialog: HTMLElement, testId: string) {
  return dialog.querySelector<HTMLElement>(`[data-testid="${testId}-menu"]`)
}

function label(dialog: HTMLElement, testId: string) {
  return trigger(dialog, testId).querySelector<HTMLElement>('.app-select-label')!.textContent
}

function optionSummary(dialog: HTMLElement, testId: string) {
  return [...menu(dialog, testId)!.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => [
    option.dataset.value,
    option.textContent,
    option.tagName,
    option.getAttribute('aria-selected'),
  ])
}

async function openMenu(dialog: HTMLElement, testId: string) {
  await act(async () => { trigger(dialog, testId).click() })
  expect(trigger(dialog, testId).getAttribute('aria-expanded')).toBe('true')
  expect(menu(dialog, testId)).not.toBeNull()
}

async function choose(dialog: HTMLElement, testId: string, value: string) {
  await openMenu(dialog, testId)
  const option = menu(dialog, testId)!.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)!
  expect(option).not.toBeNull()
  await act(async () => { option.click() })
  expect(menu(dialog, testId)).toBeNull()
}

const controls = [
  { testId: 'export-frames-pdf-scope', aria: '导出画框范围', initial: '当前页面画框' },
  { testId: 'export-frames-pdf-order', aria: 'PDF 页面顺序', initial: '从左到右、从上到下' },
  { testId: 'export-frames-pdf-output', aria: '保存为', initial: '单个多页 PDF' },
  { testId: 'export-frames-pdf-quality', aria: '位图回退分辨率', initial: '高（2×）' },
] as const

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3576-#3579 both layouts render the four PDF export controls as app comboboxes with no native selects (${uiMode})`, async () => {
    const { dialog, onClose } = await mountDialog({ key: uiMode, uiMode })
    expect(dialog.querySelectorAll('select')).toHaveLength(0)
    expect(dialog.querySelectorAll('option')).toHaveLength(0)

    for (const control of controls) {
      const button = trigger(dialog, control.testId)
      expect(button).not.toBeNull()
      expect(button.tagName).toBe('BUTTON')
      expect(button.getAttribute('role')).toBe('combobox')
      expect(button.getAttribute('aria-label')).toBe(control.aria)
      expect(button.getAttribute('aria-haspopup')).toBe('listbox')
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(label(dialog, control.testId)).toBe(control.initial)
    }

    await openMenu(dialog, 'export-frames-pdf-scope')
    const scopeMenu = menu(dialog, 'export-frames-pdf-scope')!
    expect(scopeMenu.getAttribute('role')).toBe('listbox')
    expect(scopeMenu.className).toContain('app-select-menu')
    expect(scopeMenu.closest('[role="dialog"]')).toBe(dialog)
    expect(optionSummary(dialog, 'export-frames-pdf-scope')).toEqual([
      ['current-page', '当前页面画框', 'BUTTON', 'true'],
      ['all-pages', '文档全部页面画框', 'BUTTON', 'false'],
    ])
    await act(async () => { trigger(dialog, 'export-frames-pdf-scope').click() })

    await openMenu(dialog, 'export-frames-pdf-order')
    expect(optionSummary(dialog, 'export-frames-pdf-order')).toEqual([
      ['reading-row', '从左到右、从上到下', 'BUTTON', 'true'],
      ['reading-column', '从上到下、从左到右', 'BUTTON', 'false'],
      ['layer-order', '图层列表顺序', 'BUTTON', 'false'],
      ['reverse-layer-order', '图层列表逆序', 'BUTTON', 'false'],
      ['manual', '手动排序', 'BUTTON', 'false'],
    ])
    await act(async () => { trigger(dialog, 'export-frames-pdf-order').click() })

    await openMenu(dialog, 'export-frames-pdf-output')
    expect(optionSummary(dialog, 'export-frames-pdf-output')).toEqual([
      ['book', '单个多页 PDF', 'BUTTON', 'true'],
      ['separate', '独立 PDF（ZIP 下载）', 'BUTTON', 'false'],
    ])
    await act(async () => { trigger(dialog, 'export-frames-pdf-output').click() })

    await openMenu(dialog, 'export-frames-pdf-quality')
    expect(optionSummary(dialog, 'export-frames-pdf-quality')).toEqual([
      ['high', '高（2×）', 'BUTTON', 'true'],
      ['medium', '中（1.5×）', 'BUTTON', 'false'],
      ['low', '低（1×）', 'BUTTON', 'false'],
    ])
    await act(async () => { trigger(dialog, 'export-frames-pdf-quality').click() })
    expect(onClose).not.toHaveBeenCalled()
  })
}

test('#3576-#3579 labels and options stay localized in English and on desktop', async () => {
  const english = await mountDialog({ key: 'en', locale: 'en' })
  expect(english.dialog.querySelectorAll('select')).toHaveLength(0)
  expect(trigger(english.dialog, 'export-frames-pdf-scope').getAttribute('aria-label')).toBe('Frame export scope')
  expect(trigger(english.dialog, 'export-frames-pdf-order').getAttribute('aria-label')).toBe('PDF page order')
  expect(trigger(english.dialog, 'export-frames-pdf-output').getAttribute('aria-label')).toBe('Save as')
  expect(trigger(english.dialog, 'export-frames-pdf-quality').getAttribute('aria-label')).toBe('Raster fallback resolution')
  expect(label(english.dialog, 'export-frames-pdf-scope')).toBe('Current page frames')
  expect(label(english.dialog, 'export-frames-pdf-order')).toBe('Left to right, top to bottom')
  expect(label(english.dialog, 'export-frames-pdf-output')).toBe('One multi-page PDF')
  expect(label(english.dialog, 'export-frames-pdf-quality')).toBe('High (2×)')

  await openMenu(english.dialog, 'export-frames-pdf-scope')
  expect(optionSummary(english.dialog, 'export-frames-pdf-scope')).toEqual([
    ['current-page', 'Current page frames', 'BUTTON', 'true'],
    ['all-pages', 'All pages in document', 'BUTTON', 'false'],
  ])
  await act(async () => { trigger(english.dialog, 'export-frames-pdf-scope').click() })
  await openMenu(english.dialog, 'export-frames-pdf-quality')
  expect(optionSummary(english.dialog, 'export-frames-pdf-quality')).toEqual([
    ['high', 'High (2×)', 'BUTTON', 'true'],
    ['medium', 'Medium (1.5×)', 'BUTTON', 'false'],
    ['low', 'Low (1×)', 'BUTTON', 'false'],
  ])
  await act(async () => { trigger(english.dialog, 'export-frames-pdf-quality').click() })
  await act(async () => { root!.unmount() })
  root = createRoot(host!)
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop

  ;(window as unknown as { coreDesktop?: { version: number } }).coreDesktop = { version: 1 }
  const desktop = await mountDialog({ key: 'desktop', uiMode: 'sketch' })
  await openMenu(desktop.dialog, 'export-frames-pdf-output')
  expect(optionSummary(desktop.dialog, 'export-frames-pdf-output')).toEqual([
    ['book', '单个多页 PDF', 'BUTTON', 'true'],
    ['separate', '独立 PDF（保存到新文件夹）', 'BUTTON', 'false'],
  ])
})

test('#3576-#3579 Escape and repeated trigger dismissal close the listbox without changing the value or dialog', async () => {
  const { dialog, onClose } = await mountDialog()

  for (const control of controls) {
    // Repeated trigger click dismisses the listbox and keeps the value.
    await openMenu(dialog, control.testId)
    await act(async () => { trigger(dialog, control.testId).click() })
    expect(menu(dialog, control.testId)).toBeNull()
    expect(trigger(dialog, control.testId).getAttribute('aria-expanded')).toBe('false')
    expect(label(dialog, control.testId)).toBe(control.initial)
    expect(onClose).not.toHaveBeenCalled()

    // Escape closes only the listbox, restores focus to the trigger, and keeps the value.
    await openMenu(dialog, control.testId)
    await act(async () => {
      trigger(dialog, control.testId).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(menu(dialog, control.testId)).toBeNull()
    expect(trigger(dialog, control.testId).getAttribute('aria-expanded')).toBe('false')
    expect(label(dialog, control.testId)).toBe(control.initial)
    expect(document.activeElement).toBe(trigger(dialog, control.testId))
    expect(onClose).not.toHaveBeenCalled()
  }
})

test('#3576-#3579 selecting options updates each control and forwards the values to the PDF export request', async () => {
  const downloads: string[] = []
  vi.spyOn(persistence, 'download').mockImplementation((name: string) => { downloads.push(name) })
  const book = vi.spyOn(exportFramesPdf, 'exportFramesToPdfBook').mockResolvedValue({
    name: 'Red Card.pdf',
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' }),
    pageCount: 2,
    vectorCount: 2,
    rasterFallbackCount: 0,
  })
  const separate = vi.spyOn(exportFramesPdf, 'exportFramesToPdfFiles').mockResolvedValue({
    filename: 'Red Card.pdf',
    files: [{ filename: 'Red Card.pdf', bytes: new Uint8Array([1, 2, 3]) }, { filename: 'Blue Card.pdf', bytes: new Uint8Array([4, 5, 6]) }],
    pageCount: 2,
    vectorCount: 2,
    rasterFallbackCount: 0,
  })
  const { dialog, first, second } = await mountDialog()

  await choose(dialog, 'export-frames-pdf-scope', 'all-pages')
  expect(label(dialog, 'export-frames-pdf-scope')).toBe('文档全部页面画框')
  await choose(dialog, 'export-frames-pdf-order', 'layer-order')
  expect(label(dialog, 'export-frames-pdf-order')).toBe('图层列表顺序')
  await choose(dialog, 'export-frames-pdf-quality', 'low')
  expect(label(dialog, 'export-frames-pdf-quality')).toBe('低（1×）')
  expect(label(dialog, 'export-frames-pdf-output')).toBe('单个多页 PDF')
  expect(book).not.toHaveBeenCalled()

  // Reopen to confirm the selected option is marked.
  await openMenu(dialog, 'export-frames-pdf-quality')
  expect(optionSummary(dialog, 'export-frames-pdf-quality').map(option => option[3])).toEqual(['false', 'false', 'true'])
  await act(async () => { trigger(dialog, 'export-frames-pdf-quality').click() })

  const submit = dialog.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')!
  expect(submit.textContent).toContain('导出 2 页 PDF…')
  await act(async () => { submit.click() })
  await act(async () => { await Promise.resolve() })
  expect(book).toHaveBeenCalledTimes(1)
  const bookOptions = book.mock.calls[0][1]!
  expect(bookOptions.pageId).toBeUndefined()
  expect(bookOptions.order).toBe('layer-order')
  expect(bookOptions.rasterScale).toBe(exportFramesPdf.FRAME_PDF_SCALES.low)
  expect(bookOptions.includePageBackground).toBe(false)
  expect([...bookOptions.frameIds].sort()).toEqual([first.id, second.id].sort())
  expect(separate).not.toHaveBeenCalled()
  expect(downloads).toEqual(['Red Card.pdf'])

  await choose(dialog, 'export-frames-pdf-output', 'separate')
  expect(label(dialog, 'export-frames-pdf-output')).toBe('独立 PDF（ZIP 下载）')
  expect(submit.textContent).toContain('保存 2 个 PDF…')
  await act(async () => { submit.click() })
  await act(async () => { await Promise.resolve() })
  expect(separate).toHaveBeenCalledTimes(1)
  const separateOptions = separate.mock.calls[0][1]!
  expect(separateOptions.pageId).toBeUndefined()
  expect(separateOptions.order).toBe('layer-order')
  expect(separateOptions.rasterScale).toBe(exportFramesPdf.FRAME_PDF_SCALES.low)
  expect([...separateOptions.frameIds].sort()).toEqual([first.id, second.id].sort())
  expect(downloads).toEqual(['Red Card.pdf', 'Red Card-PDFs.zip'])
})
