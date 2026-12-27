// Mounted React / Editor. jsdom is not the macOS Figma or Electron GUI.
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Layers } from './Layers'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { topPerformanceFindDocument } from './layer-find-fixture'
import { closeLayerFind, layerFindSnapshot } from './layer-find-session'
import { shortcutPreference } from './shortcut-preference'
import { blank, node } from './model'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: JSDOM, root: Root, editor: Editor
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  for (const name of ['attachEvent', 'detachEvent'] as const) {
    Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true, value: () => {} })
  }
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  closeLayerFind()
  const fixture = topPerformanceFindDocument()
  editor = new Editor(fixture.doc)
  editor.select([fixture.frameId])
  root = createRoot(document.getElementById('root')!)
})
afterEach(async () => {
  await act(async () => { closeLayerFind(); root.unmount() })
  editor.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
function ids() {
  const frame = editor.state.doc.nodes[editor.state.doc.pages[0].children[0]]
  const group = editor.state.doc.nodes[frame.children[1]]
  const pageText = editor.state.doc.nodes[group.children[0]]
  const other = editor.state.doc.nodes[editor.state.doc.pages[1].children[0]]
  return { frame, group, pageText, other }
}
async function renderLayers() {
  await act(async () => { root.render(<Layers editor={editor} showPages={false} />); await Promise.resolve() })
}
async function typeQuery(value: string) {
  const input = document.querySelector<HTMLInputElement>('.layer-find input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'p', bubbles: true }))
  })
}
async function key(target: EventTarget, value: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init })
  await act(async () => { target.dispatchEvent(event); await Promise.resolve() })
  return event
}
const hits = () => [...document.querySelectorAll<HTMLElement>('[data-find-type]')]
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!

test('find lists the group before the text, filters, and moves selection without history', async () => {
  const before = editor.state.doc
  const version = editor.state.version
  await renderLayers()
  expect(document.querySelector('[role="tree"]')).not.toBeNull()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click())
  const input = document.querySelector<HTMLInputElement>('.layer-find input')!
  expect(document.activeElement).toBe(input)
  // #8120: empty query keeps the layer tree visible beneath the single-row compact find bar.
  expect(document.querySelector('[role="tree"]')).not.toBeNull()
  await typeQuery('Top Performance')
  expect(document.querySelector('[role="tree"]')).toBeNull()
  expect(hits().map(hit => hit.dataset.findType)).toEqual(['group', 'text'])
  expect(hits().map(hit => hit.querySelector('.layer-find-kind')!.textContent)).toEqual(['编组', '文本'])
  expect(document.querySelector('.layer-find-page')!.textContent).toBe('此页面')
  expect(editor.state.selection).toEqual([ids().group.id])
  expect(document.activeElement).toBe(input)
  await key(input, 'Enter', { code: 'Enter', shiftKey: true })
  expect(editor.state.selection).toEqual([ids().pageText.id])
  await key(input, 'Enter', { code: 'Enter' })
  expect(editor.state.selection.map(id => `${editor.state.doc.nodes[id]?.kind}:${editor.state.doc.nodes[id]?.name}`)).toEqual(['group:Top Performance'])
  await key(input, 'Enter', { code: 'Enter' })
  expect(editor.state.selection).toEqual([ids().pageText.id])
  await key(input, 'Enter', { code: 'Enter', shiftKey: true })
  expect(editor.state.selection).toEqual([ids().group.id])
  await act(async () => document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  await act(async () => button('全部页面').click())
  expect(hits().map(hit => hit.dataset.findType)).toEqual(['group', 'text', 'text'])
  expect([...document.querySelectorAll('.layer-find-page')].map(item => item.textContent)).toEqual(['Meher Admin Dashboard Ui Kit Light', 'Campaigns'])
  await key(input, 'ArrowDown', { code: 'ArrowDown' })
  await key(input, 'ArrowDown', { code: 'ArrowDown' })
  expect(editor.state.page).toBe(editor.state.doc.pages[1].id)
  expect(editor.state.selection).toEqual([ids().other.id])
  await key(input, 'ArrowUp', { code: 'ArrowUp' })
  expect(editor.state.page).toBe(editor.state.doc.pages[0].id)
  expect(editor.state.selection).toEqual([ids().pageText.id])
  await act(async () => button('类型').click())
  const textFilter = [...document.querySelectorAll<HTMLLabelElement>('.layer-find-options label')].find(label => label.textContent === '文本')!
  await act(async () => textFilter.querySelector('input')!.click())
  expect(hits().map(hit => hit.dataset.findType)).toEqual(['text', 'text'])
  await act(async () => button('设置').click())
  const matchCase = [...document.querySelectorAll<HTMLLabelElement>('.layer-find-options label')].find(label => label.textContent === '匹配大小写')!
  await typeQuery('top performance')
  expect(hits().length).toBeGreaterThan(0)
  await act(async () => matchCase.querySelector('input')!.click())
  expect(hits()).toEqual([])
  expect(document.querySelector('[role="status"]')!.textContent).toBe('没有匹配图层')
  const wholeWords = [...document.querySelectorAll<HTMLLabelElement>('.layer-find-options label')].find(label => label.textContent === '全词匹配')!
  await act(async () => matchCase.querySelector('input')!.click())
  await typeQuery('Perf')
  expect(hits().length).toBeGreaterThan(0)
  await act(async () => wholeWords.querySelector('input')!.click())
  expect(hits()).toEqual([])
  await typeQuery('Top')
  expect(hits().length).toBeGreaterThan(0)
  await key(input, 'Escape', { code: 'Escape' })
  expect(document.querySelector('.layer-find')).not.toBeNull()
  expect(document.querySelector('.layer-find-options')).toBeNull()
  await key(input, 'Escape', { code: 'Escape' })
  expect(document.querySelector('.layer-find')).toBeNull()
  expect(document.querySelector('[role="tree"]')).not.toBeNull()
  expect(document.activeElement).toBe(document.querySelector('[aria-label="搜索图层"]'))
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  expect(layerFindSnapshot()).toBe(0)
})

test('english labels use the native type names and sketch find stays on its own entry', async () => {
  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  await renderLayers()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Search layers"]')!.click())
  await typeQuery('Top Performance')
  expect(hits().map(hit => hit.querySelector('.layer-find-kind')!.textContent)).toEqual(['Group', 'Text'])
  await act(async () => document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  expect(button('This page').getAttribute('aria-pressed')).toBe('true')
  expect(button('All pages')).not.toBeUndefined()
  await act(async () => button('Settings').click())
  expect([...document.querySelectorAll('.layer-find-options label')].map(label => label.textContent)).toEqual(['Match case', 'Whole words', 'Regular expression'])
  await act(async () => { closeLayerFind() })
  await act(async () => { applyInterfaceLayout('sketch') })
  expect(document.querySelector('.layer-find')).toBeNull()
  expect(document.querySelector('.sketch-layer-search [aria-label="Search layers"]')).not.toBeNull()
  const related = document.querySelector<HTMLButtonElement>('[aria-keyshortcuts="Control+F"]')!
  // Sketch starts in focused mode (#6064). Begin the shortcut cycle unfiltered.
  expect(related.getAttribute('aria-pressed')).toBe('true')
  await act(async () => related.click())
  expect(related.getAttribute('aria-pressed')).toBe('false')
  const event = await key(window, 'f', { code: 'KeyF', ctrlKey: true })
  expect(event.defaultPrevented).toBe(true)
  expect(related.getAttribute('aria-pressed')).toBe('true')
  expect(layerFindSnapshot()).toBe(0)
  expect(document.querySelector('[role="tree"]')).not.toBeNull()
  expect(editor.canUndo).toBe(false)
})

test('canvas Mod+F opens find and text editing keeps the shortcut', async () => {
  const desktop = { version: 1, onCommand: () => () => {} }
  Object.assign(window, { coreDesktop: desktop })
  const before = editor.state.doc
  const version = editor.state.version
  await act(async () => { root.render(<><Canvas editor={editor} /><Layers editor={editor} showPages={false} /></>); for (let i = 0; i < 8; i++) await Promise.resolve() })
  const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
  canvas.focus()
  const chord = await key(canvas, 'f', { code: 'KeyF', metaKey: true })
  expect(chord.defaultPrevented).toBe(true)
  const input = document.querySelector<HTMLInputElement>('.layer-find input')!
  expect(document.activeElement).toBe(input)
  await typeQuery('Top Performance')
  expect(editor.state.selection).toEqual([ids().group.id])
  await act(async () => button('上一条').click())
  expect(editor.state.selection).toEqual([ids().pageText.id])
  await act(async () => button('下一条').click())
  expect(editor.state.selection.map(id => `${editor.state.doc.nodes[id]?.kind}:${editor.state.doc.nodes[id]?.name}`)).toEqual(['group:Top Performance'])
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  await key(input, 'Escape', { code: 'Escape' })
  expect(document.querySelector('.layer-find')).toBeNull()
  expect(document.activeElement).toBe(canvas)
  // #5120: Option+Command+F opens Find & Replace directly, then Escape returns to canvas.
  const replaceChord = await key(canvas, 'f', { code: 'KeyF', metaKey: true, altKey: true })
  expect(replaceChord.defaultPrevented).toBe(true)
  expect(layerFindSnapshot()).toBeGreaterThan(0)
  expect(document.querySelector('button[data-find-mode="replace"][aria-pressed="true"]')).not.toBeNull()
  await key(document.querySelector<HTMLInputElement>('.layer-find input')!, 'Escape', { code: 'Escape' })
  expect(layerFindSnapshot()).toBe(0)
  expect(document.activeElement).toBe(canvas)
  const held = await key(canvas, 'f', { code: 'KeyF', metaKey: true, altKey: true, shiftKey: true })
  expect(layerFindSnapshot()).toBe(0)
  expect(held.defaultPrevented).toBe(false)
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  await act(async () => { editor.select([ids().pageText.id]) })
  canvas.focus()
  await key(canvas, 'Enter', { code: 'Enter' })
  const text = document.querySelector<HTMLTextAreaElement>('[aria-label="画布文字编辑"]')
  expect(text).not.toBeNull()
  expect(document.activeElement).toBe(text)
  const duringEdit = await key(text!, 'f', { code: 'KeyF', metaKey: true })
  expect(duringEdit.defaultPrevented).toBe(false)
  expect(layerFindSnapshot()).toBe(0)
  expect(document.activeElement).toBe(text)
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  delete (window as { coreDesktop?: unknown }).coreDesktop
})

test('replace mode edits the selected text and replace-all covers the current results in one undo', async () => {
  await renderLayers()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click())
  const input = document.querySelector<HTMLInputElement>('.layer-find .layer-search input')!
  const icon = input.parentElement!.querySelector('svg')!
  expect(icon.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await typeQuery('Top Performance')
  await act(async () => document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!.click())
  expect(hits().map(hit => hit.dataset.findType)).toEqual(['text'])
  await act(async () => button('全部页面').click())
  expect(hits()).toHaveLength(2)
  const field = document.querySelector<HTMLInputElement>('[aria-label="替换为"]')!
  await act(async () => {
    field.focus()
    const tracker = (field as HTMLInputElement & { _valueTracker?: { setValue(value: string): void } })._valueTracker
    tracker?.setValue('')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Best')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'p', bubbles: true }))
  })
  expect(field.value).toBe('Best')
  const before = editor.state.doc
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-action="replace-all"]')!.click())
  expect(editor.state.doc.nodes[ids().pageText.id].text).toBe('Best')
  expect(editor.state.doc.nodes[ids().other.id].text).toBe('Best')
  expect(editor.state.doc.nodes[ids().group.id].name).toBe('Top Performance')
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('replace mode counts only editable results and disables replacing a locked selection', async () => {
  await renderLayers()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click())
  await typeQuery('Top Performance')
  await act(async () => document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!.click())
  await act(async () => button('全部页面').click())
  expect(hits()).toHaveLength(2)
  const replaceAll = () => document.querySelector<HTMLButtonElement>('[data-find-action="replace-all"]')!
  const replaceOne = () => document.querySelector<HTMLButtonElement>('[data-find-action="replace"]')!
  expect(replaceAll().disabled).toBe(false)
  const lockedId = ids().other.id
  await act(async () => { editor.update([lockedId], { locked: true }) })
  expect(replaceAll().disabled).toBe(false)
  const lockedRow = hits().find(hit => hit.dataset.findId === lockedId)!
  await act(async () => {
    lockedRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    lockedRow.click()
  })
  expect(editor.state.selection).toEqual([lockedId])
  expect(replaceOne().disabled).toBe(true)
  expect(document.querySelector('.layer-find-locked-notice')?.textContent).toContain('锁定')
  await act(async () => { editor.update([ids().pageText.id], { locked: true }) })
  expect(replaceAll().disabled).toBe(true)
  await act(async () => { editor.select([ids().group.id]) })
  expect(document.querySelector('.layer-find-locked-notice')?.textContent).toContain('所有匹配文字图层均已锁定')
})

test('single replace replaces the selected match, jumps to the next match, and keeps Replace enabled', async () => {
  await renderLayers()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click())
  await typeQuery('Top Performance')
  await act(async () => document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!.click())
  await act(async () => button('全部页面').click())
  expect(hits()).toHaveLength(2)
  expect(editor.state.selection).toEqual([ids().pageText.id])
  const field = document.querySelector<HTMLInputElement>('[aria-label="替换为"]')!
  await act(async () => {
    field.focus()
    const tracker = (field as HTMLInputElement & { _valueTracker?: { setValue(value: string): void } })._valueTracker
    tracker?.setValue('')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Best')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'p', bubbles: true }))
  })
  const replaceOne = () => document.querySelector<HTMLButtonElement>('[data-find-action="replace"]')!
  await act(async () => replaceOne().click())
  expect(editor.state.doc.nodes[ids().pageText.id].text).toBe('Best')
  expect(editor.state.doc.nodes[ids().pageText.id].name).toBe('Best')
  expect(editor.state.doc.nodes[ids().other.id].text).toBe('Top Performance')
  expect(editor.state.selection).toEqual([ids().other.id])
  expect(replaceOne().disabled).toBe(false)
  expect(document.querySelector('.layer-find-locked-notice')).toBeNull()

})

test('#4860 replace labels are distinct, whitespace queries are searchable, and single replace keeps the layer while matches remain', async () => {
  const doc = blank('Find replace fixes')
  const first = node('text'); first.name = 'First'; first.text = 'foo  bar foo'
  const second = node('text'); second.name = 'Second'; second.text = 'foo only'
  doc.nodes[first.id] = first; doc.nodes[second.id] = second; doc.pages[0].children = [first.id, second.id]
  editor.load(doc)
  await renderLayers()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click())
  const search = document.querySelector<HTMLInputElement>('.layer-search input')!
  await typeQuery('foo')
  await act(async () => document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!.click())
  expect(document.querySelectorAll('button').length).toBeGreaterThan(0)
  const replaceButtons = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(item => item.textContent === '替换')
  expect(replaceButtons).toHaveLength(1)
  expect(document.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!.textContent).toBe('查找替换')
  const field = document.querySelector<HTMLInputElement>('[aria-label="替换为"]')!
  await act(async () => {
    field.focus()
    const tracker = (field as HTMLInputElement & { _valueTracker?: { setValue(value: string): void } })._valueTracker
    tracker?.setValue('')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'baz')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'z', bubbles: true }))
  })
  const status = () => document.querySelector<HTMLElement>('.layer-find-nav:not([data-find-actions]) [role="status"]')!
  await typeQuery('  ')
  expect(status().textContent).not.toBe('输入图层名称或文字')
  await typeQuery('foo')
  await act(async () => { editor.select([first.id]) })
  const replaceOne = document.querySelector<HTMLButtonElement>('[data-find-action="replace"]')!
  expect(replaceOne.disabled).toBe(false)
  await act(async () => replaceOne.click())
  expect(editor.state.doc.nodes[first.id].text).toBe('baz  bar foo')
  expect(editor.state.selection).toEqual([first.id])
  await act(async () => replaceOne.click())
  expect(editor.state.doc.nodes[first.id].text).toBe('baz  bar baz')
  expect(editor.state.doc.nodes[second.id].text).toBe('foo only')
  expect(editor.state.selection).toEqual([second.id])
})

test('case-insensitive same-text replacement is a no-op, not a locked notice', async () => {
  await renderLayers()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click())
  await typeQuery('Top Performance')
  await act(async () => document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!.click())
  const field = document.querySelector<HTMLInputElement>('[aria-label="替换为"]')!
  await act(async () => {
    field.focus()
    const tracker = (field as HTMLInputElement & { _valueTracker?: { setValue(value: string): void } })._valueTracker
    tracker?.setValue('')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Top Performance')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'p', bubbles: true }))
  })
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-action="replace"]')!.click())
  expect(document.querySelector('.layer-find-locked-notice')).toBeNull()
  expect(editor.state.doc.nodes[ids().pageText.id].text).toBe('Top Performance')
})

test('a rejected grapheme batch reports its reason instead of a false "locked" notice', async () => {
  await renderLayers()
  await act(async () => { editor.update([ids().pageText.id], { text: '🇯X🇵' }) })
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click())
  await typeQuery('X')
  await act(async () => document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')!.click())
  expect(hits().map(hit => hit.dataset.findId)).toEqual([ids().pageText.id])
  const before = editor.state.doc
  const version = editor.state.version
  await act(async () => document.querySelector<HTMLButtonElement>('[data-find-action="replace-all"]')!.click())
  const notice = document.querySelector('.layer-find-locked-notice')?.textContent || ''
  expect(notice).toContain('字素')
  expect(notice).not.toContain('锁定')
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
})

test('Sketch reveal selection closes the active find panel and disables the inactive footer search', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  await renderLayers()
  const target = ids().frame
  await act(async () => { editor.select([target.id]) })
  await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click() })
  expect(document.querySelector('.layer-find')).not.toBeNull()
  const footer = document.querySelector<HTMLElement>('.sketch-layer-search')!
  expect(footer.getAttribute('aria-disabled')).toBe('true')
  const footerInput = footer.querySelector<HTMLInputElement>('input')!
  expect(footerInput.disabled).toBe(true)
  expect([...footer.querySelectorAll<HTMLButtonElement>('.sketch-layer-filter-pill')].every(button => button.disabled)).toBe(true)
  expect(footer.querySelector<HTMLElement>('summary')?.getAttribute('aria-disabled')).toBe('true')
  const findInput = document.querySelector<HTMLInputElement>('.layer-find input')!
  findInput.focus()
  const before = editor.state.doc
  const event = await key(findInput, 'J', { code: 'KeyJ', metaKey: true, shiftKey: true })
  expect(event.defaultPrevented).toBe(true)
  expect(document.querySelector('.layer-find')).toBeNull()
  expect(document.querySelector('[role="tree"]')).not.toBeNull()
  expect(footerInput.disabled).toBe(false)
  expect(document.querySelector(`[data-testid="layer-${target.id}"]`)).not.toBeNull()
  expect(editor.state.doc).toBe(before)
  expect(editor.state.selection).toEqual([target.id])
})

test('Option+L collapses an expanded frame without a document edit', async () => {
  await renderLayers()
  const frame = ids().frame
  await act(async () => document.querySelector<HTMLButtonElement>(`[aria-label="展开 ${frame.name}"]`)!.click())
  expect(document.querySelector(`[data-testid="layer-${ids().group.id}"]`)).not.toBeNull()
  const before = editor.state.doc
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', altKey: true, bubbles: true, cancelable: true }))
  })
  expect(document.querySelector(`[data-testid="layer-${ids().group.id}"]`)).toBeNull()
  expect(document.querySelector(`[data-testid="layer-${frame.id}"]`)).not.toBeNull()
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test.each(['figma', 'sketch'] as const)('%s page name dialog selects the original and renames only the requested page', async uiMode => {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  await act(async () => root.render(<Layers editor={editor} railNavigation />))
  const row = (index: number) => document.querySelectorAll<HTMLElement>('.page-row')[index]
  const input = () => document.querySelector<HTMLInputElement>('form[aria-label="重命名页面"] input')!
  const before = editor.authoredDocument
  const current = editor.state.page
  await act(async () => { row(0).querySelector('button.page')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
  expect(document.activeElement).toBe(input())
  expect(input().value).toBe(before.pages[0].name)
  expect([input().selectionStart, input().selectionEnd]).toEqual([0, input().value.length])
  await key(input(), 'Escape')
  expect(input()).toBeNull()
  expect(editor.authoredDocument).toBe(before)
  await act(async () => { row(1).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })) })
  await act(async () => button('重命名页面').click())
  expect(document.querySelector('.page-menu')).toBeNull()
  expect(input().value).toBe(before.pages[1].name)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'New name')
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(input().value).toBe('New name')
  await act(async () => { input().form!.requestSubmit() })
  expect(input()).toBeNull()
  expect(editor.state.page).toBe(current)
  expect(editor.state.doc.pages[0].name).toBe(before.pages[0].name)
  expect(editor.state.doc.pages[1].name).toBe('New name')
  await act(async () => { editor.undo() })
  expect(editor.authoredDocument).toEqual(before)
  await act(async () => { editor.redo() })
  expect(editor.state.doc.pages[1].name).toBe('New name')
})

test('Windows Design search toggles advanced options without losing the query and closes back to layers', async () => {
  Object.defineProperty(dom.window, 'coreDesktop', { value: { version: 1, platform: 'win32' } })
  await renderLayers()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="搜索图层"]')!.click())
  const input = document.querySelector<HTMLInputElement>('.windows-find-bar input')!
  expect(document.activeElement).toBe(input)
  await typeQuery('Top Performance')
  const [options, close] = document.querySelectorAll<HTMLButtonElement>('.windows-find-bar button')
  expect(document.querySelector('.layer-find-toolbar')).toBeNull()
  await act(async () => options.click())
  expect(options.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('[data-find-mode="replace"]')).not.toBeNull()
  await act(async () => options.click())
  expect(input.value).toBe('Top Performance')
  expect(hits()).toHaveLength(2)
  await act(async () => close.click())
  expect(document.querySelector('.layer-find')).toBeNull()
  expect(document.querySelector('[role="tree"]')).not.toBeNull()
})
