// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopFontData } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node } from './model'
import { CanvasTextEditor } from './TextEditor'
import { TextStylePanel } from './TextStylePanel'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  return dom
})
bootstrap.window.close()

const poppinsRegularBytes = new Uint8Array(
  readFileSync(new URL('../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url)),
)
const poppinsMediumBytes = new Uint8Array(
  readFileSync(new URL('../public/fonts/poppins/Poppins-Medium.ttf', import.meta.url)),
)
const poppinsBoldBytes = new Uint8Array(
  readFileSync(new URL('../public/fonts/poppins/Poppins-Bold.ttf', import.meta.url)),
)
const interRegularBytes = new Uint8Array(
  readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url)),
)

function distinctBytes(base: Uint8Array, tag: number): Uint8Array {
  const out = new Uint8Array(base.byteLength + 4)
  out.set(base)
  new DataView(out.buffer).setUint32(base.byteLength, tag)
  return out
}

function makeFile(name: string, bytes: Uint8Array): File {
  return {
    name,
    size: bytes.byteLength,
    type: 'font/ttf',
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File
}

let dom: any
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'Node',
    'Event',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'CompositionEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name] ?? dom.window.MouseEvent)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const css = document.createElement('style')
  css.textContent =
    readFileSync(new URL('./styles.css', import.meta.url), 'utf8') +
    '\n' +
    readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8') +
    '\n' +
    readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
  document.head.append(css)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach((e) => e.dispose())
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function settle(check: () => boolean) {
  for (let i = 0; i < 80 && !check(); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5))
    })
  }
  expect(check()).toBe(true)
}

function typeInput(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}

test('Unified Figma font picker integrates built-in + document + Electron local fonts, searches CJK aliases, previews font stacks, and links family + weight styles', async () => {
  const list = vi.fn(async () => ({
    status: 'ok' as const,
    truncated: false,
    skippedCollections: 0,
    fonts: [
      { id: 'pf-light', family: 'PingFang SC', style: 'Light', postscript: 'PingFangSC-Light', index: 0, weight: 300, italic: false },
      { id: 'pf-regular', family: 'PingFang SC', style: 'Regular', postscript: 'PingFangSC-Regular', index: 1, weight: 400, italic: false },
      { id: 'pf-semibold', family: 'PingFang SC', style: 'Semibold', postscript: 'PingFangSC-Semibold', index: 2, weight: 600, italic: false },
    ],
  }))
  const read = vi.fn(async ({ id }: { id: string }) => {
    const map: Record<string, { style: string; ps: string; bytes: Uint8Array }> = {
      'pf-light': { style: 'Light', ps: 'PingFangSC-Light', bytes: distinctBytes(interRegularBytes, 1) },
      'pf-regular': { style: 'Regular', ps: 'PingFangSC-Regular', bytes: distinctBytes(poppinsRegularBytes, 2) },
      'pf-semibold': { style: 'Semibold', ps: 'PingFangSC-Semibold', bytes: distinctBytes(poppinsBoldBytes, 3) },
    }
    const item = map[id]!
    const payload: DesktopFontData = {
      font: { id, family: 'PingFang SC', style: item.style, postscript: item.ps, index: 0 },
      data: Buffer.from(item.bytes).toString('base64'),
      index: 0,
      sourceIndex: 1,
      extracted: true,
    }
    return { status: 'ok' as const, ...payload }
  })
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, fonts: { list, read } },
  })

  const doc = blank('Unified Font Picker')
  const t = node('text', 20, 20, 200, 40)
  t.text = 'Hello 苹方 Typography'
  t.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = new Editor(doc)
  editor.select([t.id])
  editors.push(editor)

  function LiveInspector() {
    const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <TextStylePanel editor={editor} ids={[t.id]} node={snap.doc.nodes[t.id]} fontSizeField={<input aria-label="字号" defaultValue="16" />} />
  }

  await act(async () => root.render(<LiveInspector />))

  const trigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!
  expect(trigger.textContent).toContain('Noto Sans SC')

  // Open unified popover -> automatically fetches Electron system fonts once
  await act(async () => trigger.click())
  await settle(() => list.mock.calls.length === 1 && !!document.querySelector('[data-testid="figma-font-popover"]'))

  const popover = document.querySelector<HTMLElement>('[data-testid="figma-font-popover"]')!
  const search = popover.querySelector<HTMLInputElement>('input[aria-label="搜索字体"]')!

  // Search by Chinese alias "苹方" -> finds PingFang SC grouped as 1 family with 3 styles
  typeInput(search, '苹方')
  const items = [...popover.querySelectorAll<HTMLButtonElement>('.figma-font-item')]
  expect(items).toHaveLength(1)
  expect(items[0].textContent).toContain('PingFang SC')
  expect(items[0].textContent).toContain('3 款')
  const nameSpan = items[0].querySelector<HTMLElement>('.figma-font-item-name')!
  expect(nameSpan.style.fontFamily).toContain('PingFang SC')

  // Click PingFang SC -> reads Regular (400) and closes popover
  await act(async () => items[0].click())
  await settle(() => !document.querySelector('[data-testid="figma-font-popover"]') && read.mock.calls.length === 1)
  expect(read).toHaveBeenCalledWith({ id: 'pf-regular' })
  expect(trigger.textContent).toContain('PingFang SC')

  // Secondary Style / Weight menu now shows Light, Regular, Semibold for PingFang SC!
  const styleTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')!
  await act(async () => styleTrigger.click())
  const styleOptions = [...document.querySelectorAll<HTMLButtonElement>('.figma-font-style-menu [role="option"]')]
  const styleLabels = styleOptions.map((o) => o.textContent)
  expect(styleLabels).toEqual(['Light', 'Regular', 'Semibold'])

  const semiboldOption = styleOptions.find((o) => o.textContent === 'Semibold')!
  await act(async () => semiboldOption.click())
  await settle(() => editor.state.doc.nodes[t.id].textStyle?.weight === 600)
  expect(read).toHaveBeenCalledWith({ id: 'pf-semibold' })
  expect(Object.keys(editor.state.doc.fonts ?? {})).toHaveLength(2)
})

test('Multi-file batch font import (.ttf / .otf / .ttc) installs all weights in one atomic undoable transaction', async () => {
  const doc = blank('Batch Font Import')
  const t = node('text', 20, 20, 200, 40)
  t.text = 'Batch Import Weights'
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = new Editor(doc)
  editor.select([t.id])
  editors.push(editor)

  function LiveInspector() {
    const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <TextStylePanel editor={editor} ids={[t.id]} node={snap.doc.nodes[t.id]} />
  }

  await act(async () => root.render(<LiveInspector />))
  const beforeDoc = editor.state.doc

  // Open Figma font picker and inspect the multi-file input
  const trigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!
  await act(async () => trigger.click())
  const batchInput = document.querySelector<HTMLInputElement>('[data-testid="figma-font-batch-file-input"]')!
  expect(batchInput.multiple).toBe(true)
  expect(batchInput.accept).toContain('.ttc')

  // Batch-select 3 distinct font files at once (Regular 400, Medium 500, Bold 700)
  const files = [
    makeFile('Poppins-Bold.ttf', poppinsBoldBytes),
    makeFile('Poppins-Regular.ttf', poppinsRegularBytes),
    makeFile('Poppins-Medium.ttf', poppinsMediumBytes),
  ]
  Object.defineProperty(batchInput, 'files', { configurable: true, value: files })
  await act(async () => {
    batchInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await settle(() => Object.keys(editor.state.doc.fonts ?? {}).length === 3)

  // All 3 faces are installed in doc.fonts, and Regular (400) was chosen for the layer
  const installedFamilies = Object.values(editor.state.doc.fonts!).map((f) => f.family).sort()
  expect(installedFamilies).toEqual(['Poppins Bold', 'Poppins Medium', 'Poppins Regular'])
  const activeId = editor.state.doc.nodes[t.id].textStyle!.fontId
  expect(editor.state.doc.fonts![activeId].family).toBe('Poppins Regular')

  // Single undo reverts all 3 batch-imported font resources and restores original document
  act(() => editor.undo())
  expect(editor.state.doc).toEqual(beforeDoc)
  expect(editor.state.doc.fonts).toBeUndefined()
})

test('CanvasTextEditor rich-text floating toolbar opens unified font picker without blurring, applies range font, and cancels cleanly', async () => {
  const list = vi.fn(async () => ({
    status: 'ok' as const,
    truncated: false,
    skippedCollections: 0,
    fonts: [{ id: 'sys-inter', family: 'CustomSys', style: 'Regular', postscript: 'CustomSys-Regular', index: 0, weight: 400, italic: false }],
  }))
  const read = vi.fn(async () => ({
    status: 'ok' as const,
    font: { id: 'sys-inter', family: 'CustomSys', style: 'Regular', postscript: 'CustomSys-Regular', index: 0 },
    data: Buffer.from(interRegularBytes).toString('base64'),
    index: 0,
    sourceIndex: 0,
    extracted: false,
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, fonts: { list, read } },
  })

  const doc = blank('Rich Text Toolbar Picker')
  const t = node('text', 0, 0, 240, 48)
  t.text = 'Hello World'
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const onClose = vi.fn()
  const onPreview = vi.fn()

  await act(async () => {
    root.render(
      <CanvasTextEditor
        node={editor.state.doc.nodes[t.id]}
        document={editor.state.doc}
        editor={editor}
        matrix={[1, 0, 0, 1, 0, 0]}
        viewport={{ width: 1000, height: 700 }}
        onClose={onClose}
        onPreview={onPreview}
      />,
    )
  })

  const textarea = mount.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => {
    textarea.setSelectionRange(0, 5)
    textarea.dispatchEvent(new dom.window.Event('select', { bubbles: true }))
  })

  const trigger = mount.querySelector<HTMLButtonElement>('[data-testid="rich-text-font-picker-trigger"]')!
  expect(trigger.textContent).toContain('跟随文本样式')

  await act(async () => trigger.click())
  await settle(() => list.mock.calls.length === 1 && !!mount.querySelector('[data-testid="figma-font-popover"]'))
  expect(onClose).not.toHaveBeenCalled()

  // Typing in search input inside popover does NOT close CanvasTextEditor!
  const search = mount.querySelector<HTMLInputElement>('input[aria-label="搜索字体"]')!
  typeInput(search, 'CustomSys')
  expect(onClose).not.toHaveBeenCalled()

  const option = mount.querySelector<HTMLButtonElement>('.figma-font-item')!
  await act(async () => option.click())
  await settle(() => read.mock.calls.length === 1 && !mount.querySelector('[data-testid="figma-font-popover"]'))

  // Focus returns to textarea with [0, 5] range intact, and doc is untouched until Done
  expect(document.activeElement).toBe(textarea)
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([0, 5])
  expect(editor.state.doc.fonts).toBeUndefined()

  const doneBtn = [...mount.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find(
    (b) => b.textContent === '完成',
  )!
  await act(async () => doneBtn.click())
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(editor.state.doc.nodes[t.id].textRuns).toHaveLength(1)
  expect(editor.state.doc.nodes[t.id].textRuns![0]).toMatchObject({ start: 0, end: 5, weight: 400 })
  const runFontId = editor.state.doc.nodes[t.id].textRuns![0].fontId!
  expect(editor.state.doc.fonts?.[runFontId]?.postscript).toBe('CustomSys-Regular')

  // English locale renders zero Chinese characters in the unified font picker
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  await act(async () => {
    root.render(<TextStylePanel editor={editor} ids={[t.id]} node={editor.state.doc.nodes[t.id]} />)
  })
  const enTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!
  await act(async () => enTrigger.click())
  const enPopover = document.querySelector<HTMLElement>('[data-testid="figma-font-popover"]')!
  expect(enPopover.textContent).not.toMatch(/[\u4e00-\u9fff]/)

  // macOS hiddenInset traffic-light clearance (80px) is preserved in Figma UI3 mode
  const shell = document.createElement('div')
  shell.className = 'editor-shell'
  shell.setAttribute('data-ui-mode', 'figma')
  shell.setAttribute('data-window-controls', 'inset')
  const header = document.createElement('header')
  header.className = 'editor-header'
  shell.append(header)
  document.body.append(shell)
  expect(dom.window.getComputedStyle(header).paddingLeft).toBe('80px')
})

test('Sketch mode shares unified font picker, loads previews lazily on open, exposes expanded variable families, and prunes replaced bundled fonts', async () => {
  const scans: Array<(result: unknown) => void> = []
  const list = vi.fn(() => new Promise(resolve => scans.push(resolve)))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, fonts: { list, read: vi.fn() } } })
  const createdFontFaces: Array<{ family: string; source: string }> = []
  const addedFontFaces: unknown[] = []
  class MockFontFace {
    family: string
    source: string
    constructor(family: string, source: string) {
      this.family = family
      this.source = source
      createdFontFaces.push({ family, source })
    }
    async load() {
      return this
    }
  }
  vi.stubGlobal('FontFace', MockFontFace)
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { add: (face: unknown) => { addedFontFaces.push(face) } },
  })
  const origFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const parsed = new URL(url, 'https://design.invalid/')
    if (parsed.pathname.startsWith('/fonts/')) {
      const bytes = new Uint8Array(readFileSync(new URL(`../public${parsed.pathname}`, import.meta.url)))
      return new Response(bytes, { status: 200, headers: { 'Content-Length': String(bytes.byteLength) } })
    }
    return origFetch(input, init)
  })

  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Sketch Unified Font Picker')
  const t = node('text', 20, 20, 220, 40)
  t.text = 'Sketch Typography'
  t.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = new Editor(doc)
  editor.select([t.id])
  editors.push(editor)

  function LiveSketchInspector() {
    const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <TextStylePanel editor={editor} ids={[t.id]} node={snap.doc.nodes[t.id]} />
  }

  await act(async () => root.render(<LiveSketchInspector />))

  // Sketch mode renders the unified searchable font picker and style/weight selector
  const trigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!
  expect(trigger).toBeTruthy()
  expect(mount.querySelector<HTMLSelectElement>('[data-testid="figma-font-style-select"]')).toBeTruthy()
  // Lazy previews: zero bundled FontFace registrations before the picker is opened
  expect(createdFontFaces).toHaveLength(0)

  // Open picker -> bundled previews register lazily with immutable ?v=<sha> URLs
  await act(async () => trigger.click())
  await settle(() => !!document.querySelector('[data-testid="figma-font-popover"]'))
  expect(createdFontFaces.length).toBeGreaterThan(0)
  expect(createdFontFaces.some((f) => f.source.includes('?v='))).toBe(true)

  const popover = document.querySelector<HTMLElement>('[data-testid="figma-font-popover"]')!
  const search = popover.querySelector<HTMLInputElement>('input[aria-label="搜索字体"]')!
  typeInput(search, 'Roboto')
  const robotoItem = [...popover.querySelectorAll<HTMLButtonElement>('.figma-font-item')].find(
    (btn) => btn.textContent?.includes('Roboto') && !btn.textContent?.includes('Mono'),
  )!
  expect(scans).toHaveLength(1)
  expect(robotoItem.disabled).toBe(false)
  await act(async () => robotoItem.click())
  await settle(() => !document.querySelector('[data-testid="figma-font-popover"]') && editor.state.doc.nodes[t.id].textStyle?.fontId !== 'default')

  const robotoId = editor.state.doc.nodes[t.id].textStyle!.fontId
  expect(editor.state.doc.fonts?.[robotoId]?.postscript).toBe('Roboto-Regular')
  // Variable font exposes full Figma/Sketch weight + italic presets
  const styleTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')!
  await act(async () => styleTrigger.click())
  const styleLabels = [...document.querySelectorAll<HTMLButtonElement>('.figma-font-style-menu [role="option"]')].map((o) => o.textContent)
  expect(styleLabels).toEqual(expect.arrayContaining(['Thin', 'Regular', 'Medium', 'SemiBold', 'Bold', 'Black', 'Italic', 'Bold Italic']))
  await act(async () => styleTrigger.click())

  // Switch to JetBrains Mono -> previously attached unused Roboto bundled font is pruned automatically
  await act(async () => trigger.click())
  await settle(() => !!document.querySelector('[data-testid="figma-font-popover"]'))
  const search2 = document.querySelector<HTMLInputElement>('[data-testid="figma-font-popover"] input[aria-label="搜索字体"]')!
  typeInput(search2, 'JetBrains')
  const jbItem = document.querySelector<HTMLButtonElement>('[data-testid="figma-font-popover"] .figma-font-item')!
  expect(scans).toHaveLength(2)
  await act(async () => scans[0]({ status: 'ok', fonts: [{ id: 'stale', family: 'Stale font', style: 'Regular', index: 0 }] }))
  expect(document.querySelector('.figma-font-refresh-btn')?.hasAttribute('disabled')).toBe(true)
  expect(jbItem.disabled).toBe(false)
  await act(async () => jbItem.click())
  await settle(() => !document.querySelector('[data-testid="figma-font-popover"]') && editor.state.doc.nodes[t.id].textStyle?.fontId !== robotoId)

  const jbId = editor.state.doc.nodes[t.id].textStyle!.fontId
  expect(editor.state.doc.fonts?.[jbId]?.postscript).toBe('JetBrainsMono-Regular')
  await act(async () => { editor.undo() })
  expect(editor.state.doc.nodes[t.id].textStyle?.fontId).toBe(robotoId)
  await act(async () => { editor.redo() })
  expect(editor.state.doc.nodes[t.id].textStyle?.fontId).toBe(jbId)
  expect(editor.state.doc.fonts?.[robotoId]).toBeUndefined()
  expect(Object.keys(editor.state.doc.fonts ?? {})).toHaveLength(1)
})

test('font popover sits left of a right-edge inspector and each row previews its own family', async () => {
  const doc = blank('Font popover place')
  const t = node('text', 20, 20, 200, 40)
  t.text = 'Hello'
  t.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = new Editor(doc)
  editor.select([t.id])
  editors.push(editor)
  function Live() {
    const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <TextStylePanel editor={editor} ids={[t.id]} node={snap.doc.nodes[t.id]} />
  }
  await act(async () => root.render(<Live />))
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 940 })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('data-testid') === 'figma-font-picker-trigger') {
      return { x: 1200, y: 180, left: 1200, top: 180, right: 1380, bottom: 208, width: 180, height: 28, toJSON() { return {} } }
    }
    return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() { return {} } }
  })
  await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!.click())
  await settle(() => !!document.querySelector('[data-testid="figma-font-popover"]'))
  const popover = document.querySelector<HTMLElement>('[data-testid="figma-font-popover"]')!
  expect(Number.parseFloat(popover.style.left)).toBe(884)
  expect(Number.parseFloat(popover.style.left) + 300).toBeLessThan(1200)
  const sample = [...popover.querySelectorAll<HTMLElement>('.figma-font-item')].find((item) => item.textContent?.includes('ABeeZee'))!
  const sampleName = sample.querySelector<HTMLElement>('.figma-font-item-name')!
  expect(sampleName.style.fontFamily).toContain('ABeeZee')
  expect(sampleName.style.fontFamily.startsWith('Inter,')).toBe(false)
  expect(sample.style.fontFamily).toBe('')
  const search = popover.querySelector<HTMLInputElement>('input[aria-label="搜索字体"]')!
  const icon = popover.querySelector<HTMLElement>('.figma-font-glyph-icon')!
  expect(dom.window.getComputedStyle(icon).position).toBe('absolute')
  const searchBox = dom.window.getComputedStyle(search.parentElement!)
  expect(parseFloat(searchBox.paddingLeft)).toBeGreaterThanOrEqual(22)

  const shell = document.createElement('div')
  shell.className = 'editor-shell'
  shell.dataset.uiMode = 'figma'
  shell.innerHTML = `<div class="inspector properties-content"><section data-property-section="typography"><div class="text-style-panel"><details open><label class="number-field"><span>段落最小行高</span><input value="0"></label></details><div class="figma-type-align-row"><select aria-label="文本垂直对齐"><option>顶部</option></select></div></div></section></div>`
  document.body.append(shell)
  expect(dom.window.getComputedStyle(shell.querySelector('.number-field > span')!).maxWidth).toBe('none')
  expect(dom.window.getComputedStyle(shell.querySelector('select')!).paddingTop).toBe('0px')
  const sketch = document.createElement('div')
  sketch.innerHTML = `<div class="text-style-panel"><label class="check-row"><input type="checkbox">按文本框宽度换行</label></div>`
  document.body.append(sketch)
  expect(dom.window.getComputedStyle(sketch.querySelector('label')!).justifyContent).toBe('flex-start')
})

test('#4867 Figma font picker virtualizes its rendered window, keeps one observer across scroll, and styles only the preview name per row', async () => {
  const fonts = Array.from({ length: 300 }, (_, index) => ({
    id: `sys-${index}`,
    family: `Test Family ${String(index).padStart(3, '0')}`,
    style: 'Regular',
    postscript: `TestFamily-${index}`,
    index: 0,
    weight: 400,
    italic: false,
  }))
  const list = vi.fn(async () => ({ status: 'ok' as const, truncated: false, skippedCollections: 0, fonts }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, fonts: { list, read: vi.fn() } },
  })
  const previousObserver = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
  let constructed = 0
  class CountingObserver {
    root = null
    rootMargin = ''
    thresholds = []
    constructor() { constructed++ }
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  }
  ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = CountingObserver
  const doc = blank('Virtual font picker')
  const t = node('text', 20, 20, 200, 40)
  t.text = 'Hello'
  t.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const current = new Editor(doc)
  current.select([t.id])
  editors.push(current)
  function LiveInspector() {
    const snap = useSyncExternalStore(current.subscribe, current.panelSnapshot)
    return <TextStylePanel editor={current} ids={[t.id]} node={snap.doc.nodes[t.id]} fontSizeField={<input aria-label="字号" defaultValue="16" />} />
  }
  try {
    await act(async () => root.render(<LiveInspector />))
    const trigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!
    await act(async () => trigger.click())
    await settle(() => !!document.querySelector('[data-testid="figma-font-popover"]') && list.mock.calls.length === 1)
    const popover = document.querySelector<HTMLElement>('[data-testid="figma-font-popover"]')!
    const search = popover.querySelector<HTMLInputElement>('input[aria-label="搜索字体"]')!
    typeInput(search, 'Test Family')
    await settle(() => {
      const rows = popover.querySelectorAll('.figma-font-item')
      return rows.length > 0 && [...rows].some(row => row.textContent?.includes('Test Family'))
    })
    const items = () => [...popover.querySelectorAll<HTMLButtonElement>('.figma-font-item')]
    expect(items().length).toBeGreaterThan(0)
    expect(items().length).toBeLessThanOrEqual(40)
    expect(constructed).toBe(1)
    for (const item of items()) {
      expect(item.style.fontFamily).toBe('')
      expect(item.querySelector<HTMLElement>('.figma-font-item-name')?.style.fontFamily).toContain('Test Family')
    }
    const listElement = popover.querySelector<HTMLElement>('.figma-font-list')!
    await act(async () => {
      listElement.scrollTop = 9000
      listElement.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    expect(constructed).toBe(1)
    expect(items().length).toBeGreaterThan(0)
    expect(items().length).toBeLessThanOrEqual(40)
    expect([...items()].map(item => item.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/Test Family 2\d\d/)]))
  } finally {
    if (previousObserver === undefined) delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
    else (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = previousObserver
  }
})

test('#3291 font status wraps at CJK word boundaries instead of orphaning a glyph', () => {
  const css = readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.figma-font-status\s*\{[^}]*word-break:\s*keep-all;[^}]*overflow-wrap:\s*anywhere;/)
})
