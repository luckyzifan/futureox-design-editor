// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defaultColorSettings } from './color'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { ExportPanel } from './ExportPanel'
import { Editor } from './engine'
import {
  collectExportablePdfFrames,
  exportFramesToPdfBook,
  exportFramesToPdfFiles,
} from './export-frames-pdf'
import { interfacePreference } from './interface-preference'
import { kernelTranscodeExportPngWithQuality } from './kernel/picking'
import { blank, node, paint } from './model'
import * as persistence from './persistence'
import * as exportApi from './export'

let dom: JSDOM, root: Root, mount: HTMLElement, editor: Editor

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLOptGroupElement', 'HTMLOptionElement', 'Element', 'Node', 'Event',
    'KeyboardEvent', 'MouseEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })

  const doc = blank('Quarterly Review')
  const f1 = node('frame', 400, 40, 480, 300)
  f1.name = 'Slide 2'
  f1.fills = [paint('#eef4ff')]
  const t1 = node('text', 24, 32, 200, 40)
  t1.text = 'Overview 概览'
  f1.children = [t1.id]

  const f2 = node('frame', 20, 40, 320, 200)
  f2.name = 'Slide 1'
  f2.fills = [paint('#ffffff')]
  const t2 = node('text', 20, 24, 180, 36)
  t2.text = 'Cover 封面'
  f2.children = [t2.id]

  const section = node('section', 20, 380, 640, 360)
  section.name = 'Appendix'
  const f3 = node('frame', 16, 24, 600, 300)
  f3.name = 'Slide 3'
  f3.fills = [paint('#fff8ee')]
  section.children = [f3.id]

  doc.nodes = {
    [f1.id]: f1,
    [t1.id]: t1,
    [f2.id]: f2,
    [t2.id]: t2,
    [section.id]: section,
    [f3.id]: f3,
  }
  doc.pages[0].children = [f1.id, f2.id, section.id]
  editor = new Editor(doc)

  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('collectExportablePdfFrames orders frames by reading order and exports a single multi-page vector PDF (#1979)', async () => {
  const reading = collectExportablePdfFrames(editor.state.doc, {
    pageId: editor.state.page,
    order: 'reading-row',
  })
  expect(reading.map(frame => frame.name)).toEqual(['Slide 1', 'Slide 2', 'Slide 3'])

  const layered = collectExportablePdfFrames(editor.state.doc, {
    pageId: editor.state.page,
    order: 'layer-order',
  })
  // Layers panel displays page children top-to-bottom (reverse paint order): [section(Slide 3), f2(Slide 1), f1(Slide 2)].
  expect(layered.map(frame => frame.name)).toEqual(['Slide 3', 'Slide 1', 'Slide 2'])

  const exported = await exportFramesToPdfBook(editor.state.doc, {
    frameIds: reading.map(frame => frame.id),
    pageId: editor.state.page,
    order: 'reading-row',
  })
  expect(exported.pageCount).toBe(3)
  expect(exported.vectorCount).toBe(3)
  expect(exported.rasterFallbackCount).toBe(0)

  const pdfBytes = new Uint8Array(await exported.blob.arrayBuffer())
  const pdfText = new TextDecoder('latin1').decode(pdfBytes)
  expect(pdfText.startsWith('%PDF-1.7\n')).toBe(true)
  expect(pdfText).toContain('/Kids [3 0 R 5 0 R 7 0 R] /Count 3')
  expect(pdfText).toContain('/MediaBox [0 0 320 200]')
  expect(pdfText).toContain('/MediaBox [0 0 480 300]')
  expect(pdfText).toContain('/MediaBox [0 0 600 300]')
  expect(pdfText.match(/\/Subtype\/Type0/g)?.length).toBe(1)

  await expect(
    exportFramesToPdfBook(editor.state.doc, { frameIds: [], pageId: editor.state.page }),
  ).rejects.toThrow(/at least one frame/)
})

test('ExportPanel separates image/vector vs design archive groups, hides Figma MCP debug option, and exposes JPEG quality (#1979)', async () => {
  vi.spyOn(exportApi, 'supportsAvifEncode').mockReturnValue(true)
  let openedFramesPdf = 0
  await act(async () => {
    root.render(
      <ExportPanel
        editor={editor}
        onClose={() => {}}
        onOpenFramesPdf={() => {
          openedFramesPdf += 1
        }}
      />,
    )
  })

  expect(document.querySelector('select[aria-label="Export image format"]')).toBeNull()
  const formatTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="Export image format"]')!
  expect(formatTrigger.getAttribute('role')).toBe('combobox')
  expect(formatTrigger.querySelector('.app-select-label')?.textContent).toBe('PNG')
  await act(async () => { formatTrigger.click() })
  const formatMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Export image format"]')!
  expect(formatMenu.className).toContain('app-select-menu')
  const formatOptions = [...formatMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(formatOptions.map(option => option.dataset.value)).toEqual(['png', 'jpeg', 'webp', 'avif', 'svg', 'pdf-vector', 'pdf', 'tiff', 'heic', 'fig', 'sketch', 'fd'])
  expect(formatOptions.map(option => option.textContent)).toEqual([
    'PNG', 'JPEG', 'WebP (lossless / lossy)', 'AVIF', 'SVG / SVGZ (vector)', 'PDF (vector)',
    'PDF (exact bitmap)', 'TIFF', 'HEIC', 'Figma (native .fig)', 'Sketch (editable)', 'Futureox Design (lossless .fd)',
  ])
  await act(async () => { formatOptions[0].click() })

  expect(document.querySelector('select[aria-label="PNG rendering reference"]')).toBeNull()
  const refTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="PNG rendering reference"]')!
  expect(refTrigger.getAttribute('role')).toBe('combobox')
  expect(refTrigger.querySelector('.app-select-label')?.textContent).toBe('Document setting')
  await act(async () => { refTrigger.click() })
  const refMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="PNG rendering reference"]')!
  const refOptions = [...refMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(opt => opt.textContent)
  expect(refOptions).toEqual(['Document setting', 'Figma browser export'])
  expect(refOptions).not.toContain('Figma MCP export')
  await act(async () => { refMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="document"]')!.click() })

  await act(async () => { formatTrigger.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Export image format"] [role="option"][data-value="jpeg"]')!.click()
  })
  expect(formatTrigger.querySelector('.app-select-label')?.textContent).toBe('JPEG')
  const qualityInput = document.querySelector<HTMLInputElement>('input[aria-label="JPEG quality"]')!
  expect(qualityInput.value).toBe('100')

  const openBookBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    btn => btn.textContent?.trim() === 'Export frames to PDF…',
  )!
  await act(async () => {
    openBookBtn.click()
  })
  expect(openedFramesPdf).toBe(1)

  expect(() => kernelTranscodeExportPngWithQuality(new Uint8Array([1, 2, 3]), 'jpeg', 1, 0)).toThrow(/between 1 and 100/)
})

test('independent PDFs preserve manual page order and unique names while rejecting blocked frames (#2183)', async () => {
  const doc = structuredClone(editor.state.doc)
  doc.schemaVersion = 3
  doc.rasterProfile = 'figma'
  const page = doc.pages[0]
  const [wide, narrow, section] = page.children
  const hdr = doc.nodes[section].children[0]
  doc.nodes[wide].name = 'Cover'
  doc.nodes[narrow].name = 'cover'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
  doc.nodes[hdr].fills = [paint('color(display-p3 1.4 0 0)')]
  const frames = collectExportablePdfFrames(doc, { pageId: page.id })
  expect(frames.find(frame => frame.id === hdr)?.blocked).toBe('linear-hdr')
  const { files, vectorCount } = await exportFramesToPdfFiles(doc, { frameIds: [wide, narrow], pageId: page.id })
  expect(files.map(file => file.filename)).toEqual(['Cover.pdf', 'cover-2.pdf'])
  expect(vectorCount).toBe(2)
  for (const [index, width, height] of [[0, 480, 300], [1, 320, 200]]) {
    const pdf = new TextDecoder('latin1').decode(files[index].bytes)
    expect(pdf).toContain('/Count 1')
    expect(pdf).toContain(`/MediaBox [0 0 ${width} ${height}]`)
  }
  await expect(exportFramesToPdfFiles(doc, { frameIds: [wide, hdr], pageId: page.id })).rejects.toThrow('HDR')
  await expect(exportFramesToPdfBook(doc, { frameIds: [wide, 'missing'] })).rejects.toThrow('selection changed')
})

test('ExportFramesPdfDialog exports checked frames into a downloadable multi-page PDF (#1979)', async () => {
  const downloads: Array<{ name: string; blob: Blob }> = []
  vi.spyOn(persistence, 'download').mockImplementation((name, blob) => {
    downloads.push({ name, blob })
  })

  await act(async () => {
    root.render(<ExportFramesPdfDialog editor={editor} onClose={() => {}} />)
  })

  const submit = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')!
  expect(submit.textContent).toContain('Export 3-page PDF…')

  await act(async () => {
    submit.click()
  })
  expect(downloads.length).toBe(1)
  expect(downloads[0].name).toMatch(/\.pdf$/)
  expect(downloads[0].blob.size).toBeGreaterThan(200)
})

test('an explicitly cleared frame selection stays empty across page order and scope changes (#2421 #2423)', async () => {
  let closed = 0
  await act(async () => {
    root.render(<ExportFramesPdfDialog editor={editor} onClose={() => { closed += 1 }} />)
  })
  const dialog = document.querySelector<HTMLElement>('[aria-label="Export frames to PDF"]')!
  const submit = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')!
  const findButton = (label: string) => [...dialog.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.trim() === label)!
  const checkedCount = () => dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked').length
  expect(checkedCount()).toBe(3)
  expect(submit.disabled).toBe(false)

  await act(async () => { findButton('Clear').click() })
  expect(checkedCount()).toBe(0)
  expect(submit.textContent).toContain('Export 0-page PDF…')
  expect(submit.disabled).toBe(true)
  // The clicked button just became disabled. Focus must stay on an enabled
  // control in the dialog so Escape still reaches the modal owner.
  expect(dialog.contains(document.activeElement)).toBe(true)
  expect(document.activeElement).not.toBe(document.body)
  const selectAll = findButton('Select all')
  expect(document.activeElement).toBe(selectAll)

  const orderTrigger = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-order"]')!
  await act(async () => { orderTrigger.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-order-menu"] [role="option"][data-value="reverse-layer-order"]')!.click()
  })
  expect(checkedCount()).toBe(0)
  expect(submit.disabled).toBe(true)

  const scopeTrigger = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-scope"]')!
  await act(async () => { scopeTrigger.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-scope-menu"] [role="option"][data-value="all-pages"]')!.click()
  })
  // Switching scope selects the eligible frames in the newly chosen scope (#7746).
  expect(checkedCount()).toBe(3)
  expect(submit.disabled).toBe(false)
  expect(dialog.contains(document.activeElement)).toBe(true)

  await act(async () => { findButton('Clear').click() })
  expect(checkedCount()).toBe(0)
  expect(submit.disabled).toBe(true)
  expect(document.activeElement).toBe(findButton('Select all'))

  await act(async () => { findButton('Select all').click() })
  expect(checkedCount()).toBe(3)
  expect(submit.disabled).toBe(false)
  expect(dialog.contains(document.activeElement)).toBe(true)
  expect(document.activeElement).toBe(findButton('Clear'))

  await act(async () => { findButton('Clear').click() })
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(closed).toBe(1)
})
