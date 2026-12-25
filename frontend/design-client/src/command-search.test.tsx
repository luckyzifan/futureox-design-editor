// Real Editor/WASM admission and a jsdom command bar. Not a Mac, Electron, or native Sketch run.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CommandSearch } from './CommandSearch'
import { commandSearchEntries, commandSearchGroupLabel, commandSearchText, commandTitleForShortcuts, filterCommandSearch, quickInsertEntries, runCommandSearch } from './command-search'
import { recordCommandSearchUse, resetCommandSearchRecent } from './command-recent'
import { closeCommandSearch, commandSearchSnapshot, requestCommandSearch } from './command-search-session'
import { canvasMenuItems, sketchCommandLabel } from './canvas-menu-model'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { AGENT_TARGET_EVENT } from './design-ai/target-event'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { registerPendingEdit } from './pending-edits'
import { shortcutPreference } from './shortcut-preference'
import type { ShortcutContext } from './shortcut-profiles'

const editors: Editor[] = []
let dom: JSDOM, root: Root, mount: HTMLDivElement, canvas: HTMLElement
const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'FocusEvent', 'MouseEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  localStorage.clear()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  shortcutPreference.set('sketch-like')
  closeCommandSearch()
  resetCommandSearchRecent()
  mount = document.createElement('div')
  canvas = document.createElement('div')
  canvas.tabIndex = 0
  canvas.dataset.testid = 'canvas'
  document.body.append(mount, canvas)
  canvas.focus()
  root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  closeCommandSearch()
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  resetCommandSearchRecent()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function editorWith(ids: ReturnType<typeof node>[]) {
  const doc = blank('Command search')
  for (const shape of ids) doc.nodes[shape.id] = shape
  doc.pages[0].children = ids.map(shape => shape.id)
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function press(target: EventTarget, key: string, init: KeyboardEventInit & { keyCode?: number } = {}) {
  const event = new dom.window.KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...init })
  if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  target.dispatchEvent(event)
  return event
}
async function openSearch() {
  await act(async () => {
    root.render(<CommandSearch editor={editors.at(-1)!} />)
    requestCommandSearch(canvas)
  })
  return document.querySelector<HTMLInputElement>('[role="combobox"]')!
}
async function flush() {
  await act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve() })
}
async function setQuery(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}
const option = (id: string) => document.querySelector<HTMLButtonElement>(`[data-command="${id}"]`)!

test.each(['figma', 'sketch'] as const)('%s command search runs each rotation around the selection and undoes it', async mode => {
  const locale = mode === 'figma' ? 'en' : 'zh-CN'
  interfacePreference.set({ uiMode: mode, locale })
  shortcutPreference.set(mode === 'figma' ? 'figma-like' : 'sketch-like')
  const shape = node('rectangle', 20, 30, 80, 40)
  const editor = editorWith([shape])
  editor.select([shape.id])
  const before = editor.state.doc
  for (const [id, english, chinese, basis] of [
    ['rotate-180', 'Rotate 180°', '旋转 180°', [-1, 0, 0, -1]],
    ['rotate-90-left', 'Rotate 90° left', '向左旋转 90°', [0, -1, 1, 0]],
    ['rotate-90-right', 'Rotate 90° right', '向右旋转 90°', [0, 1, -1, 0]],
  ] as const) {
    const input = await openSearch()
    await setQuery(input, locale === 'en' ? english : chinese)
    expect(option(id)).not.toBeNull()
    await act(async () => { press(input, 'Enter') })
    await flush()
    expect(editor.state.doc.nodes[shape.id].transform.slice(0, 4)).toEqual(basis)
    expect(editor.canUndo).toBe(true)
    await act(async () => { editor.undo() })
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
  }
})

test('only the Sketch command bar offers Ignore Underlying Mask for an editable layer', async () => {
  const shape = node('rectangle')
  const editor = editorWith([shape])
  expect(commandSearchEntries(editor, figma, 'en').some(row => row.id === 'ignore-underlying-mask')).toBe(false)
  const input = await openSearch()
  await setQuery(input, '忽略底层蒙版')
  expect(option('ignore-underlying-mask').getAttribute('aria-disabled')).toBe('true')
  await act(async () => { editor.select([shape.id]) })
  const before = editor.state.doc
  await act(async () => { press(input, 'Enter') })
  await flush()
  expect(editor.state.doc.nodes[shape.id].maskChain).toBe('break')
  await act(async () => { editor.undo() })
  expect(editor.state.doc).toEqual(before)
})

test('Shift+I searches insertable components and uses the existing instance transaction', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  shortcutPreference.set('figma-like')
  const shape = node('rectangle')
  const editor = editorWith([shape])
  editor.select([shape.id])
  const component = editor.createComponent()
  editor.change('Name component', draft => { draft.nodes[component].name = 'Billing card' })
  const before = editor.state.doc
  const entry = quickInsertEntries(editor, 'en')[0]
  await act(async () => {
    root.render(<CommandSearch editor={editor} />)
    expect(await dispatchEditorShortcut(editor, press(canvas, 'I', { shiftKey: true }), figma)).toBe(true)
  })
  const input = document.querySelector<HTMLInputElement>('[role=combobox]')!
  await setQuery(input, 'billing')
  expect(input.getAttribute('aria-label')).toBe('Search components')
  expect(option(entry.id).textContent).toContain('Billing card')
  expect(option('copy')).toBeNull()
  await act(async () => { press(input, 'Enter') })
  await flush()
  expect(editor.state.doc.nodes[editor.state.selection[0]].instance?.componentId).toBe(component)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('entries reuse menu admission, names, aliases and profile shortcuts without a second operation model', () => {
  const a = node('rectangle', 10, 20, 30, 40), b = node('rectangle', 80, 90, 30, 40)
  const editor = editorWith([a, b])
  editor.select([a.id, b.id])
  for (const [context, locale] of [[sketch, 'zh-CN'], [figma, 'en']] as const) {
    interfacePreference.set({ locale })
    const entries = commandSearchEntries(editor, context, locale)
    expect(entries.length).toBeGreaterThan(40)
    expect(new Set(entries.map(entry => entry.id)).size).toBe(entries.length)
    for (const item of canvasMenuItems(editor, context)) {
      const entry = entries.find(candidate => candidate.id === item.command)
      if (!entry && context.uiMode === 'sketch' &&
          ['copy-fills','copy-strokes','copy-effects','zoom-next-frame','zoom-previous-frame','convert-section'].includes(item.command)) continue
      expect(entry?.label, item.command).toBe(context.uiMode === 'sketch' ? sketchCommandLabel(item.command, locale) ?? item.label : item.label)
      if (item.command === 'paste-here') {
        expect(entry?.disabled).toBe(true)
        expect(entry?.reason).toBe(locale === 'en' ? 'Paste here needs a point on the canvas' : '粘贴位置无效')
      } else {
        expect(entry?.disabled, item.command).toBe(!!item.disabled)
      }
      if (entry?.disabled) expect(entry.reason, item.command).toBeTruthy()
      expect(entry?.reason).not.toBe(commandSearchText[locale].unavailable)
    }
    const slice = entries.find(entry => entry.id === 'set-tool-slice')!
    expect(slice.shortcut).toBe(context.profile === 'figma-like' ? '⌃⇧S' : 'E')
    expect(slice.aliases.join(' ')).toMatch(locale === 'en' ? /切片/ : /Slice/)
  }
  interfacePreference.set({ locale: 'zh-CN' })
  const entries = commandSearchEntries(editor, sketch, 'zh-CN')
  expect(filterCommandSearch(entries, 'group').map(entry => entry.id)[0]).toBe('group')
  expect(filterCommandSearch(entries, '编组').some(entry => entry.id === 'group')).toBe(true)
  expect(filterCommandSearch(entries, 'slice').some(entry => entry.id === 'set-tool-slice')).toBe(true)
  expect(filterCommandSearch(entries, '⌘G').some(entry => entry.id === 'group')).toBe(true)
  expect(filterCommandSearch(entries, 'no-such-command')).toEqual([])
  expect(JSON.stringify(editor.state.doc)).not.toContain('group')
  expect(editor.canUndo).toBe(false)
})

test('every generated command group has a localized filter label in both layouts and languages', () => {
  const shape = node('rectangle', 10, 20, 30, 40)
  const editor = editorWith([shape])
  editor.select([shape.id])
  for (const [context, locale] of [[figma, 'zh-CN'], [figma, 'en'], [sketch, 'zh-CN'], [sketch, 'en']] as const) {
    for (const entry of commandSearchEntries(editor, context, locale)) {
      expect(commandSearchGroupLabel(entry.group, locale), `${context.uiMode} ${locale} ${entry.group}`)
        .not.toBe(entry.group)
    }
  }
  expect(commandSearchGroupLabel('edit', 'zh-CN')).toBe('编辑')
  expect(commandSearchGroupLabel('edit', 'en')).toBe('Edit')
})

test.each(['figma', 'sketch'] as const)('%s edit filter shows its localized label and selected state', async mode => {
  interfacePreference.set({ uiMode: mode, locale: 'zh-CN' })
  shortcutPreference.set(mode === 'figma' ? 'figma-like' : 'sketch-like')
  const shape = node('rectangle', 10, 20, 30, 40)
  const editor = editorWith([shape])
  editor.select([shape.id])
  const input = await openSearch()
  const filter = document.querySelector<HTMLButtonElement>('.command-search-filter')!
  expect(filter.textContent).toBe('筛选')
  await act(async () => filter.click())
  const edit = [...document.querySelectorAll<HTMLButtonElement>('.command-search-filter-menu button')]
    .find(button => button.textContent === '编辑')!
  expect(edit).not.toBeUndefined()
  await act(async () => edit.click())
  expect(filter.textContent).toBe('编辑')
  expect(option('place-image').textContent).toContain('置入图片')
  expect(filter.textContent).not.toBe('edit')
  await act(async () => filter.click())
  const all = [...document.querySelectorAll<HTMLButtonElement>('.command-search-filter-menu button')]
    .find(button => button.textContent === '全部命令')!
  expect(all).not.toBeUndefined()
  await act(async () => all.click())
  expect(filter.textContent).toBe('筛选')
  expect(input.getAttribute('aria-label')).toBe('搜索命令')
})

test('locked and empty commands show why they are disabled and do not edit', async () => {
  const shape = node('rectangle', 10, 20, 30, 40)
  shape.locked = true
  const editor = editorWith([shape])
  editor.select([shape.id])
  const before = editor.state.doc
  const input = await openSearch()
  await setQuery(input, '锁定图层')
  const lock = option('lock-selection')
  expect(lock.getAttribute('aria-disabled')).toBe('true')
  expect(lock.textContent).toContain('选中的图层已经锁定')
  await act(async () => { press(input, 'Enter') })
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => { editor.select([]) })
  await setQuery(input, '编组')
  expect(option('group').textContent).toContain('没有选中图层')
  await act(async () => { press(input, 'Enter') })
  expect(editor.state.doc).toBe(before)
})

test('arrow keys, enter, escape, focus return and IME guards keep search out of history', async () => {
  const a = node('rectangle', 10, 20, 40, 50), b = node('rectangle', 90, 30, 40, 50)
  const editor = editorWith([a, b])
  editor.select([a.id, b.id])
  const before = editor.state.doc
  const version = editor.state.version
  const change = vi.spyOn(editor, 'change')
  const input = await openSearch()
  expect(document.activeElement).toBe(input)
  expect(input.placeholder).toBe('搜索命令…')
  await setQuery(input, 'command-search-token')
  expect(document.querySelector('[role="status"]')?.textContent).toBe('没有匹配的命令')
  expect(change).not.toHaveBeenCalled()
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  await setQuery(input, 'group')
  expect(option('group').getAttribute('aria-selected')).toBe('true')
  await act(async () => { press(input, 'ArrowDown') })
  expect(option('group').getAttribute('aria-selected')).toBe('false')
  await act(async () => { press(input, 'ArrowUp') })
  expect(option('group').getAttribute('aria-selected')).toBe('true')
  const composing = press(input, 'Enter', { isComposing: true, keyCode: 229 })
  expect(composing.defaultPrevented).toBe(false)
  expect(editor.state.doc).toBe(before)
  await act(async () => { press(input, 's') })
  expect(editor.state.tool).toBe('select')
  expect(editor.state.doc).toBe(before)
  await setQuery(input, '编组')
  expect(option('group').getAttribute('aria-disabled')).toBeNull()
  expect(option('group').getAttribute('aria-selected')).toBe('true')
  await act(async () => { press(input, 'Enter') })
  await flush()
  expect(Object.values(editor.state.doc.nodes).some(item => item.kind === 'group')).toBe(true)
  expect(editor.state.doc.nodes[editor.state.selection[0]].kind).toBe('group')
  expect(editor.canUndo).toBe(true)
  expect(JSON.stringify(editor.state.doc)).not.toContain('command-search-token')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
  await act(async () => { requestCommandSearch(canvas) })
  const reopened = document.querySelector<HTMLInputElement>('[role="combobox"]')!
  expect(reopened.value).toBe('')
  await act(async () => { press(reopened, 'Escape') })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(canvas)
  expect(editor.state.doc).toEqual(before)
})

test('pending-draft admission blocks the shared command and alignment still uses the existing route', async () => {
  const a = node('rectangle', 10, 20, 40, 50), b = node('rectangle', 80, 20, 30, 50)
  const editor = editorWith([a, b])
  editor.select([a.id, b.id])
  const before = editor.state.doc
  const release = registerPendingEdit(editor, { dirty: () => true, commit: () => false })
  const input = await openSearch()
  await setQuery(input, '编组')
  await act(async () => { press(input, 'Enter') })
  await flush()
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  release()
  const entries = commandSearchEntries(editor, sketch, 'zh-CN')
  const align = filterCommandSearch(entries, '左对齐').find(entry => entry.id === 'align-x-start')!
  expect(align.disabled).toBe(false)
  await runCommandSearch(editor, align, sketch)
  expect(editor.state.doc.nodes[a.id].transform[4]).toBe(10)
  expect(editor.state.doc.nodes[b.id].transform[4]).toBe(10)
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('sketch chords open search from the shortcut channel; figma Ctrl+Shift+S selects slice and S selects sticky', async () => {
  const shape = node('rectangle', 10, 20, 30, 40)
  const editor = editorWith([shape])
  const before = editor.state.doc
  const listener = (event: KeyboardEvent) => { void dispatchEditorShortcut(editor, event, sketch) }
  window.addEventListener('keydown', listener)
  await act(async () => { root.render(<CommandSearch editor={editor} />) })
  await act(async () => { press(canvas, 'k', { metaKey: true }) })
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.activeElement?.getAttribute('aria-label')).toBe('搜索命令')
  expect(editor.state.doc).toBe(before)
  expect(editor.state.tool).toBe('select')
  await act(async () => { press(document.activeElement!, 's') })
  expect(editor.state.tool).toBe('select')
  expect(editor.state.doc).toBe(before)
  window.removeEventListener('keydown', listener)
  closeCommandSearch()
  await act(async () => {})
  await dispatchEditorShortcut(editor, { key: 's', code: 'KeyS', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, repeat: false, isComposing: false, defaultPrevented: false, target: canvas, preventDefault() {} }, figma)
  expect(editor.state.tool).toBe('slice')
  await dispatchEditorShortcut(editor, { key: 's', code: 'KeyS', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false, target: canvas, preventDefault() {} }, figma)
  expect(editor.state.tool).toBe('sticky')
  expect(editor.state.doc).toBe(before)
  expect(commandSearchSnapshot()).toBe(0)
})


test('catalog follows the layout, and results from the other layout cannot execute after a switch', async () => {
  const frame = node('frame'), another = node('frame', 400, 0)
  const editor = editorWith([frame, another])
  editor.select([frame.id])
  const before = editor.authoredDocument, view = editor.state.view
  const figmaRows = commandSearchEntries(editor, { ...figma, profile: 'sketch-like' }, 'zh-CN')
  const sketchRows = commandSearchEntries(editor, { ...sketch, profile: 'figma-like' }, 'zh-CN')
  for (const id of ['eraser-or-prototype', 'convert-section', 'copy-fills', 'set-tool-sticky']) {
    expect(figmaRows.some(item => item.id === id), id).toBe(true)
    expect(sketchRows.some(item => item.id === id), id).toBe(false)
  }
  for (const id of ['zoom-next-frame', 'zoom-previous-frame']) {
    expect(figmaRows.some(item => item.id === id), id).toBe(true)
    expect(sketchRows.some(item => item.id === id), id).toBe(true)
  }
  for (const id of ['make-grid', 'fit-pixel-bounds', 'set-tool-graphic', 'set-tool-hotspot']) {
    expect(sketchRows.some(item => item.id === id), id).toBe(true)
    expect(figmaRows.some(item => item.id === id), id).toBe(false)
  }
  expect(sketchRows.find(item => item.id === 'frame-selection')?.label).toBe('编组画框')
  for (const id of ['eraser-or-prototype', 'convert-section', 'set-tool-sticky'])
    await runCommandSearch(editor, figmaRows.find(item => item.id === id)!, figma)
  expect(editor.state.tool).toBe('select')
  expect(editor.authoredDocument).toBe(before)
  expect(editor.state.view).toEqual(view)
  interfacePreference.set({ uiMode: 'figma' })
  await runCommandSearch(editor, sketchRows.find(item => item.id === 'set-tool-graphic')!, sketch)
  expect(editor.state.tool).toBe('select')
  expect(editor.canUndo).toBe(false)
})

test('recently run commands lead the empty query without changing the catalog', async () => {
  const shape = node('rectangle', 10, 20, 30, 40)
  const editor = editorWith([shape])
  editor.select([shape.id])
  const entries = commandSearchEntries(editor, sketch, 'zh-CN')
  recordCommandSearchUse('duplicate')
  expect(filterCommandSearch(entries, '')[0].id).toBe('duplicate')
  recordCommandSearchUse('group')
  expect(filterCommandSearch(entries, '').slice(0, 2).map(entry => entry.id)).toEqual(['group', 'duplicate'])
  expect(entries[0].id).not.toBe('group')
  // A recently run but currently disabled command must not jump ahead of
  // runnable rows on an empty query.
  recordCommandSearchUse('undo')
  expect(filterCommandSearch(entries, '').slice(0, 2).map(entry => entry.id)).toEqual(['group', 'duplicate'])
  expect(filterCommandSearch(entries, '').findIndex(entry => entry.id === 'undo')).toBeGreaterThan(1)
  expect(editor.canUndo).toBe(false)
})

test('⌘F filter menu, ⌘↑ parent group and ⌥⌘↑ all commands stay inside the command bar', async () => {
  const shape = node('rectangle', 10, 20, 30, 40)
  const editor = editorWith([shape])
  const input = await openSearch()
  const filterMenu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="命令分组"]')
  await act(async () => { press(input, 'f', { metaKey: true }) })
  expect(filterMenu()).not.toBeNull()
  expect(filterMenu()!.textContent).toContain('全部命令')
  expect(filterMenu()!.textContent).toContain('路径')
  await act(async () => { [...filterMenu()!.querySelectorAll('button')].find(item => item.textContent === '路径')!.click() })
  await flush()
  expect(filterMenu()).toBeNull()
  expect(option('close-path')).not.toBeNull()
  expect(option('group')).toBeNull()
  await act(async () => { press(input, 'ArrowUp', { metaKey: true }) })
  await flush()
  expect(document.querySelector('[data-command]:not([data-command="close-path"])')).not.toBeNull()
  expect(document.querySelector('.command-search-option[aria-selected="true"]')).not.toBeNull()
  await act(async () => { press(input, 'f', { metaKey: true }) })
  await act(async () => { press(input, 'Escape') })
  expect(filterMenu()).toBeNull()
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => { press(input, 'ArrowUp', { metaKey: true, altKey: true }) })
  expect(document.querySelector('.command-search-option[aria-selected="true"]')).not.toBeNull()
  await act(async () => { press(input, 'Escape') })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

test('Enter on a focused filter group leaves the current document action idle', async () => {
  const shape = node('rectangle', 10, 20, 30, 40)
  const editor = editorWith([shape])
  editor.select([shape.id])
  const input = await openSearch()
  await setQuery(input, '删除')
  expect(input.getAttribute('aria-activedescendant')).toBe(option('delete').id)
  await act(async () => { press(input, 'f', { metaKey: true }) })
  const group = document.activeElement as HTMLButtonElement
  expect(group.getAttribute('role')).toBe('menuitemradio')
  let enter!: KeyboardEvent
  await act(async () => { enter = press(group, 'Enter') })
  expect(enter.defaultPrevented).toBe(false)
  expect(commandSearchSnapshot()).toBeGreaterThan(0)
  expect(editor.state.doc.nodes[shape.id]).toBeDefined()
  expect(editor.canUndo).toBe(false)
})

test('closing the command filter with ⌘F restores input focus', async () => {
  editorWith([])
  const input = await openSearch()
  await act(async () => { press(input, 'f', { metaKey: true }) })
  expect(document.activeElement?.getAttribute('role')).toBe('menuitemradio')
  await act(async () => { press(document.activeElement!, 'f', { metaKey: true }) })
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(document.activeElement).toBe(input)
})

test('native Prototype menu commands use their Sketch labels and admission reasons', () => {
  const frame = node('frame', 0, 0, 320, 640), button = node('rectangle', 20, 30, 80, 40)
  const editor = editorWith([frame, button])
  const row = (id: string, locale: 'zh-CN' | 'en' = 'zh-CN') =>
    commandSearchEntries(editor, sketch, locale).find(entry => entry.id === id)!
  editor.select([button.id])
  expect(row('set-prototype-start').label).toBe('将画框设为起点')
  expect(row('set-prototype-start').disabled).toBe(true)
  expect(row('set-prototype-start').reason).toBe('请选择一个未锁定的画框')
  expect(row('convert-to-hotspot').disabled).toBe(false)
  expect(row('remove-prototype-links').disabled).toBe(true)
  expect(row('remove-prototype-links').reason).toBe('所选图层及其子层没有原型交互')
  editor.select([frame.id])
  expect(row('set-prototype-start').disabled).toBe(false)
  expect(row('convert-to-hotspot').disabled).toBe(true)
  expect(row('set-prototype-start', 'en').label).toBe('Use Frame as Start Point')
  expect(row('convert-to-hotspot', 'en').label).toBe('Convert to Hotspot Layer')
  expect(row('remove-prototype-links', 'en').label).toBe('Remove All Interactions')
})

test('AI selection actions are discoverable from ⌘K and image actions stay fail-closed', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const frame = node('frame', 0, 0, 320, 200)
  const title = node('text', 12, 12, 160, 24)
  title.name = '标题'
  title.text = 'Hello'
  frame.children = [title.id]
  const editor = editorWith([frame, title])
  editor.select([frame.id, title.id])

  const entries = commandSearchEntries(editor, figma, 'zh-CN')
  const ids = entries.map(entry => entry.id)
  for (const id of ['ai-open-assistant', 'ai-rename-layers', 'ai-rewrite-text', 'ai-shorten-text',
    'ai-translate-text', 'ai-make-prototype', 'ai-image-make-image', 'ai-image-remove-background', 'ai-image-boost-resolution'])
    expect(ids).toContain(id)

  // Figma 126 Actions parity: 'AI', 'rewrite this' and 'remove background' all hit rows.
  expect(filterCommandSearch(entries, 'AI').map(entry => entry.id)).toContain('ai-rename-layers')
  expect(filterCommandSearch(entries, 'rewrite this').map(entry => entry.id)).toContain('ai-rewrite-text')
  expect(filterCommandSearch(entries, 'remove background').map(entry => entry.id)).toContain('ai-image-remove-background')
  expect(filterCommandSearch(entries, 'make image').map(entry => entry.id)).toContain('ai-image-make-image')

  // Make/Edit image only needs the desktop bridge; it opens the generator panel.
  const makeImageEntry = entries.find(entry => entry.id === 'ai-image-make-image')!
  expect(makeImageEntry.reason || '').toContain('桌面版')

  // Image actions fail closed until a single embedded image fill is selected.
  const imageEntry = entries.find(entry => entry.id === 'ai-image-remove-background')!
  expect(imageEntry.disabled).toBe(true)
  expect(imageEntry.reason).toContain('图片填充')

  editor.select([frame.id])
  const frameEntries = commandSearchEntries(editor, figma, 'zh-CN')
  expect(frameEntries.find(entry => entry.id === 'ai-rewrite-text')?.disabled).toBe(true)
  expect(frameEntries.find(entry => entry.id === 'ai-rename-layers')?.disabled).toBe(false)
  expect(frameEntries.find(entry => entry.id === 'ai-make-prototype')?.disabled).toBe(false)

  // Dispatching a selection action hands a scoped prompt to the assistant gateway.
  editor.select([frame.id, title.id])
  vi.stubGlobal('CustomEvent', dom.window.CustomEvent)
  const received: Array<Record<string, unknown>> = []
  const listener = (event: Event) => received.push((event as CustomEvent).detail)
  window.addEventListener(AGENT_TARGET_EVENT, listener)
  try {
    await runCommandSearch(editor, commandSearchEntries(editor, figma, 'zh-CN').find(entry => entry.id === 'ai-rename-layers')!, figma)
  } finally {
    window.removeEventListener(AGENT_TARGET_EVENT, listener)
  }
  expect(received).toHaveLength(1)
  expect(received[0].pageId).toBe(editor.state.page)
  expect(received[0].send).toBe(true)
  expect(String(received[0].prompt)).toContain('重命名')
  expect(String(received[0].prompt)).toContain('标题')
})

test('search follows renamed rows, modified aliases and updated shortcuts', () => {
  const row = { id: 'mutable', label: 'Orchid', aliases: ['Brown'], shortcut: 'Cmd+3', order: 0,
    group: 'test', disabled: false, action: { kind: 'find-color' as const } }
  expect(filterCommandSearch([row], 'Orchid')).toEqual([row])
  row.label = 'Paris'
  expect(filterCommandSearch([row], 'Orchid')).toEqual([])
  row.aliases[0] = 'Velocity'
  expect(filterCommandSearch([row], 'Velocity')).toEqual([row])
  expect(filterCommandSearch([row], 'Brown')).toEqual([])
  row.shortcut = 'Cmd+4'
  expect(filterCommandSearch([row], 'Cmd+4')).toEqual([row])
  expect(filterCommandSearch([row], 'Cmd+3')).toEqual([])
})

test('#4819 runnable alignment commands precede same-name disabled text commands', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  const a = node('rectangle', 10, 20, 40, 30), b = node('rectangle', 80, 20, 40, 30)
  const editor = editorWith([a, b])
  editor.select([a.id, b.id])
  const hits = filterCommandSearch(commandSearchEntries(editor, sketch, 'zh-CN'), '对齐')
  const enabledAlign = hits.findIndex(entry => entry.id === 'align-x-start')
  const disabledText = hits.findIndex(entry => entry.id === 'text-align-left' && entry.disabled)
  expect(enabledAlign).toBeGreaterThanOrEqual(0)
  expect(disabledText).toBeGreaterThan(enabledAlign)
})

test('#4825 Sketch pinyin, multi-word ranking, shadow dedupe and component/symbol search', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  const shape = node('rectangle', 10, 20, 40, 30)
  const editor = editorWith([shape])
  editor.select([shape.id])
  const entries = commandSearchEntries(editor, sketch, 'zh-CN')
  expect(filterCommandSearch(entries, 'juxing').some(entry => entry.id === 'set-tool-rectangle')).toBe(true)
  expect(filterCommandSearch(entries, 'duiqi').some(entry => entry.id === 'align-x-start')).toBe(true)
  expect(entries.some(entry => entry.id === 'effect-add-drop-shadow')).toBe(false)
  const shadowHits = filterCommandSearch(entries, '阴影')
  expect(shadowHits.some(entry => entry.id === 'style-add-shadow')).toBe(true)
  expect(shadowHits.some(entry => entry.id === 'effect-add-drop-shadow')).toBe(false)
  // Multi-word token matches must not be demoted behind fuzzy-only matches.
  const rows = [
    { id: 'fuzzy', label: 'Alphabet Soup', aliases: [], order: 0, group: 'test', disabled: false, action: { kind: 'find-color' as const } },
    { id: 'tokens', label: 'Alpha Middle Beta', aliases: [], order: 1, group: 'test', disabled: false, action: { kind: 'find-color' as const } },
  ]
  expect(filterCommandSearch(rows, 'alpha beta').map(entry => entry.id)[0]).toBe('tokens')
  const emptyShadow = filterCommandSearch(commandSearchEntries(editorWith([]), sketch, 'zh-CN'), '阴影')
    .find(entry => entry.id === 'style-add-shadow')
  expect(emptyShadow?.disabled).toBe(true)

  const component = editor.createComponent()
  editor.change('Name component', draft => { draft.nodes[component].name = '按钮' })
  const withComponents = commandSearchEntries(editor, sketch, 'zh-CN')
  const componentEntry = withComponents.find(entry => entry.id === `insert-${component}`)!
  expect(componentEntry).toBeTruthy()
  expect(componentEntry.group).toBe('component')
  expect(filterCommandSearch(withComponents, 'anniu').some(entry => entry.id === `insert-${component}`)).toBe(true)
  const before = editor.authoredDocument
  await runCommandSearch(editor, componentEntry, sketch)
  expect(editor.state.doc.nodes[editor.state.selection[0]]?.instance?.componentId).toBe(component)
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('#4825 Sketch empty query skips disabled focus, virtualizes long lists and ignores stationary hover', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  const editor = editorWith([])
  const input = await openSearch()
  const all = commandSearchEntries(editor, sketch, 'zh-CN')
  const options = [...document.querySelectorAll<HTMLButtonElement>('.command-search-option')]
  expect(options.length).toBeGreaterThan(0)
  expect(options.length).toBeLessThan(all.length / 2)
  expect(options[0].getAttribute('aria-disabled')).toBeNull()
  const selected = () => document.querySelector<HTMLButtonElement>('.command-search-option[aria-selected="true"]')!
  expect(selected()).toBe(options[0])
  await act(async () => { press(input, 'ArrowDown') })
  expect(selected()).toBe(options[1])
  const first = options[0], second = options[1]
  // A synthetic mousemove from layout scrolling reports zero movement and must
  // not steal the keyboard-selected row.
  await act(async () => { first.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, clientX: 20, clientY: 20 })) })
  expect(selected()).toBe(second)
  await act(async () => { first.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, clientX: 30, clientY: 20 })) })
  expect(selected()).toBe(first)
})

test('#4752 executable commands outrank disabled matches and Enter runs Add Stack Layout for 层叠', async () => {
  const rows = [
    { id: 'disabled-stack', label: '层叠交叉轴：拉伸', aliases: [], order: 0, group: 'layout', disabled: true, action: { kind: 'find-color' as const } },
    { id: 'enabled-stack', label: '添加层叠布局', aliases: [], order: 1, group: 'layout', disabled: false, action: { kind: 'find-color' as const } },
  ]
  expect(filterCommandSearch(rows, '层叠').map(entry => entry.id)).toEqual(['enabled-stack', 'disabled-stack'])

  const shape = node('rectangle', 10, 20, 40, 30)
  const editor = editorWith([shape])
  editor.select([shape.id])
  const input = await openSearch()
  await setQuery(input, '层叠')
  const first = document.querySelector<HTMLButtonElement>('[data-command]')
  expect(first?.dataset.command).toBe('auto-layout')
  expect(option('auto-layout').getAttribute('aria-disabled')).toBeNull()
  await act(async () => { press(input, 'Enter') })
  await flush()
  expect(editor.state.doc.nodes[shape.id].layout?.mode).not.toBe('none')
})

test('indexed command lookups keep first duplicate tool presentation and shortcut bindings', () => {
  const editor = editorWith([])
  const entries = commandSearchEntries(editor, figma, 'en')
  // localizedToolCommands contains a FigJam variant of the same id; the indexed
  // lookup must keep the first row exactly as the previous linear find did.
  expect(entries.find(entry => entry.id === 'set-tool-default')?.aliases).toEqual(['移动'])
  expect(commandTitleForShortcuts('undo', 'en')).toBe('Undo')
  expect(commandTitleForShortcuts('rename', 'zh-CN')).toBe('重命名')
  expect(commandTitleForShortcuts('not-a-command', 'en')).toBeUndefined()
  const undo = entries.find(entry => entry.id === 'undo')!
  expect(commandTitleForShortcuts('undo', 'en')).toBe(undo.label)
  expect(undo.combo).toBe('Mod+Z')
})

test('Sketch Command Bar supports ⌘↓ filter, ⌥⌃⌘↑ all rows, ⌘P preserve size and ⇧⌘H hide nested', async () => {
  const editor = editorWith([node('rectangle', 0, 0, 40, 40)])
  const input = await openSearch()
  expect(input).not.toBeNull()
  // Commands mode owns the group filter menu (#6551 keeps it out of insert/components mode).
  await act(async () => { press(input, 'ArrowDown', { metaKey: true }) })
  expect(document.querySelector('.command-search-filter-menu')).not.toBeNull()
  await act(async () => { press(input, 'ArrowUp', { metaKey: true, ctrlKey: true, altKey: true }) })
  expect(document.querySelector('.command-search-filter-menu')).toBeNull()
  await act(async () => {
    closeCommandSearch()
    root.render(<CommandSearch editor={editor} />)
    requestCommandSearch(canvas, 'components')
  })
  const field = document.querySelector<HTMLInputElement>('[role="combobox"]')!
  expect(field).not.toBeNull()
  await act(async () => { press(field, 'ArrowDown', { metaKey: true }) })
  expect(document.querySelector('.command-search-filter-menu')).toBeNull()
  const beforeSize = interfacePreference.getSnapshot().sketchPreserveInstanceSize
  await act(async () => { press(field, 'p', { metaKey: true }) })
  expect(interfacePreference.getSnapshot().sketchPreserveInstanceSize).toBe(!beforeSize)
  const beforeNested = interfacePreference.getSnapshot().sketchCommandBarHideNested
  await act(async () => { press(field, 'h', { metaKey: true, shiftKey: true }) })
  expect(interfacePreference.getSnapshot().sketchCommandBarHideNested).toBe(!beforeNested)
})
