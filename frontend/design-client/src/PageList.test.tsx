// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PageList } from './PageList'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, uid } from './model'
import { componentFixture } from './component-fixtures'
import { bindSketchDetachPrompt, type SketchDetachPrompt } from './sketch-detach'
import { pageDivider, userPages } from './fig-document'
import { bindExportSelectedRequest } from './export-request'
import { registerPendingEdit } from './pending-edits'

let dom: JSDOM, root: Root, mount: HTMLElement, editor: Editor
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank('Pages'))
  editor.addPage()
  editor.switchPage(userPages(editor.state.doc)[0].id)
  mount = document.createElement('div')
  const shell = document.createElement('main')
  shell.className = 'editor-shell'
  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = -1
  shell.append(mount, canvas)
  document.body.append(shell)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

async function renderPages() {
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} />) })
  return [...document.querySelectorAll<HTMLButtonElement>('button.page')]
}
function pageKey(target: EventTarget, key: 'PageUp' | 'PageDown') {
  const event = new dom.window.KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

test('Fn↑/Fn↓ (PageUp/PageDown) switch pages while focus is in the Sketch page list', async () => {
  const pages = userPages(editor.state.doc)
  const rows = await renderPages()
  expect(rows).toHaveLength(2)
  expect(editor.state.page).toBe(pages[0].id)

  let event: Event
  await act(async () => { event = pageKey(rows[0], 'PageDown') })
  expect(event!.defaultPrevented).toBe(true)
  expect(editor.state.page).toBe(pages[1].id)

  await act(async () => { pageKey(rows[1], 'PageUp') })
  expect(editor.state.page).toBe(pages[0].id)
  expect(editor.state.page).toBe(editor.state.doc.pages[0].id)
})

test('right-clicking a page row opens the page actions at the pointer', async () => {
  const pages = userPages(editor.state.doc)
  await renderPages()
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${pages[1].id}"]`)!
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })
  await act(async () => { row.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
  const menu = document.querySelector<HTMLElement>('.page-menu')
  expect(menu).toBeTruthy()
  expect(menu!.style.left).toBe('36px')
  expect(menu!.style.top).toBe('72px')
  expect([...menu!.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['复制页面', '重命名页面', '添加分隔线', '导出页面…', '页面上移', '页面下移', '删除页面'])
  const before = editor.state.doc
  await act(async () => { menu!.querySelectorAll<HTMLButtonElement>('button')[0].click() })
  expect(userPages(editor.state.doc)).toHaveLength(3)
  expect(editor.state.doc).not.toBe(before)
  expect(editor.state.page).toBe(userPages(editor.state.doc)[2].id)
  expect(userPages(editor.state.doc)[2].name).toBe(`${pages[1].name} 副本`)
  await act(async () => { editor.undo() })
  expect(editor.state.doc).toEqual(before)
})

test('page actions from the options button are capped to the room below the trigger', async () => {
  const [page] = userPages(editor.state.doc)
  await renderPages()
  const trigger = document.querySelector<HTMLButtonElement>(`[data-layer-drop-page="${page.id}"] button.page-options`)!
  trigger.getBoundingClientRect = () => ({
    left: 100, top: 700, right: 124, bottom: 728, width: 24, height: 28, x: 100, y: 700, toJSON: () => ({}),
  }) as DOMRect
  await act(async () => { trigger.click() })
  const menu = document.querySelector<HTMLElement>('.page-menu')!
  // jsdom window is 768px tall and the page menu is estimated at 180px tall.
  expect(menu.style.top).toBe('580px')
  expect(menu.style.maxHeight).toBe('180px')
  expect(menu.style.overflowY).toBe('auto')
})

test.each(['current', 'inactive'] as const)('Figma duplicates the %s page, stays on the active page with selection/view intact, and supports undo', async which => {
  interfacePreference.set({ uiMode: 'figma' })
  const [overview, secondary] = userPages(editor.state.doc)
  const overviewView = { x: 57, y: 63, zoom: 1.25 }
  const secondaryView = { x: 80, y: 71, zoom: 1.5 }
  editor.renamePage('Overview')
  editor.switchPage(secondary.id)
  editor.renamePage('Secondary')
  editor.set({ view: secondaryView })
  editor.switchPage(overview.id)
  editor.set({ view: overviewView })
  await renderPages()

  const before = editor.state.doc
  const source = which === 'current' ? overview.id : secondary.id
  const row = document.querySelector(`[data-layer-drop-page="${source}"]`)!
  await act(async () => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
  const duplicate = [...document.querySelectorAll<HTMLButtonElement>('.page-menu button')]
    .find(item => item.textContent === '复制页面')!
  await act(async () => { duplicate.click() })
  const pages = userPages(editor.state.doc)
  expect(pages.map(page => page.name)).toEqual(which === 'current'
    ? ['Overview', 'Overview 2', 'Secondary']
    : ['Overview', 'Secondary', 'Secondary 2'])
  expect(editor.state.page).toBe(overview.id)
  expect(editor.state.view).toEqual(overviewView)
  expect(document.activeElement).toBe(document.querySelector('[data-testid="canvas"]'))
  expect(document.querySelector('.page-menu')).toBeNull()

  await act(async () => { editor.undo() })
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.page).toBe(overview.id)
  await act(async () => { editor.redo() })
  expect(userPages(editor.state.doc)).toEqual(pages)
  expect(editor.state.page).toBe(overview.id)
})

test('Figma page copies continue a numeric suffix and skip occupied names', () => {
  editor.renamePage('Overview')
  const overview = editor.state.page
  expect(editor.duplicatePage(overview, 'figma')).toBe(true)
  const copy = userPages(editor.state.doc)[1]
  expect(copy.name).toBe('Overview 2')
  expect(editor.duplicatePage(overview, 'figma')).toBe(true)
  expect(userPages(editor.state.doc)[1].name).toBe('Overview 3')
  expect(editor.duplicatePage(copy.id, 'figma')).toBe(true)
  expect(editor.state.page).toBe(overview)
  expect(userPages(editor.state.doc).map(page => page.name).slice(0, 4))
    .toEqual(['Overview', 'Overview 3', 'Overview 2', 'Overview 4'])
})

test('Figma layout also switches pages with Fn↑/Fn↓ in the page list', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const pages = userPages(editor.state.doc)
  const rows = await renderPages()
  let event: Event
  await act(async () => { event = pageKey(rows[0], 'PageDown') })
  expect(event!.defaultPrevented).toBe(true)
  expect(editor.state.page).toBe(pages[1].id)
  await act(async () => { pageKey(rows[1], 'PageUp') })
  expect(editor.state.page).toBe(pages[0].id)
})

test('the Figma menu offers a host page link, position-aware moves and one-step move-to-top', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  editor.addPage()
  const pages = userPages(editor.state.doc)
  expect(pages).toHaveLength(3)
  const link = (page: { id: string }) => `futureox-design:doc?page-id=${page.id}`
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} pageLink={link} />) })
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${pages[2].id}"]`)!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const menu = document.querySelector<HTMLElement>('.page-menu')!
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual([
    '复制页面链接', '重命名页面', '复制页面', '添加分隔线', '导出页面…', '页面上移', '移到顶部', '删除页面',
  ])
  expect(menu.querySelector('[data-page-menu-action="move-down"]')).toBeNull()
  const before = editor.state.doc
  await act(async () => { menu.querySelector<HTMLButtonElement>('[data-page-menu-action="move-to-top"]')!.click() })
  expect(userPages(editor.state.doc).map(page => page.id)).toEqual([pages[2].id, pages[0].id, pages[1].id])
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('a local-only Figma document has no page link item', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const pages = userPages(editor.state.doc)
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} />) })
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${pages[1].id}"]`)!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  expect(document.querySelector('[data-page-menu-action="copy-link"]')).toBeNull()
})

test('a single Sketch page lists Duplicate then Rename without ineffective moves or Delete', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  editor.removePage(userPages(editor.state.doc)[1].id)
  const pages = userPages(editor.state.doc)
  expect(pages).toHaveLength(1)
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} />) })
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${pages[0].id}"]`)!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const menu = document.querySelector<HTMLElement>('.page-menu')!
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['复制页面', '重命名页面', '添加分隔线', '导出页面…'])
})

test('deleting the Symbols page asks before detaching cross-page component instances', async () => {
  const fixture = componentFixture()
  const doc = fixture.doc
  const symbols = { id: uid(), name: 'Symbols', background: '#ffffff', children: [fixture.ids.button, fixture.ids.iconA, fixture.ids.iconB] }
  const moved = new Set(symbols.children)
  doc.pages[0].children = doc.pages[0].children.filter(id => !moved.has(id))
  doc.pages.push(symbols)
  editor.dispose()
  editor = new Editor(doc)
  let prompt: SketchDetachPrompt | undefined
  const close = bindSketchDetachPrompt(editor, next => { prompt = next })
  try {
    await renderPages()
    const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${symbols.id}"]`)!
    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 }))
    })
    const before = editor.state.doc
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-page-menu-action="delete"]')!.click() })
    expect(prompt).toBeTruthy()
    expect(prompt!.body).toContain('个实例')
    expect(prompt!.body).toContain('1 个其他页面')
    expect(editor.state.doc).toBe(before)
    expect(editor.state.doc.pages.some(page => page.id === symbols.id)).toBe(true)
    await act(async () => { prompt!.remove() })
    expect(editor.state.doc.pages.some(page => page.id === symbols.id)).toBe(false)
    for (const id of [fixture.ids.a, fixture.ids.b]) expect(editor.state.doc.nodes[id].instance).toBeUndefined()
    await act(async () => { editor.undo() })
    expect(editor.state.doc.pages.some(page => page.id === symbols.id)).toBe(true)
    expect(editor.state.doc.nodes[fixture.ids.a].instance?.componentId).toBe(fixture.ids.button)
  } finally {
    close()
  }
})

test('Escape closes the page menu and returns focus to its page row', async () => {
  const pages = userPages(editor.state.doc)
  const rows = await renderPages()
  await act(async () => { rows[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const menu = document.querySelector<HTMLElement>('.page-menu')!
  await act(async () => { menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.page-menu')).toBeNull()
  expect(document.activeElement).toBe(rows[1])
  expect(editor.state.page).toBe(pages[0].id)
})

test('#4385 adding a page divider keeps the active page, selection and view; undo/redo stay on the real page', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const first = editor.state.page
  const shape = editor.add('rectangle', { x: 10, y: 10, width: 40, height: 30 })
  editor.select([shape])
  editor.set({ view: { x: 12, y: 34, zoom: 1.5 } })
  await renderPages()
  const before = editor.state.doc
  const dividerButton = document.querySelector<HTMLButtonElement>('[data-testid="add-page-divider"]')!
  await act(async () => { dividerButton.click() })
  const divider = editor.state.doc.pages.at(-1)!
  expect(pageDivider(divider)).toBe(true)
  expect(editor.state.page).toBe(first)
  expect(editor.state.selection).toEqual([shape])
  expect(editor.state.view).toEqual({ x: 12, y: 34, zoom: 1.5 })
  expect(document.querySelector('.page-menu')).toBeNull()
  await act(async () => { editor.undo() })
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.page).toBe(first)
  await act(async () => { editor.redo() })
  expect(editor.state.doc.pages.some(page => page.id === divider.id && pageDivider(page))).toBe(true)
  expect(editor.state.page).toBe(first)
  expect(editor.state.selection).toEqual([shape])
})

test('#4385 adding a divider from another page menu inserts after that row without activating it', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const [first, second] = userPages(editor.state.doc)
  editor.switchPage(second.id)
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} />) })
  const before = editor.state.doc
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${first.id}"]`)!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const addDivider = document.querySelector<HTMLButtonElement>('[data-page-menu-action="add-divider"]')!
  expect(addDivider).toBeTruthy()
  await act(async () => { addDivider.click() })
  const pages = userPages(editor.state.doc)
  expect(pages).toHaveLength(3)
  expect(pages[0].id).toBe(first.id)
  expect(pageDivider(pages[1])).toBe(true)
  expect(pages[2].id).toBe(second.id)
  expect(editor.state.page).toBe(second.id)
  await act(async () => { editor.undo() })
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.page).toBe(second.id)
})

test('#4385 deleting the last real page is disabled and refused, while a divider remains deletable', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  editor.addPage({ divider: true })
  let pages = userPages(editor.state.doc)
  editor.removePage(pages[1].id)
  pages = userPages(editor.state.doc)
  const real = pages[0], divider = pages[1]
  expect(pageDivider(divider)).toBe(true)
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} />) })
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${real.id}"]`)!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const deleteReal = document.querySelector<HTMLButtonElement>('[data-page-menu-action="delete"]')!
  expect(deleteReal.disabled).toBe(true)
  const before = editor.state.doc
  expect(editor.removePage(real.id)).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(editor.state.page).toBe(real.id)
  const dividerRow = document.querySelector<HTMLElement>(`[data-page-divider="${divider.id}"]`)!
  await act(async () => { dividerRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const deleteDivider = document.querySelector<HTMLButtonElement>('[data-page-menu-action="delete"]')!
  expect(deleteDivider.disabled).toBe(false)
  await act(async () => { deleteDivider.click() })
  expect(editor.state.doc.pages.some(page => page.id === divider.id)).toBe(false)
  expect(editor.state.doc.pages.some(page => page.id === real.id)).toBe(true)
  expect(editor.state.page).toBe(real.id)
  await act(async () => { editor.undo() })
  expect(editor.state.doc.pages.some(page => page.id === divider.id)).toBe(true)
  expect(editor.state.page).toBe(real.id)
})

test('#4387 Export page requests page scope without selecting the whole page', async () => {
  const [page] = userPages(editor.state.doc)
  editor.add('rectangle', { x: 0, y: 0, width: 40, height: 30 })
  editor.select([])
  const requests: string[] = []
  const unbind = bindExportSelectedRequest(editor, scope => { requests.push(scope) })
  try {
    await renderPages()
    const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${page.id}"]`)!
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
    const exportPage = document.querySelector<HTMLButtonElement>('[data-page-menu-action="export-page"]')!
    expect(exportPage.disabled).toBe(false)
    await act(async () => { exportPage.click() })
    expect(requests).toEqual(['page'])
    expect(editor.state.selection).toEqual([])
    expect(editor.state.page).toBe(page.id)
  } finally { unbind() }
})

test('keyboard (0,0) contextmenu and Shift+F10 anchor page and divider menus to the row rect (#3098)', async () => {
  editor.addPage()
  editor.renamePage('---')
  const pages = userPages(editor.state.doc)
  const regularPage = pages[1]
  const dividerPage = pages[2]
  await renderPages()

  const pageRow = document.querySelector<HTMLElement>(`[data-layer-drop-page="${regularPage.id}"]`)!
  pageRow.getBoundingClientRect = () => ({
    left: 16, top: 151, right: 236, bottom: 183, width: 220, height: 32, x: 16, y: 151, toJSON: () => ({}),
  }) as DOMRect
  await act(async () => {
    pageRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0, button: 2 }))
  })
  let menu = document.querySelector<HTMLElement>('.page-menu')!
  expect(menu).toBeTruthy()
  expect(menu.style.left).toBe('16px')
  expect(menu.style.top).toBe('183px')

  await act(async () => { menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.page-menu')).toBeNull()

  const pageButton = pageRow.querySelector<HTMLButtonElement>('button.page')!
  await act(async () => {
    pageButton.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
  })
  menu = document.querySelector<HTMLElement>('.page-menu')!
  expect(menu).toBeTruthy()
  expect(menu.style.left).toBe('16px')
  expect(menu.style.top).toBe('183px')

  await act(async () => { menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })

  const dividerRow = document.querySelector<HTMLElement>(`[data-page-divider="${dividerPage.id}"]`)!
  dividerRow.getBoundingClientRect = () => ({
    left: 16, top: 210, right: 236, bottom: 226, width: 220, height: 16, x: 16, y: 210, toJSON: () => ({}),
  }) as DOMRect
  await act(async () => {
    dividerRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0, button: 2 }))
  })
  menu = document.querySelector<HTMLElement>('.page-menu')!
  expect(menu).toBeTruthy()
  expect(menu.style.left).toBe('16px')
  expect(menu.style.top).toBe('226px')
})

test('page-options trigger exposes menu ARIA state linked to the page-menu portal (#3098)', async () => {
  const [first, second] = userPages(editor.state.doc)
  await renderPages()
  const firstTrigger = document.querySelector<HTMLButtonElement>(`[data-layer-drop-page="${first.id}"] button.page-options`)!
  const secondTrigger = document.querySelector<HTMLButtonElement>(`[data-layer-drop-page="${second.id}"] button.page-options`)!

  expect(firstTrigger.getAttribute('aria-haspopup')).toBe('menu')
  expect(firstTrigger.getAttribute('aria-expanded')).toBe('false')
  expect(firstTrigger.hasAttribute('aria-controls')).toBe(false)
  expect(secondTrigger.getAttribute('aria-haspopup')).toBe('menu')
  expect(secondTrigger.getAttribute('aria-expanded')).toBe('false')
  expect(secondTrigger.hasAttribute('aria-controls')).toBe(false)

  await act(async () => { firstTrigger.click() })
  const menu = document.querySelector<HTMLElement>('.page-menu')!
  expect(menu.id).toBeTruthy()
  expect(firstTrigger.getAttribute('aria-expanded')).toBe('true')
  expect(firstTrigger.getAttribute('aria-controls')).toBe(menu.id)
  expect(secondTrigger.getAttribute('aria-expanded')).toBe('false')
  expect(secondTrigger.hasAttribute('aria-controls')).toBe(false)

  await act(async () => { menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(firstTrigger.getAttribute('aria-expanded')).toBe('false')
  expect(firstTrigger.hasAttribute('aria-controls')).toBe(false)
})

test('#5215 a blocked page switch rolls back the row selection, reports a recoverable error, and later switches without losing other pages or undo', async () => {
  const pages = userPages(editor.state.doc)
  editor.renamePage('Cover', pages[1].id)
  editor.switchPage(pages[1].id)
  const coverShape = editor.add('rectangle', { x: 12, y: 18, width: 64, height: 48 })
  editor.renamePage('Plugin page', pages[0].id)
  editor.switchPage(pages[0].id)
  const before = editor.state.doc, version = editor.state.version
  let blocked = true
  const unregister = registerPendingEdit(editor, {
    dirty: () => blocked,
    commit: () => !blocked,
  })
  await renderPages()
  await act(async () => { document.querySelectorAll<HTMLButtonElement>('button.page')[1].click() })
  expect(editor.state.page).toBe(pages[0].id)
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  expect(document.querySelector('[aria-current="page"]')?.textContent).toContain('Plugin page')
  expect(document.querySelectorAll('.page-row.selected')).toHaveLength(1)
  expect(document.querySelector('[data-layer-drop-page="' + pages[1].id + '"]')?.classList.contains('selected')).toBe(false)
  expect(editor.state.message).toContain('当前输入已保留')

  blocked = false
  await act(async () => { document.querySelectorAll<HTMLButtonElement>('button.page')[1].click() })
  expect(editor.state.page).toBe(pages[1].id)
  expect(document.querySelector('[aria-current="page"]')?.textContent).toContain('Cover')
  expect(editor.state.doc.pages.find(page => page.id === pages[0].id)?.children.length).toBe(0)
  expect(editor.state.doc.nodes[coverShape]).toBeTruthy()
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  unregister()
})

test('#5903 a local rerender during a canvas gesture does not permanently disable add-page/divider buttons', async () => {
  await renderPages()
  const addPage = () => document.querySelector<HTMLButtonElement>('[title="添加页面"]')!
  const divider = () => document.querySelector<HTMLButtonElement>('[data-testid="add-page-divider"]')!
  const before = editor.state.doc
  expect(addPage().disabled).toBe(false)
  expect(divider().disabled).toBe(false)

  editor.begin('拖拽')
  expect(editor.interactionActive).toBe(true)
  // Toggle the local page-list state while the gesture is live.
  await act(async () => { document.querySelector<HTMLButtonElement>('.pages-current')!.click() })
  await act(async () => { addPage().click(); divider().click() })
  expect(editor.state.doc).toBe(before)
  expect(editor.interactionActive).toBe(true)

  await act(async () => editor.cancel())
  expect(editor.interactionActive).toBe(false)
  expect(addPage().disabled).toBe(false)
  expect(divider().disabled).toBe(false)
  await act(async () => { addPage().click() })
  expect(userPages(editor.state.doc)).toHaveLength(userPages(before).length + 1)

  // Reactive busy state updates both header buttons and survives local rerenders.
  await act(async () => editor.set({ busy: true }))
  expect(addPage().disabled).toBe(true)
  expect(divider().disabled).toBe(true)
  await act(async () => { document.querySelector<HTMLButtonElement>('.pages-current')!.click() })
  expect(addPage().disabled).toBe(true)
  expect(divider().disabled).toBe(true)
  await act(async () => editor.set({ busy: false }))
  expect(addPage().disabled).toBe(false)
  expect(divider().disabled).toBe(false)
})

test('#5215 an exception during a page click is contained as a recoverable error and does not wedge the row selection', async () => {
  const pages = userPages(editor.state.doc)
  editor.renamePage('Cover', pages[1].id)
  const unregister = registerPendingEdit(editor, {
    dirty: () => true,
    commit: () => { throw new Error('commit exploded') },
  })
  await renderPages()
  const coverRow = document.querySelector(`[data-layer-drop-page="${pages[1].id}"]`)!
  await act(async () => { coverRow.querySelector<HTMLButtonElement>('button.page')!.click() })
  expect(editor.state.page).toBe(pages[0].id)
  expect(document.querySelector('[aria-current="page"]')?.textContent).toContain('页面 1')
  expect(document.querySelectorAll('.page-row.selected')).toHaveLength(1)
  expect(document.querySelector('.page-row.selected')?.getAttribute('data-layer-drop-page')).toBe(pages[0].id)
  expect(editor.state.message).not.toContain('commit exploded')
  expect(editor.state.message).toContain('已保留当前页面')
  unregister()
  await act(async () => { document.querySelectorAll<HTMLButtonElement>('button.page')[1].click() })
  expect(editor.state.page).toBe(pages[1].id)
})
