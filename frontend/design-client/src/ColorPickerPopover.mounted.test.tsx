// Real React events and real Editor/WASM. No pixel/rendering claim is made here.
import { installDom, installTestGlobals } from './test-dom'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ColorInput } from './ColorInput'
import { ColorEditSession } from './color-edit-session'
import { ColorPickerPopover } from './ColorPickerPopover'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, node, paint, stroke, validateDocument } from './model'
import { defaultColorSettings } from './color'
import { parsePickerColor } from './color-field'
import * as colorField from './color-field'
import { PendingEditContext } from './pending-edit-context'
import { dispatchEditorCommand } from './editor-commands'
import { ownedPropertyPreviewTarget } from './property-preview'
import { modalOwnsKeyboard } from './modal-keyboard'
import { DesktopSession } from './desktop-session'
import type { DesktopBridge } from './desktop'
import { interfacePreference } from './interface-preference'
import { emptySystem, setVariableMode } from './design-system'
import { recentColorsStore } from './recent-colors'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import * as videoFill from './local-video-fill'
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  const d = installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>', 'about:blank')
  return d
})
bootstrap.window.close()
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, id: string
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent'], '<!doctype html><html><body><button id="outside">Outside</button></body></html>', 'https://design.invalid/')
  installTestGlobals({ PointerEvent: dom.window.MouseEvent }); installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const doc = blank(), n = node('rectangle', 0, 0, 80, 60); id = n.id; n.fills[0].color = '#123456'; n.fills[0].opacity = .6; n.opacity = .75
  doc.nodes[id] = n; doc.pages[0].children = [id]; editor = new Editor(doc); editor.select([id])
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => { await act(async () => root.unmount()); editor.dispose(); interfacePreference.reset(); dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function Fixture() {
  const s = useSyncExternalStore(editor.subscribe, editor.snapshot), n = s.doc.nodes[id]
  return <PendingEditContext.Provider value={editor}>{n && <ColorInput label="Fill" value={n.fills[0].color} onChange={() => { throw new Error('Legacy authoring callback must not run') }}
    target={{ kind: 'solid-fill', nodeId: id, fillId: n.fills[0].id, fillIndex: 0 }} />}
    <button data-property-preview-undo aria-label="Undo" onClick={() => void dispatchEditorCommand(editor, 'undo')}>Undo</button>
  </PendingEditContext.Provider>
}
const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label)!
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
test('Figma uses inline solid fill and stroke fields', async () => {
  const border = stroke('#345678', 1)
  border.paint.opacity = .4
  editor.set({ doc: { ...editor.state.doc, nodes: { [id]: { ...editor.state.doc.nodes[id], strokes: [border] } } } })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  expect([...mount.querySelectorAll<HTMLInputElement>('.paint-inline-color')].map(input => input.value)).toEqual(['123456', '345678'])
  expect([...mount.querySelectorAll<HTMLInputElement>('.paint-inline-alpha input')].map(input => input.value)).toEqual(['60', '40'])
  expect([...mount.querySelectorAll('.paint-opacity-trigger')].map(button => button.textContent)).toEqual([])
})
async function type(input: HTMLInputElement, value: string) { await act(async () => { input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) }) }
test('inline fill fields commit native values with separate undo steps', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  const color = field('填充颜色')
  await type(color, '386c99')
  await act(async () => color.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(editor.authoredDocument.nodes[id].fills[0].color.toLowerCase()).toBe('#386c99')
  const opacity = field('填充不透明度')
  await type(opacity, '37.5%')
  await act(async () => opacity.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(editor.authoredDocument.nodes[id].fills[0].opacity).toBe(.375)
  await act(async () => editor.undo())
  expect(editor.authoredDocument.nodes[id].fills[0].opacity).toBe(.6)
  await act(async () => editor.undo())
  expect(editor.authoredDocument.nodes[id].fills[0].color).toBe('#123456')
})

test('Figma solid fill previews immediately and closing writes one undoable edit', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  const base = editor.authoredDocument
  await click(button('颜色'))
  expect(dialog()?.querySelector('.property-color-actions')).toBeNull()
  await type(field('填充颜色值'), '#aabbcc')
  await type(field('填充不透明度 %'), '30')
  expect(editor.state.doc.nodes[id].fills[0]).toMatchObject({ color: '#aabbcc', opacity: .3 })
  expect(editor.authoredDocument).toBe(base)
  expect(editor.state.version).toBe(0)
  await click(button('关闭颜色编辑'))
  expect(dialog()).toBeNull()
  expect(editor.authoredDocument.nodes[id].fills[0]).toMatchObject({ color: '#aabbcc', opacity: .3 })
  expect(editor.state.version).toBe(1)
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(base)
  expect(editor.canUndo).toBe(false)
})
test('#4810 live color drags keep the authored contrast backdrop and frozen panel snapshot', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const backdrop = vi.spyOn(colorField, 'effectiveContrastBackgroundRgb')
  await open()
  const initial = backdrop.mock.calls.length
  expect(initial).toBeGreaterThan(0)
  const panelBefore = editor.panelSnapshot()
  await type(field('填充颜色值'), '#abcdef')
  await type(field('填充不透明度 %'), '25')
  expect(editor.state.doc.nodes[id].fills[0]).toMatchObject({ color: '#abcdef', opacity: .25 })
  expect(backdrop.mock.calls.length).toBe(initial)
  expect(editor.panelSnapshot()).toBe(panelBefore)
  await click(button('应用'))
  expect(editor.panelSnapshot()).not.toBe(panelBefore)
  expect(editor.panelSnapshot().doc.nodes[id].fills[0]).toMatchObject({ color: '#abcdef', opacity: .25 })
})

test('Figma picker binds an existing color variable to the exact fill as one undoable edit', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = structuredClone(editor.authoredDocument)
  const system = doc.designSystem = emptySystem()
  doc.schemaVersion = 6
  system.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light', 'Dark'] }
  system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#112244', Dark: '#ffeecc' } }
  system.variables.margin = { name: 'Margin', kind: 'number', collection: 'theme', values: { Light: 1, Dark: 2 } }
  editor.load(doc); editor.select([id])
  const before = editor.authoredDocument, version = editor.state.version
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  await type(field('填充不透明度 %'), '45')
  await click(button('变量'))
  const search = dialog()!.querySelector<HTMLInputElement>('input[aria-label="搜索颜色变量"]')!
  expect(document.activeElement).toBe(search)
  const options = [...dialog()!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => option.dataset.variableId)).toEqual(['brand'])
  await act(async () => options[0].click())
  expect(dialog()).toBeNull()
  expect(editor.state.version).toBe(version + 1)
  expect(editor.state.doc.nodes[id].bindings).toEqual({ 'fills.0.color': 'brand' })
  expect(editor.state.doc.nodes[id].fills[0]).toMatchObject({ color: '#112244', opacity: .45, id: before.nodes[id].fills[0].id })
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await act(async () => { editor.redo(); editor.change('Dark', document => setVariableMode(document, 'theme', 'Dark')) })
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#ffeecc')
})
test('Figma Libraries creates and persists a named local color style from the current solid fill', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const before = editor.authoredDocument, version = editor.state.version
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  await click(button('资料库'))
  await click(button('新建本地颜色样式'))
  const name = dialog()!.querySelector<HTMLInputElement>('form input')!
  expect(document.activeElement).toBe(name)
  expect(button('创建颜色样式').disabled).toBe(true)
  await type(name, '  Badge Blue  ')
  await click(button('创建颜色样式'))
  expect(dialog()).toBeNull()
  const after = editor.authoredDocument
  const [style] = Object.values(after.designSystem!.styles)
  expect(style).toMatchObject({ name: 'Badge Blue', kind: 'paint', value: [{ kind: 'solid', color: '#123456', opacity: .6 }] })
  // Creating from the picker also links the new local style to the active fill.
  expect(after.nodes[id].styleRefs?.fills).toBe(Object.keys(after.designSystem!.styles)[0])
  expect(editor.state.version).toBe(version + 1)
  const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(after)))
  expect(reopened.designSystem!.styles).toEqual(after.designSystem!.styles)
  const boundColor = button('颜色')
  expect(boundColor.getAttribute('data-style-bound')).toBe('true')
  await click(boundColor)
  // A linked shared paint style owns the fill; the swatch reports the route and
  // does not open a second editor that could bypass the style.
  expect(dialog()).toBeNull()
  expect(boundColor.getAttribute('aria-description')).toContain('共享样式')
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
})
const fixtureVideo = {
  video: 'data:video/webm;base64,GkXfowKChHdlYm0A',
  image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  width: 1,
  height: 1,
}

async function chooseVideoFile() {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  const input = field('选择视频'), picker = vi.spyOn(input, 'click')
  expect(button('视频').disabled).toBe(false)
  await click(button('视频'))
  expect(picker).toHaveBeenCalledOnce()
  expect(dialog()).toBeNull()
  Object.defineProperty(input, 'files', { configurable: true, value: [new dom.window.File(['clip'], 'test.webm', { type: 'video/webm' })] })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
}

test('Video action writes the decoded poster and original media into one undoable FD edit', async () => {
  const decode = vi.spyOn(videoFill, 'readLocalVideoFill').mockResolvedValue(fixtureVideo)
  const before = editor.authoredDocument, paintId = before.nodes[id].fills[0].id
  await chooseVideoFile()
  expect(decode).toHaveBeenCalledOnce()
  const after = editor.authoredDocument
  expect(after.schemaVersion).toBe(34)
  expect(after.nodes[id].fills[0]).toMatchObject({ id: paintId, kind: 'image', opacity: .6, video: fixtureVideo.video, image: fixtureVideo.image })
  const fd = validateDocument(decodeDocumentBinary(encodeDocumentBinary(after)))
  expect(fd.nodes[id].fills[0]).toEqual(after.nodes[id].fills[0])
  expect(editor.state.version).toBe(1)
  await act(async () => editor.undo())
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await act(async () => editor.redo())
  expect(editor.authoredDocument).toEqual(after)
})

test('late video decoding cannot write into a new document or consume its first undo', async () => {
  let resolve!: (value: typeof fixtureVideo) => void
  const decode = vi.spyOn(videoFill, 'readLocalVideoFill').mockImplementation(() => new Promise(done => { resolve = done }))
  await chooseVideoFile()
  const replacement = blank(), target = node('rectangle')
  replacement.nodes[target.id] = target
  replacement.pages[0].children.push(target.id)
  await act(async () => { editor.load(replacement); editor.select([target.id]) })
  expect(decode.mock.calls[0][2].aborted).toBe(true)
  const before = editor.authoredDocument
  await act(async () => resolve(fixtureVideo))
  expect(editor.authoredDocument).toBe(before)
  expect(editor.canUndo).toBe(false)
})
async function key(input: Element, key: string, options: object = {}) { await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))) }
async function click(element: Element) { await act(async () => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))) }
async function open() { await act(async () => root.render(<Fixture />)); await click(button('Fill')); expect(dialog()).toBeTruthy() }
function pointer(target: Element, type: string, id = 1) { const event = new PointerEvent(type, { bubbles: true, cancelable: true }); Object.defineProperties(event, { pointerId: { value: id }, isPrimary: { value: true } }); return target.dispatchEvent(event) }
test('app-owned color/opacity previews apply once, distinguish paint/layer opacity and return focus', async () => {
  const base = editor.state.doc; await open()
  expect(document.activeElement).toBe(field('填充颜色值'))
  await type(field('填充颜色值'), '#abcdef'); await type(field('填充不透明度 %'), '25')
  expect(editor.state.version).toBe(0); expect(editor.authoredDocument).toBe(base)
  expect(editor.state.doc.nodes[id].fills[0]).toMatchObject({ color: '#abcdef', opacity: .25 }); expect(editor.state.doc.nodes[id].opacity).toBe(.75)
  await click(button('应用')); expect(dialog()).toBe(null); expect(editor.state.version).toBe(1); expect(document.activeElement).toBe(button('Fill'))
  await act(async () => editor.undo()); expect(editor.state.doc).toBe(base)
})
test('invalid intermediate value vetoes outside click and Enter, repair commits on outside click', async () => {
  const base = editor.state.doc; await open(); await type(field('填充颜色值'), '#zz')
  let accepted = true; await act(async () => { accepted = pointer(document.getElementById('outside')!, 'pointerdown') })
  expect(accepted).toBe(false); expect(dialog()).toBeTruthy(); expect(editor.state.doc).toBe(base)
  await key(field('填充颜色值'), 'Enter'); expect(editor.state.version).toBe(0)
  await type(field('填充颜色值'), '#abcdef')
  await act(async () => { accepted = pointer(document.getElementById('outside')!, 'pointerdown') })
  expect(accepted).toBe(true); expect(dialog()).toBe(null); expect(editor.state.version).toBe(1)
})
test('Escape keeps the live solid color, native-menu Undo settles before prior history, and no-op close is unchanged', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor.updateProperties([id], n => { n.opacity = .4 }); const base = editor.state.doc, version = editor.state.version
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色')); await type(field('填充颜色值'), '#abcdef'); await key(field('填充颜色值'), 'Escape')
  expect(dialog()).toBe(null); expect(editor.state.doc.nodes[id].fills[0].color).toBe('#abcdef')
  expect(editor.state.version).toBe(version + 1)
  await act(async () => editor.undo()); expect(editor.state.doc).toBe(base)
  const settled = editor.state.version
  await click(button('颜色')); await type(field('填充不透明度 %'), '9')
  await act(async () => { await dispatchEditorCommand(editor, 'undo') })
  expect(dialog()).toBe(null); expect(editor.state.doc).toBe(base); expect(editor.state.version).toBe(settled)
  await click(button('颜色')); await click(button('关闭颜色编辑')); expect(editor.state.version).toBe(settled)
})
test('⌘Z inside the live solid popover discards the draft and keeps it open', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  await type(field('填充颜色值'), '#0000ff')
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#0000ff')
  expect(editor.state.version).toBe(0)
  await key(dialog()!, 'z', { metaKey: true })
  expect(dialog()).toBeTruthy()
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#123456')
  expect(editor.state.version).toBe(0)
})
test('composition Enter/Escape do not commit/cancel; Tab cycles inside the dialog', async () => {
  const base = editor.state.doc; await open(); const input = field('填充颜色值')
  await act(async () => input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
  await type(input, '#abcdef'); await key(input, 'Enter'); await key(input, 'Escape')
  expect(dialog()).toBeTruthy(); expect(editor.state.doc).toBe(base)
  await act(async () => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#abcdef')
  const first = button('取消颜色编辑'), last = button('应用')
  await act(async () => first.focus()); await key(first, 'Tab', { shiftKey: true }); expect(document.activeElement).toBe(last)
  await key(last, 'Tab'); expect(document.activeElement).toBe(first)
  await key(first, 'Escape'); expect(editor.state.doc).toBe(base)
})
test('HDR representation switches and paint-only alpha edits retain exact raw string and intrinsic alpha', async () => {
  const raw = 'color(srgb-linear 4 -0.01 0.125 / 0.37)'
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor.change('managed fixture', d => { d.schemaVersion = 3; d.rasterProfile = 'figma'; d.colorManagement = defaultColorSettings(); d.nodes[id].fills[0].color = raw })
  const base = editor.state.doc, version = editor.state.version
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  const model = document.querySelector<HTMLButtonElement>('button[aria-label="颜色显示方式"]')!
  await act(async () => model.click())
  const hexOption = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="颜色显示方式"] [role="option"][data-value="hex"]')!
  await act(async () => hexOption.click())
  expect(field('填充颜色值').value).toBe(raw); expect(editor.state.doc).toBe(base); expect(editor.state.version).toBe(version)
  await type(field('填充不透明度 %'), '18'); expect(editor.state.doc.nodes[id].fills[0].color).toBe(raw)
  await key(field('填充不透明度 %'), 'Escape'); expect(dialog()).toBe(null)
  expect(editor.state.doc.nodes[id].fills[0]).toMatchObject({ color: raw, opacity: .18 })
  await act(async () => editor.undo()); expect(editor.state.doc).toBe(base)
})
test('pointer cancellation/lost capture restores pre-drag draft without committing or closing', async () => {
  await open(); await type(field('填充颜色值'), '#aabbcc'); const beforeDrag = editor.state.doc
  const range = field('填充不透明度滑块')
  await act(async () => { pointer(range, 'pointerdown') }); await type(range, '12')
  expect(editor.state.doc.nodes[id].fills[0].opacity).toBe(.12)
  await act(async () => { pointer(range, 'lostpointercapture') })
  expect(editor.state.doc.nodes[id].fills[0]).toEqual(beforeDrag.nodes[id].fills[0]); expect(editor.state.version).toBe(0); expect(dialog()).toBeTruthy()
  await click(button('应用')); expect(editor.state.version).toBe(1)
})
test('unmount cancels owned draft; external document replacement preserves new selection and content', async () => {
  const base = editor.state.doc; await open(); await type(field('填充颜色值'), '#abcdef')
  await act(async () => root.render(<div />)); expect(editor.state.doc).toBe(base); expect(editor.state.version).toBe(0)
  await open(); await type(field('填充颜色值'), '#000000')
  const replacement = blank('New document'), next = node('rectangle'); replacement.nodes[next.id] = next; replacement.pages[0].children = [next.id]
  await act(async () => editor.set({ doc: replacement, page: replacement.pages[0].id, selection: [next.id], version: 11 }))
  expect(dialog()).toBe(null); expect(editor.state.doc).toBe(replacement); expect(editor.state.selection).toEqual([next.id]); expect(editor.state.version).toBe(11)
})

test('save admission recognizes only the current property popover; save settles valid input and vetoes invalid', async () => {
  const bridge = { version: 1, renderPolicy: { cpuOnly: true },
    readRecovery: vi.fn().mockResolvedValue({ status: 'cancelled' }),
    clearRecovery: vi.fn().mockResolvedValue({ status: 'ok' }),
    writeRecovery: vi.fn().mockResolvedValue({ status: 'ok' }),
    saveDocument: vi.fn().mockResolvedValue({ status: 'ok', handle: 'saved', displayName: 'saved.fd' }),
    setDirty: vi.fn().mockResolvedValue(undefined),
  } as unknown as DesktopBridge
  const desktop = new DesktopSession(bridge, editor, async () => 'discard')
  try {
    await desktop.start(); await open(); await type(field('填充颜色值'), '#invalid')
    expect(modalOwnsKeyboard(document.activeElement)).toBe(true)
    expect(ownedPropertyPreviewTarget(editor, document.activeElement)).toBe(true)
    const unrelated = document.createElement('div'); unrelated.setAttribute('role', 'dialog'); document.body.append(unrelated)
    expect(ownedPropertyPreviewTarget(editor, unrelated)).toBe(false)
    await act(async () => { expect(await desktop.save()).toBe(false) })
    expect(dialog()).toBeTruthy(); expect(bridge.saveDocument).not.toHaveBeenCalled()
    await type(field('填充颜色值'), '#abcdef')
    await act(async () => { expect(await desktop.save()).toBe(true) })
    expect(editor.propertyPreviewActive).toBe(false); expect(editor.state.version).toBe(1)
    expect(ownedPropertyPreviewTarget(editor, document.activeElement)).toBe(false)
    const saved = JSON.parse(vi.mocked(bridge.saveDocument).mock.calls[0][0].documentJson)
    expect(saved.nodes[id].fills[0].color).toBe('#abcdef')
  } finally { desktop.dispose() }
})
test('the Mac picker shows the saturation square, eyedropper, and RGB 217 217 217 for #D9D9D9', async () => {
  await open()
  expect(document.querySelector('[data-color-area]')).toBeTruthy()
  expect(button('从画布取色')).toBeTruthy()
  await type(field('填充颜色值'), '#d9d9d9')
  await click(button('颜色模型'))
  await click(button('RGB'))
  expect(field('填充 R').value).toBe('217')
  expect(field('填充 G').value).toBe('217')
  expect(field('填充 B').value).toBe('217')
  expect(field('填充不透明度 %').value).toBe('60')
})

test('color variable search filters by name and collection, then arrow and enter bind the remaining match', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = structuredClone(editor.authoredDocument)
  const system = doc.designSystem = emptySystem()
  doc.schemaVersion = 6
  system.collections.a = { name: 'Accent', defaultMode: 'Value', modes: ['Value'] }
  system.collections.b = { name: 'Other', defaultMode: 'Value', modes: ['Value'] }
  for (const [id, name, collection] of [
    ['a1', 'Accent QA', 'a'], ['a2', 'Accent QA 2', 'a'], ['a3', 'Accent QA 3', 'a'], ['a4', 'Accent QA 4', 'a'], ['b4', 'Accent QA 4', 'b'],
  ] as const) system.variables[id] = { name, kind: 'color', collection, values: { Value: id === 'a4' ? '#112233' : '#abcdef' } }
  editor.load(doc); editor.select([id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  await click(button('变量'))
  const search = dialog()!.querySelector<HTMLInputElement>('input[aria-label="搜索颜色变量"]')!
  expect(document.activeElement).toBe(search)
  const filter = dialog()!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="颜色变量集合"]')!
  await click(filter)
  const accentOption = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(opt => opt.textContent === 'Accent')!
  await click(accentOption)
  await type(search, 'Accent QA 4')
  expect([...dialog()!.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.dataset.variableId)).toEqual(['a4'])
  await key(search, 'ArrowDown')
  await key(search, 'Enter')
  expect(dialog()).toBeNull()
  expect(editor.state.doc.nodes[id].bindings).toEqual({ 'fills.0.color': 'a4' })
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#112233')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[id].bindings).toBeUndefined()
  await click(button('颜色'))
  await click(button('变量'))
  const again = dialog()!.querySelector<HTMLInputElement>('input[aria-label="搜索颜色变量"]')!
  await key(again, 'Escape')
  expect(dialog()!.querySelector('input[aria-label="搜索颜色变量"]')).toBeNull()
  expect(document.activeElement).toBe(button('变量'))
  expect(editor.state.doc.nodes[id].bindings).toBeUndefined()
})

test('I on a non-editable picker control starts the canvas sampler without committing', async () => {
  const base = editor.state.doc
  await open()
  await key(button('颜色模型'), 'i')
  expect(editor.state.tool).toBe('eyedropper')
  expect(editor.state.doc).toBe(base)
  expect(editor.state.version).toBe(0)
})

test('color previews keep authored file swatches stable and refresh them after commit', async () => {
  const other = node('rectangle', 120, 0, 40, 40)
  other.fills[0].color = '#00aa00'
  editor.change('add file color', doc => { doc.nodes[other.id] = other; doc.pages[0].children.push(other.id) })
  const target = { kind: 'solid-fill' as const, nodeId: id, fillId: editor.authoredDocument.nodes[id].fills[0].id, fillIndex: 0 }
  const session = ColorEditSession.open(editor, target)!
  const trigger = { current: document.createElement('button') }
  const closed = vi.fn()
  await act(async () => root.render(<PendingEditContext.Provider value={editor}>
    <ColorPickerPopover session={session} trigger={trigger} onClose={closed} />
  </PendingEditContext.Provider>))
  const swatches = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="document-colors-grid"] button')].map(swatch => swatch.title)
  const authored = editor.authoredDocument
  expect(swatches()).toEqual(['#123456', '#00AA00'])
  await act(async () => { session.update({ color: '#ff0000' }) })
  await act(async () => { session.update({ color: '#00ff00' }) })
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#00ff00')
  expect(editor.authoredDocument).toBe(authored)
  expect(swatches()).toEqual(['#123456', '#00AA00'])
  await act(async () => { expect(session.checkpoint()).toBe(true) })
  expect(editor.authoredDocument.nodes[id].fills[0].color).toBe('#00ff00')
  expect(swatches()).toEqual(['#00FF00', '#00AA00'])
  expect(closed).not.toHaveBeenCalled()
  await act(async () => { session.dispose() })
})

test('Display P3 keeps the saturation square, flat models, and gamut controls', async () => {
  editor.change('managed', d => {
    d.schemaVersion = 3
    d.rasterProfile = 'figma'
    d.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    d.nodes[id].fills[0].color = 'color(display-p3 1 0.15 0.1)'
  })
  await open()
  expect(document.querySelector('[data-color-area]')).toBeTruthy()
  expect(field('色相滑块')).toBeTruthy()
  expect(field('填充不透明度滑块').style.getPropertyValue('--picker-swatch')).toContain('display-p3')
  await click(button('颜色模型'))
  expect([...dialog()!.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual(['Hex', 'RGB', 'CSS', 'HSL', 'HSB', 'OKLCH'])
  await click(button('CSS'))
  expect(field('CSS 颜色').value).toMatch(/^color\(display-p3 /)
  expect(dialog()!.querySelector('select[aria-label="色域"]')).toBeNull()
  expect(dialog()!.querySelector('button[aria-label="色域"]')?.textContent).toContain('Display P3')
  expect(dialog()!.querySelector('select[aria-label="色深"]')).toBeNull()
  expect(dialog()!.querySelector('button[aria-label="色深"]')?.textContent).toMatch(/(?:8|16)-bit \(0–(?:255|1)\)/)
  expect(dialog()!.querySelector('[data-gamut="display-p3"]')?.textContent).toBe('P3')
})

test('Sketch solid fill edits live without Cancel and Apply', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  expect(dialog()?.querySelector('.property-color-actions')).toBeNull()
  expect(button('关闭颜色编辑')).toBeTruthy()
})

test('Sketch picker accepts a #-less six-digit hex and live-applies it', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  await type(field('填充颜色值'), '00ff00')
  expect(field('填充颜色值').getAttribute('aria-invalid')).toBe('false')
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#00ff00')
  await click(button('关闭颜色编辑'))
  expect(dialog()).toBeNull()
  expect(editor.authoredDocument.nodes[id].fills[0].color).toBe('#00ff00')
})

test('paint rows copy, paste and delete a single fill as one undo step each', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  const rows = () => [...mount.querySelectorAll<HTMLElement>('[data-paint-row][data-paint-field="fills"]')]
  const rowKey = async (row: HTMLElement, key: string) => act(async () => { row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: true })) })
  expect(rows()).toHaveLength(1)
  await rowKey(rows()[0], 'c')
  await rowKey(rows()[0], 'v')
  expect(rows()).toHaveLength(2)
  expect(editor.authoredDocument.nodes[id].fills).toHaveLength(2)
  expect(editor.authoredDocument.nodes[id].fills[1].id).not.toBe(editor.authoredDocument.nodes[id].fills[0].id)
  await act(async () => editor.undo())
  expect(editor.authoredDocument.nodes[id].fills).toHaveLength(1)
  await act(async () => rows()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })))
  expect(editor.authoredDocument.nodes[id].fills).toHaveLength(0)
})

test('selection and fill readouts keep a Display P3 swatch and badge', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  let containerId = ''
  editor.change('managed', d => {
    d.schemaVersion = 3
    d.rasterProfile = 'figma'
    d.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    d.nodes[id].fills[0].color = 'color(display-p3 1 0.15 0.1)'
    const container = node('frame', 0, 0, 200, 140)
    container.fills = []
    container.children = [id]
    d.nodes[container.id] = container
    d.pages[0].children = [container.id]
    containerId = container.id
  })
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  expect(mount.querySelector<HTMLInputElement>('input.paint-inline-color')?.value).toBe('1 0.15 0.1')
  await act(async () => { editor.select([containerId]) })
  const row = mount.querySelector('.selection-color-row')!
  expect(row.querySelector('.color-swatch-trigger')?.getAttribute('style')).toContain('display-p3')
  expect(row.querySelector('[data-gamut="display-p3"]')?.textContent).toBe('P3')
  expect(row.querySelector<HTMLInputElement>('input.color-readout')?.value).toBe('1 0.15 0.1')
})

for (const uiMode of ['figma', 'sketch'] as const) test(`${uiMode} gradient stop drag survives a stale capture notification and creates one history step`, async () => {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  const doc = structuredClone(editor.authoredDocument)
  doc.nodes[id].fills[0] = { ...doc.nodes[id].fills[0], kind: 'linear', color: '#000000', stops: [
    { offset: 0, color: '#000000' }, { offset: .29, color: '#777777' }, { offset: 1, color: '#ffffff' },
  ] }
  editor.load(doc); editor.select([id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  let bar = document.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]')!
  bar.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0, toJSON() {} })
  let capture: number | null = null
  const fire = async (target: Element, type: string, clientX: number, button = 0) => {
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, clientX, button })
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
    Object.assign(target, {
      setPointerCapture: (id: number) => { capture = id },
      hasPointerCapture: (id: number) => capture === id,
      releasePointerCapture: () => { capture = null },
    })
    await act(async () => { target.dispatchEvent(event) })
  }
  const thumb = (index: number) => bar.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[index]
  const offsets = () => editor.state.doc.nodes[id].fills[0].stops.map(stop => stop.offset)
  await fire(thumb(1), 'pointerdown', 29, 2)
  await fire(thumb(1), 'pointerup', 29, 2)
  await fire(thumb(1), 'pointerdown', 29)
  await fire(thumb(1), 'pointerup', 29)
  await fire(thumb(1), 'pointerdown', 29)
  await fire(thumb(1), 'pointerup', 29)
  await fire(thumb(1), 'dblclick', 29)
  const selectedOffset = .5
  expect(offsets()).toEqual([0, selectedOffset, 1])
  const snapped = editor.state.doc
  await fire(bar, 'pointerdown', 82)
  await fire(bar, 'pointerup', 82)
  expect(offsets()).toEqual([0, selectedOffset, .82, 1])
  const inserted = editor.state.doc
  const startX = Math.round(selectedOffset * 100)
  await fire(thumb(1), 'pointerdown', startX)
  for (let step = 1; step <= 14; step++) {
    await fire(thumb(1), 'pointermove', startX + Math.round((60 - startX) * step / 14))
  }
  expect(offsets()).toEqual([0, .6, .82, 1])
  await fire(thumb(1), 'lostpointercapture', startX)
  await fire(thumb(1), 'pointerup', 60)
  expect(offsets()).toEqual([0, .6, .82, 1])
  expect(editor.interactionActive).toBe(false)
  const moved = editor.state.doc
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 210)) })
  expect(editor.state.doc).toBe(moved)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
  expect(editor.state.doc).toBe(moved)
  await act(async () => dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(dialog()).toBeNull()
  expect(editor.state.doc).toBe(moved)
  await act(async () => editor.undo())
  expect(editor.state.doc).toBe(inserted)
  await act(async () => editor.undo())
  expect(editor.state.doc).toBe(snapped)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(doc)
  expect(editor.canUndo).toBe(false)
  await act(async () => {
    editor.redo()
    editor.redo()
    editor.redo()
  })
  await click(button('颜色'))
  bar = document.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]')!
  bar.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0, toJSON() {} })
  const beforeReorder = editor.state.doc
  await fire(thumb(1), 'pointerdown', 60)
  for (let step = 1; step <= 14; step++) await fire(thumb(1), 'pointermove', 60 + Math.round(35 * step / 14))
  expect(offsets()).toEqual([0, .95, .82, 1])
  await fire(thumb(1), 'lostpointercapture', 29)
  await fire(thumb(1), 'pointerup', 95)
  expect(offsets()).toEqual([0, .82, .95, 1])
  expect(thumb(2).getAttribute('aria-pressed')).toBe('true')
  expect(editor.interactionActive).toBe(false)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(beforeReorder)
  const beforeCancel = editor.state.doc, version = editor.state.version
  await fire(thumb(1), 'pointerdown', 60)
  await fire(thumb(1), 'pointermove', 40)
  await fire(thumb(1), 'pointercancel', 40)
  expect(editor.state.doc).toBe(beforeCancel)
  expect(editor.state.version).toBe(version)
  expect(editor.interactionActive).toBe(false)
  await fire(thumb(1), 'pointerdown', 60)
  await fire(thumb(1), 'pointermove', 75)
  expect(offsets()).toEqual([0, .75, .82, 1])
  capture = null
  await fire(thumb(1), 'lostpointercapture', 75)
  expect(offsets()).toEqual(beforeCancel.nodes[id].fills[0].stops.map(stop => stop.offset))
  expect(editor.state.doc).toBe(beforeCancel)
  expect(editor.state.version).toBe(version)
  expect(editor.interactionActive).toBe(false)
  await fire(thumb(1), 'pointerup', 75)
  expect(editor.state.doc).toBe(beforeCancel)
})


test('native tool command settles its own focused popover but cannot bypass an invalid draft', async () => {
  await open(); await type(field('填充颜色值'), '#invalid')
  await act(async () => dispatchEditorCommand(editor, 'set-tool-rectangle'))
  expect(editor.state.tool).toBe('select'); expect(editor.propertyPreviewActive).toBe(true)
  await type(field('填充颜色值'), '#abcdef')
  await act(async () => dispatchEditorCommand(editor, 'set-tool-rectangle'))
  expect(editor.state.tool).toBe('rectangle'); expect(editor.propertyPreviewActive).toBe(false)
  expect(editor.state.version).toBe(1); expect(editor.state.doc.nodes[id].fills[0].color).toBe('#abcdef')
})

test('#4383 gradient stop opacity edits active stop alpha only, preserving paint opacity and sibling stops', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank(), rect = node('rectangle', 0, 0, 80, 60)
  rect.fills = [{
    ...paint('#818cf8'), color: '#818cf8', kind: 'linear', opacity: 0.8, angle: 0,
    stops: [{ offset: 0, color: '#818cf8' }, { offset: 1, color: '#f5b8dc' }],
  }]
  doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  editor.load(doc); editor.select([rect.id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  await click(button('颜色'))
  const alpha = field('填充不透明度 %')
  expect(alpha.value).toBe('100')
  await type(alpha, '0')
  const updated = editor.state.doc.nodes[rect.id].fills[0]
  expect(updated.kind).toBe('linear')
  expect(updated.opacity).toBe(0.8)
  expect(updated.stops[1].color).toBe('#f5b8dc')
  const parsed = parsePickerColor(updated.stops[0].color)
  expect(parsed?.alpha).toBe(0)
  expect(parsed?.rgb.map(channel => Math.round(channel * 255))).toEqual([129, 140, 248])
  await click(button('关闭颜色编辑'))
  expect(editor.state.doc.nodes[rect.id].fills[0].opacity).toBe(0.8)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[rect.id].fills[0].opacity).toBe(0.8)
  expect(editor.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#818cf8')
})

test('#4384 unmanaged and managed sRGB documents disable Display P3 with an explanation', async () => {
  await open()
  expect(document.querySelector('[data-testid="color-picker-gamut-note"]')?.textContent).toContain('sRGB')
  const trigger = dialog()!.querySelector<HTMLButtonElement>('[data-testid="color-picker-gamut"]')!
  await click(trigger)
  const option = dialog()!.querySelector<HTMLButtonElement>('[role="option"][data-value="display-p3"]')!
  expect(option.disabled).toBe(true)
  expect(option.getAttribute('aria-disabled')).toBe('true')
  await click(option)
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#123456')
  expect(dialog()!.querySelector('[aria-invalid="true"]')).toBeNull()
  expect(dialog()!.querySelector('[role="alert"]')).toBeNull()
  await click(button('取消颜色编辑'))
  await act(async () => editor.change('managed srgb', d => {
    d.schemaVersion = 3; d.rasterProfile = 'figma'; d.colorManagement = defaultColorSettings()
  }))
  await click(button('Fill'))
  expect(dialog()!.querySelector('[data-testid="color-picker-gamut-note"]')).not.toBeNull()
  await click(dialog()!.querySelector<HTMLButtonElement>('[data-testid="color-picker-gamut"]')!)
  const srgbOption = dialog()!.querySelector<HTMLButtonElement>('[role="option"][data-value="display-p3"]')!
  expect(srgbOption.disabled).toBe(true)
  await click(srgbOption)
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#123456')
})

test('#4384 Display P3-managed documents allow the gamut switch without invalid input', async () => {
  await act(async () => editor.change('managed p3', d => {
    d.schemaVersion = 3; d.rasterProfile = 'figma'
    d.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    d.nodes[id].fills[0].color = 'color(srgb 0.071 0.204 0.337)'
  }))
  await open()
  expect(dialog()!.querySelector('[data-testid="color-picker-gamut-note"]')).toBeNull()
  await click(dialog()!.querySelector<HTMLButtonElement>('[data-testid="color-picker-gamut"]')!)
  const option = dialog()!.querySelector<HTMLButtonElement>('[role="option"][data-value="display-p3"]')!
  expect(option.disabled).toBe(false)
  await click(option)
  expect(editor.state.doc.nodes[id].fills[0].color).toMatch(/^color\(display-p3 /)
  expect(dialog()!.querySelector('[aria-invalid="true"]')).toBeNull()
  expect(dialog()!.querySelector('[role="alert"]')).toBeNull()
})

test('#4389 CSS input keeps typed draft for CSS names and rgb() then normalizes on blur/Enter', async () => {
  await open()
  await click(button('颜色模型'))
  await click(button('CSS'))
  const css = field('CSS 颜色')
  await type(css, '')
  let prefix = ''
  for (const ch of 'blue') {
    prefix += ch
    await type(css, prefix)
    expect(css.value).toBe(prefix)
    expect(editor.state.doc.nodes[id].fills[0].color).toBe('#123456')
  }
  await act(async () => css.blur())
  expect(css.value).toBe('rgba(0, 0, 255, 0.6)')
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#0000ff')
  await type(css, '')
  prefix = ''
  for (const ch of 'rgb(0, 128, 255)') {
    prefix += ch
    await type(css, prefix)
    expect(css.value).toBe(prefix)
  }
  await key(css, 'Enter')
  expect(dialog()).toBeNull()
  expect(editor.authoredDocument.nodes[id].fills[0].color).toBe('#0080ff')
  expect(editor.state.version).toBe(1)
})

test('#4389 Hex input keeps drafts while typing, defers shorthand parsing, and normalizes on blur', async () => {
  await open()
  const hex = field('填充颜色值')
  await type(hex, '')
  let prefix = ''
  for (const ch of '#f00') {
    prefix += ch
    await type(hex, prefix)
    expect(hex.value).toBe(prefix)
    expect(editor.state.doc.nodes[id].fills[0].color).toBe('#123456')
  }
  await act(async () => hex.blur())
  expect(hex.value).toBe('#ff0000')
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#ff0000')
  await type(hex, '#00ff00')
  expect(hex.value).toBe('#00ff00')
  expect(editor.state.doc.nodes[id].fills[0].color).toBe('#00ff00')
  expect(dialog()!.querySelector('[aria-invalid="true"]')).toBeNull()
})

test('Sketch shows a bound fill on one layer and detaching keeps its color and history', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = structuredClone(editor.authoredDocument)
  doc.schemaVersion = 6
  const system = doc.designSystem = emptySystem()
  system.collections.colors = { name: 'Colors', defaultMode: 'Light', modes: ['Light'] }
  system.variables.spice = { name: 'Brand/Spice', kind: 'color', collection: 'colors', values: { Light: '#ff3322' } }
  doc.nodes[id].bindings = { 'fills.0.color': 'spice' }
  doc.nodes[id].fills[0].color = '#ff3322'
  const chip = node('rectangle', 110, 0, 80, 60)
  doc.nodes[chip.id] = chip
  doc.pages[0].children.push(chip.id)
  editor.load(doc)
  editor.select([id])
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  const variable = () => mount.querySelector('.linked-color')?.textContent
  expect(variable()).toBe('Colors / Brand/Spice')
  await act(async () => editor.select([id, chip.id]))
  expect(variable()).toBe('Colors / Brand/Spice')
  await act(async () => editor.select([id]))
  const fill = editor.state.doc.nodes[id].fills[0]
  await click(button('转为本地颜色'))
  expect(variable()).toBeUndefined()
  expect(editor.state.doc.nodes[id].fills[0]).toEqual(fill)
  await act(async () => { editor.undo() })
  expect(variable()).toBe('Colors / Brand/Spice')
  await act(async () => { editor.redo() })
  expect(variable()).toBeUndefined()
})


test('#4487 recent P3 swatch in an unmanaged document downgrades instead of freezing the picker', async () => {
  recentColorsStore.clear()
  recentColorsStore.record('color(display-p3 1 0 0)')
  try {
    await open()
    const recent = document.querySelector<HTMLButtonElement>('[data-testid="recent-colors-grid"] button')!
    expect(recent).toBeTruthy()
    expect(recent.title).toBe('color(display-p3 1 0 0)')
    await click(recent)
    expect(editor.state.doc.nodes[id].fills[0].color).toBe('#ff0000')
    expect(dialog()?.querySelector('[aria-invalid="true"]')).toBeNull()
    let accepted = false
    await act(async () => { accepted = pointer(document.getElementById('outside')!, 'pointerdown') })
    expect(accepted).toBe(true)
    expect(dialog()).toBe(null)
  } finally {
    recentColorsStore.clear()
  }
})

test('#5363 typing i in the picker input does not start the canvas eyedropper', async () => {
  await open()
  const input = field('填充颜色值')
  await act(async () => input.focus())
  const typed = new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', bubbles: true, cancelable: true })
  await act(async () => { input.dispatchEvent(typed) })
  expect(typed.defaultPrevented).toBe(false)
  expect(editor.state.tool).not.toBe('eyedropper')
  expect(document.activeElement).toBe(input)
  expect(dialog()).toBeTruthy()
})
