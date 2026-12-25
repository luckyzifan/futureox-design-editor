// Real React DOM + Editor/WASM with bundled DejaVuSans.ttf; CPU only.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node } from './model'
import { emptySystem } from './design-system'
import { FontManagementPanel } from './FontManagementPanel'
import { auditDocumentFonts } from './font-management'
import { unmatchedSourceFonts } from './font-matching'
import { font_faces_json } from './generated/design-kernel/design_kernel'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  const dom = installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>', 'about:blank')
  return dom
})
bootstrap.window.close()

const fontBytes = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSans.ttf', import.meta.url)))
const dejavu = { family: 'DejaVu Sans', data: Buffer.from(fontBytes).toString('base64'), index: 0 }

const combobox = (label: string) => mount.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!
function pick(label: string, value: string) {
  const trigger = combobox(label)
  expect(trigger).toBeTruthy()
  act(() => trigger.click())
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === value)
  expect(option, `Missing option ${value}`).toBeTruthy()
  act(() => option!.click())
}

let dom: any, root: Root, mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent', 'CompositionEvent', 'localStorage'], '<!doctype html><html><body></body></html>', 'https://font-test.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(e => e.dispose())
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('missing font rows render a per-font replacement selector that overrides the default suggestion (#2657)', async () => {
  const doc = blank('Missing font replacement')
  doc.schemaVersion = 4
  doc.fonts = { dejavu }
  const text = node('text', 0, 0, 200, 30)
  text.text = 'Brand Heading'
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  doc.designSystem = emptySystem()
  doc.designSystem.fontSources = { [text.id]: { style: 'MissingBrand-Regular' } }
  const editor = new Editor(doc)
  editor.select([text.id])
  editors.push(editor)

  await act(async () => root.render(<FontManagementPanel editor={editor} />))

  expect(mount.querySelectorAll('select')).toHaveLength(0)
  const selector = combobox('替换 MissingBrand-Regular 的字体')
  expect(selector).toBeTruthy()
  pick('替换 MissingBrand-Regular 的字体', 'dejavu')
  expect(selector.dataset.value).toBe('dejavu')

  const replaceOne = [...mount.querySelectorAll<HTMLButtonElement>('button')]
    .find(b => b.textContent?.trim() === '替换这一项')!
  expect(replaceOne).toBeTruthy()
  await act(async () => { replaceOne.click() })
  await vi.waitFor(() => expect(editor.state.doc.nodes[text.id].textStyle?.fontId).toBe('dejavu'))
})

test('#4500 missing font replacement lists installed local system fonts and installs the chosen face', async () => {
  const face = JSON.parse(font_faces_json(fontBytes))[0]
  const read = vi.fn(async () => ({ status: 'ok' as const, font: { id: 'returned', family: face.family, style: face.style, postscript: face.postscript, index: 0 }, data: dejavu.data, index: 0, sourceIndex: 0, extracted: true }))
  const list = vi.fn(async () => ({ status: 'ok' as const, fonts: [{ id: 'sys-dejavu', family: face.family, style: face.style, postscript: face.postscript, index: 0 }], truncated: false, skippedCollections: 0 }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, fonts: { list, read } } })
  const doc = blank('Missing local font replacement')
  doc.schemaVersion = 4
  doc.fonts = { dejavu }
  const text = node('text', 0, 0, 200, 30)
  text.text = 'Brand Heading'
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  doc.designSystem = emptySystem()
  doc.designSystem.fontSources = { [text.id]: { style: 'MissingLocal-Regular' } }
  const editor = new Editor(doc)
  editor.select([text.id])
  editors.push(editor)
  await act(async () => root.render(<FontManagementPanel editor={editor} />))
  const selector = () => combobox('替换 MissingLocal-Regular 的字体')
  await vi.waitFor(() => {
    const trigger = selector()
    expect(trigger).toBeTruthy()
    act(() => trigger.click())
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    const localOption = options.find(option => option.dataset.value?.startsWith('local:sys-dejavu'))
    const text = localOption?.textContent
    act(() => trigger.click())
    expect(text).toContain(face.family)
  })
  act(() => selector().click())
  const localOption = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(option => option.dataset.value?.startsWith('local:sys-dejavu'))!
  expect(localOption?.textContent).toContain(face.family)
  act(() => localOption.click())
  const replaceOne = [...mount.querySelectorAll<HTMLButtonElement>('button')]
    .find(b => b.textContent?.trim() === '替换这一项')!
  await act(async () => { replaceOne.click() })
  await vi.waitFor(() => expect(editor.state.doc.nodes[text.id].textStyle?.fontId).not.toBe('default'))
  const fontId = editor.state.doc.nodes[text.id].textStyle!.fontId
  expect(read).toHaveBeenCalledWith({ id: 'sys-dejavu' })
  expect(editor.state.doc.fonts?.[fontId].data).toBe(dejavu.data)
  expect(editor.state.doc.fonts?.[fontId].postscript).toBe(face.postscript)
  expect(auditDocumentFonts(editor.state.doc).missingCount).toBe(0)
})

test('#4500 missing font replacement updates shared text styles and honors the local-style detach checkbox', async () => {
  const doc = blank('Missing shared style replacement')
  doc.schemaVersion = 4
  doc.fonts = { dejavu }
  const text = node('text', 0, 0, 200, 30)
  text.text = 'Shared Heading'
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  text.styleRefs = { textStyle: 'body' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  doc.designSystem = emptySystem()
  doc.designSystem.styles.body = { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), fontId: 'default' } }
  doc.designSystem.sketchContainers = {
    sharedStyleFidelity: {
      body: { model: { value: { ...defaultTextStyle(), fontId: 'MissingShared-Regular' } } },
    },
  }
  doc.designSystem.fontSources = { [text.id]: { style: 'MissingShared-Regular' } }
  const editor = new Editor(doc)
  editors.push(editor)
  await act(async () => root.render(<FontManagementPanel editor={editor} />))
  expect(mount.textContent).toContain('MissingShared-Regular')
  expect(mount.textContent).toContain('2 处可编辑引用')
  expect(auditDocumentFonts(editor.state.doc).entries.find(entry => entry.family === 'MissingShared-Regular')).toMatchObject({
    layerCount: 1,
    styleCount: 1,
  })
  const selector = () => combobox('替换 MissingShared-Regular 的字体')
  pick('替换 MissingShared-Regular 的字体', 'dejavu')
  const replaceOne = () => [...mount.querySelectorAll<HTMLButtonElement>('button')]
    .find(b => b.textContent?.trim() === '替换这一项')!
  await act(async () => { replaceOne().click() })
  await vi.waitFor(() => expect(editor.state.doc.designSystem?.styles.body.value).toMatchObject({ fontId: 'dejavu' }))
  expect(editor.state.doc.nodes[text.id].styleRefs?.textStyle).toBe('body')
  expect(editor.state.doc.nodes[text.id].textStyle?.fontId).toBe('dejavu')
  const fidelity = editor.state.doc.designSystem?.sketchContainers?.sharedStyleFidelity as Record<string, { model?: { value?: { fontId?: string } } }>
  expect(fidelity.body.model?.value?.fontId).toBe('dejavu')
  expect(unmatchedSourceFonts(editor.state.doc, editor.state.doc.nodes[text.id])).toEqual([])
  expect(auditDocumentFonts(editor.state.doc).missingCount).toBe(0)

  act(() => editor.undo())
  await act(async () => root.render(<FontManagementPanel editor={editor} />))
  await vi.waitFor(() => expect(selector().dataset.value).toBe('dejavu'))
  const detachLabel = [...mount.querySelectorAll('label')].find(label => label.textContent?.includes('转为本地文字样式'))
  const detach = detachLabel?.querySelector<HTMLInputElement>('input[type="checkbox"]')
  expect(detach).toBeTruthy()
  act(() => { detach!.click() })
  await act(async () => { replaceOne().click() })
  await vi.waitFor(() => expect(editor.state.doc.nodes[text.id].styleRefs?.textStyle).toBeUndefined())
  expect(editor.state.doc.nodes[text.id].textStyle?.fontId).toBe('dejavu')
  expect(editor.state.doc.designSystem?.styles.body.value).toMatchObject({ fontId: 'default' })
  expect(unmatchedSourceFonts(editor.state.doc, editor.state.doc.nodes[text.id])).toEqual([])
  expect(mount.textContent).toContain('1 处可编辑引用')
})

test('#6017 locally installed plain source names are omitted from the panel and audit consistently', async () => {
  const face = { id: 'installed-1', family: 'InstalledSource', style: 'Regular', postscript: 'InstalledSource-Regular', index: 0 }
  const list = vi.fn(async () => ({ status: 'ok' as const, fonts: [face], truncated: false, skippedCollections: 0 }))
  const read = vi.fn(async () => ({ status: 'cancelled' as const }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, fonts: { list, read } } })
  try {
    const doc = blank('Installed local source font')
    doc.schemaVersion = 4
    const text = node('text', 0, 0, 200, 30)
    text.text = 'Installed font sample'
    text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    doc.nodes[text.id] = text
    doc.pages[0].children.push(text.id)
    doc.designSystem = emptySystem()
    doc.designSystem.fontSources = { [text.id]: { style: 'InstalledSource-Regular' } }
    const editor = new Editor(doc)
    editors.push(editor)
    await act(async () => root.render(<FontManagementPanel editor={editor} includeNative={false} />))
    await vi.waitFor(() => expect(list).toHaveBeenCalled())
    await vi.waitFor(() => expect(mount.querySelector('select[aria-label="替换 InstalledSource-Regular 的字体"]')).toBeNull())
    expect(mount.textContent).not.toContain('缺失字体')
    const auditSummary = mount.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!
    await act(async () => { auditSummary.click() })
    expect(mount.querySelector('[data-font-status="missing"]')).toBeNull()
  } finally {
    delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  }
})

test('#6017 audit remove binary uses the built-in replacement instead of the unrelated target font dropdown', async () => {
  const serifBytes = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSerif.ttf', import.meta.url)))
  const embedded = { ...dejavu, family: 'Embedded Test' }
  const replacement = { family: 'Replacement Serif', data: Buffer.from(serifBytes).toString('base64'), index: 0 }
  const doc = blank('Audit remove binary')
  doc.schemaVersion = 4
  doc.fonts = { embedded, replacement }
  const text = node('text', 0, 0, 200, 30)
  text.text = 'Remove binary sample'
  text.textStyle = { ...defaultTextStyle(), fontId: 'embedded' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  const editor = new Editor(doc)
  editors.push(editor)
  await act(async () => root.render(<FontManagementPanel editor={editor} includeNative={false} />))
  const target = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="目标字体"]')!
  await act(async () => { target.click() })
  const option = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="目标字体"] [role="option"][data-value="replacement"]')!
  await act(async () => { option.click() })
  expect(target.textContent).toContain('Replacement Serif')
  const auditSummary = mount.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!
  await act(async () => { auditSummary.click() })
  const row = mount.querySelector<HTMLElement>('[data-testid="font-audit-row"][data-font-id="embedded"]')!
  const removeButton = [...row.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => /移除嵌入|Remove binary/.test(button.textContent ?? ''))!
  expect(removeButton).toBeTruthy()
  await act(async () => { removeButton.click() })
  await vi.waitFor(() => expect(editor.state.doc.fonts?.embedded).toBeUndefined())
  expect(editor.state.doc.nodes[text.id].textStyle?.fontId).toBe('default')
  expect(editor.state.doc.fonts?.replacement).toBeDefined()
})

test('fallback warns about text metrics and counts editable source references without replacing them (#1263)', async () => {
  const doc = blank('Missing metrics')
  doc.schemaVersion = 4
  doc.designSystem = emptySystem()
  doc.designSystem.fontSources = {}
  for (let i = 0; i < 3; i++) {
    const layer = node('text', 0, i * 36, 200, 30)
    layer.text = 'Heading'
    layer.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    layer.locked = i === 2
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
    doc.designSystem.fontSources[layer.id] = { style: 'MissingBrand-Regular' }
  }
  const editor = new Editor(doc)
  editors.push(editor)
  const before = editor.state.doc
  await act(async () => root.render(<FontManagementPanel editor={editor} />))
  expect(mount.textContent).toContain('2 处可编辑引用')
  expect(mount.textContent).toContain('换行和文字边界')
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('#5879 installed unembedded source font has an embed toggle that installs bytes', async () => {
  const face = JSON.parse(font_faces_json(fontBytes))[0]
  const read = vi.fn(async () => ({ status: 'ok' as const, font: { id: 'returned', family: face.family, style: face.style, postscript: face.postscript, index: 0 }, data: dejavu.data, index: 0, sourceIndex: 0, extracted: true }))
  const list = vi.fn(async () => ({ status: 'ok' as const, fonts: [{ id: 'sys-dejavu', family: face.family, style: face.style, postscript: face.postscript, index: 0 }], truncated: false, skippedCollections: 0 }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, fonts: { list, read } } })
  try {
    const doc = blank('Installed source embed')
    doc.schemaVersion = 4
    const text = node('text', 0, 0, 200, 30)
    text.text = 'Installed font sample'
    text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    doc.nodes[text.id] = text
    doc.pages[0].children.push(text.id)
    doc.designSystem = emptySystem()
    doc.designSystem.fontSources = { [text.id]: { style: face.postscript } }
    const editor = new Editor(doc)
    editors.push(editor)
    await act(async () => root.render(<FontManagementPanel editor={editor} includeNative={false} />))
    await vi.waitFor(() => expect(list).toHaveBeenCalled())
    const auditSummary = mount.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!
    await act(async () => { auditSummary.click() })
    await vi.waitFor(() => expect(mount.querySelector('[data-testid="font-audit-row"][data-font-status="installed"]')).not.toBeNull())
    const row = mount.querySelector<HTMLElement>('[data-testid="font-audit-row"][data-font-status="installed"]')!
    const toggle = row.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(toggle.checked).toBe(false)
    await act(async () => { toggle.click() })
    await vi.waitFor(() => expect(editor.state.doc.nodes[text.id].textStyle?.fontId).not.toBe('default'))
    const fontId = editor.state.doc.nodes[text.id].textStyle!.fontId
    expect(editor.state.doc.fonts?.[fontId]?.data).toBe(dejavu.data)
    expect(read).toHaveBeenCalledWith({ id: 'sys-dejavu' })
  } finally {
    delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  }
})

test('#5879 unchecking embed keeps the font reference instead of resetting text to default', async () => {
  const embedded = { family: 'Embedded Test', postscript: 'EmbeddedTest-Regular', data: dejavu.data, index: 0 }
  const doc = blank('Unembed reference')
  doc.schemaVersion = 4
  doc.fonts = { embedded }
  const text = node('text', 0, 0, 200, 30)
  text.text = 'Unembed sample'
  text.textStyle = { ...defaultTextStyle(), fontId: 'embedded' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  const editor = new Editor(doc)
  editors.push(editor)
  await act(async () => root.render(<FontManagementPanel editor={editor} includeNative={false} />))
  const auditSummary = mount.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!
  await act(async () => { auditSummary.click() })
  const row = mount.querySelector<HTMLElement>('[data-testid="font-audit-row"][data-font-id="embedded"]')!
  const toggle = row.querySelector<HTMLInputElement>('input[data-testid="font-embed-toggle"]')!
  expect(toggle.checked).toBe(true)
  await act(async () => { toggle.click() })
  expect(editor.state.doc.fonts?.embedded).toBeUndefined()
  expect(editor.state.doc.nodes[text.id].textStyle?.fontId).toBe('default')
  expect(editor.state.doc.designSystem?.fontSources?.[text.id]?.style).toBe('EmbeddedTest-Regular')
  const refs = editor.state.doc.designSystem?.sketchContainers?.nonEmbeddedFontReferences as Array<Record<string, unknown>>
  expect(refs).toContainEqual(expect.objectContaining({ fontFamilyName: 'Embedded Test', postscriptNames: ['EmbeddedTest-Regular'] }))
})

test('#6042 local source fonts can be embedded from the Document Fonts audit', async () => {
  const face = JSON.parse(font_faces_json(fontBytes))[0]
  const read = vi.fn(async () => ({ status: 'ok' as const, font: { id: 'returned', family: face.family, style: face.style, postscript: face.postscript, index: 0 }, data: dejavu.data, index: 0, sourceIndex: 0, extracted: true }))
  const list = vi.fn(async () => ({ status: 'ok' as const, fonts: [{ id: 'sys-dejavu', family: face.family, style: face.style, postscript: face.postscript, index: 0 }], truncated: false, skippedCollections: 0 }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, fonts: { list, read } } })
  try {
    const doc = blank('Embed local source font')
    doc.schemaVersion = 43
    doc.fonts = { dejavu }
    const text = node('text', 0, 0, 200, 30)
    text.text = 'Local heading'
    text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    doc.nodes[text.id] = text
    doc.pages[0].children.push(text.id)
    doc.designSystem = emptySystem()
    doc.designSystem.fontSources = { [text.id]: { style: face.postscript } }
    const editor = new Editor(doc)
    editor.select([text.id])
    editors.push(editor)
    await act(async () => root.render(<FontManagementPanel editor={editor} />))
    await act(async () => { mount.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!.click() })
    await vi.waitFor(() => {
      const row = mount.querySelector<HTMLElement>('[data-testid="font-audit-row"][data-font-status="installed"]')
      expect(row).toBeTruthy()
      expect(row!.textContent).toContain('本机已安装 · 未嵌入')
    })
    const row = mount.querySelector<HTMLElement>('[data-testid="font-audit-row"][data-font-status="installed"]')!
    const checkbox = row.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(checkbox.getAttribute('aria-label')).toContain('嵌入')
    await act(async () => { checkbox.click() })
    await vi.waitFor(() => expect(editor.state.doc.nodes[text.id].textStyle?.fontId).not.toBe('default'))
    const fontId = editor.state.doc.nodes[text.id].textStyle!.fontId!
    expect(editor.state.doc.fonts?.[fontId].data).toBe(dejavu.data)
    expect(read).toHaveBeenCalledWith({ id: 'sys-dejavu' })
    expect(auditDocumentFonts(editor.state.doc).missingCount).toBe(0)
  } finally {
    delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  }
})
