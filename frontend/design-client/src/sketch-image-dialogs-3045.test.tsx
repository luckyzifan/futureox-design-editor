// Mounted Sketch image sheets for issue #3045. jsdom has no layout; the test
// covers structure, class names, keyboard ownership and focus return.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import {
  analyzeImageSizeReduction,
  requestReduceSizeDialog,
  requestRemoveBackgroundSheet,
  runHostBackgroundRemoval,
  type ImageReductionPlan,
} from './sketch-image-commands'
import { SketchImageDialogs } from './SketchImageDialogs'

vi.mock('./sketch-image-commands', async importOriginal => ({
  ...await importOriginal<typeof import('./sketch-image-commands')>(),
  analyzeImageSizeReduction: vi.fn(),
  runHostBackgroundRemoval: vi.fn(),
}))

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<html><body></body></html>')
  for (const key of ['window', 'document', 'navigator'] as const) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  return dom
})
bootstrap.window.close()

let dom: JSDOM, root: Root | undefined, editor: Editor | undefined, opener: HTMLButtonElement
const sheet = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const key = async (target: Element, value: string) => {
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })) })
}
const settle = async (check: () => boolean) => {
  for (let i = 0; i < 40 && !check(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  expect(check()).toBe(true)
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'] as const)
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  // Both requests need a mutable layer with an embedded raster fill.
  const doc = blank('Sheets'), photo = node('rectangle', 0, 0, 100, 100)
  photo.fills = [{ ...photo.fills[0], kind: 'image', image: PNG }]
  doc.nodes = { [photo.id]: photo }
  doc.pages[0].children = [photo.id]
  editor = new Editor(doc)
  editor.select([photo.id])
  opener = document.createElement('button')
  opener.textContent = '打开'
  document.body.appendChild(opener)
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  opener.focus()
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  vi.clearAllMocks()
  dom.window.close()
  vi.unstubAllGlobals()
})

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const plan: ImageReductionPlan = {
  totalSavedBytes: 4096,
  items: [{ layerNames: ['照片'], naturalWidth: 1024, naturalHeight: 768, targetWidth: 512, targetHeight: 384, savedBytes: 4096 }],
} as ImageReductionPlan

test('issue #3045: Reduce File Size is a Sketch panel with a readable list, takes focus and closes on Escape', async () => {
  vi.mocked(analyzeImageSizeReduction).mockResolvedValue(plan)
  await act(async () => { root!.render(<SketchImageDialogs editor={editor!} />) })
  await act(async () => { requestReduceSizeDialog(editor!, 'document') })
  await settle(() => !!sheet('sketch-reduce-size-confirm'))

  const dialog = sheet('sketch-reduce-size-dialog')!
  expect(dialog.tagName).toBe('SECTION')
  expect(dialog.className).toBe('frame-preset-panel sketch-replacement-panel')
  // Rendered at body level, so the modal isolation reaches the whole page.
  expect(dialog.parentElement?.className).toBe('frame-preset-backdrop')
  expect(dialog.parentElement?.parentElement).toBe(document.body)
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(dialog.querySelector(':scope > header')?.textContent).toBe('缩减文件大小')
  // The body sits in the inset wrapper the other Sketch panels use.
  const body = dialog.querySelector(':scope > .sketch-replacement-body')!
  expect(body).not.toBeNull()
  const rows = [...body.querySelectorAll('.sketch-reduce-size-list > li')]
  expect(rows).toHaveLength(1)
  expect([...rows[0].children].map(cell => cell.textContent)).toEqual(['照片', '1024×768 → 512×384', '−4.0 KB'])
  const actions = body.querySelector('.sketch-dialog-actions')!
  expect([...actions.querySelectorAll('button.dialog-btn')].map(button => button.textContent)).toEqual(['取消', '缩减'])
  expect(document.querySelector('.modal-card')).toBeNull()
  expect(document.querySelector('.modal-actions')).toBeNull()

  // Keyboard ownership: focus is inside, Escape closes, the opener gets focus back.
  const cancel = actions.querySelectorAll('button')[0]
  expect(document.activeElement).toBe(cancel)
  await key(cancel, 'Escape')
  expect(sheet('sketch-reduce-size-dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

test('issue #3045: a click on the backdrop closes Reduce File Size; the loading state has only Cancel', async () => {
  let release!: (value: ImageReductionPlan) => void
  vi.mocked(analyzeImageSizeReduction).mockReturnValue(new Promise(resolve => { release = resolve }))
  await act(async () => { root!.render(<SketchImageDialogs editor={editor!} />) })
  await act(async () => { requestReduceSizeDialog(editor!, 'document') })
  const dialog = sheet('sketch-reduce-size-dialog')!
  expect([...dialog.querySelectorAll('.sketch-dialog-actions button')].map(button => button.textContent)).toEqual(['取消'])
  const backdrop = dialog.parentElement!
  await act(async () => { backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
  expect(sheet('sketch-reduce-size-dialog')).toBeNull()
  release(plan)
})

test('issue #3045: Remove Background takes focus, and Escape aborts the host run and closes', async () => {
  let signal: AbortSignal | undefined
  vi.mocked(runHostBackgroundRemoval).mockImplementation((_editor, _mode, options) => {
    signal = options?.signal
    return new Promise(() => {})
  })
  await act(async () => { root!.render(<SketchImageDialogs editor={editor!} />) })
  await act(async () => { requestRemoveBackgroundSheet(editor!, 'people') })
  await settle(() => !!sheet('sketch-remove-bg-cancel'))

  const dialog = sheet('sketch-remove-bg-sheet')!
  expect(dialog.className).toBe('frame-preset-panel sketch-replacement-panel')
  expect(dialog.querySelector(':scope > header')?.textContent).toBe('移除背景')
  expect(dialog.querySelector('progress')).not.toBeNull()
  const cancel = sheet('sketch-remove-bg-cancel')!
  expect(cancel.className).toBe('dialog-btn')
  expect(document.activeElement).toBe(cancel)
  expect(signal?.aborted).toBe(false)

  await key(cancel, 'Escape')
  expect(signal?.aborted).toBe(true)
  expect(sheet('sketch-remove-bg-sheet')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

test('issue #3045: both sheets read in English under that locale', async () => {
  vi.mocked(analyzeImageSizeReduction).mockResolvedValue(plan)
  vi.mocked(runHostBackgroundRemoval).mockImplementation(() => new Promise(() => {}))
  await act(async () => interfacePreference.set({ uiMode: 'sketch', locale: 'en' }))
  await act(async () => { root!.render(<SketchImageDialogs editor={editor!} />) })
  await act(async () => { requestReduceSizeDialog(editor!, 'selection') })
  await settle(() => !!sheet('sketch-reduce-size-confirm'))
  expect(sheet('sketch-reduce-size-dialog')?.querySelector(':scope > header')?.textContent).toBe('Reduce Image Size')
  expect([...sheet('sketch-reduce-size-dialog')!.querySelectorAll('.sketch-dialog-actions button')].map(button => button.textContent)).toEqual(['Cancel', 'Reduce'])
  expect(sheet('sketch-reduce-size-dialog')!.querySelector('.sketch-reduce-size-list')?.textContent).toContain('1024×768 → 512×384')
  await key(sheet('sketch-reduce-size-dialog')!.querySelector('.sketch-dialog-actions button')!, 'Escape')
  await act(async () => { requestRemoveBackgroundSheet(editor!, 'object') })
  await settle(() => !!sheet('sketch-remove-bg-cancel'))
  expect(sheet('sketch-remove-bg-sheet')?.querySelector(':scope > header')?.textContent).toBe('Remove Background')
  expect(sheet('sketch-remove-bg-cancel')?.textContent).toBe('Cancel')
})
