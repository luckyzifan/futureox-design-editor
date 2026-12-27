// Mounted Canvas plus the context menu. Mac desktop gaps3: group hits, Enter,
// empty arrows, Space+drag, and the rectangle menu. Not a GPU or GUI pixel claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasContextMenu } from './CanvasContextMenu'
import { Editor } from './engine'
import { blank, node, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { interfacePreference } from './interface-preference'
import { OPEN_PLUGINS_EVENT } from './plugins/open-plugins'
import { closeCommandSearch, commandSearchSnapshot } from './command-search-session'
import { fitSelectedBounds } from './canvas-camera'
import type { DesktopClipboard } from './desktop'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map(); frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear(); shortcutPreference.set('figma-like'); interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  editor = new Editor(blank()); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  closeCommandSearch()
  await act(async () => root.unmount()); editor.dispose(); interfacePreference.set({ locale: 'zh-CN' }); dom.window.close()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
})
const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function render(nodes: DesignNode[], roots = nodes.map(n => n.id)) {
  const doc = blank('Mac gaps3'); doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = roots
  editor.load(doc); editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus(); return editor.state.doc
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event)
}
function key(value: string, options: KeyboardEventInit = {}, type = 'keydown') {
  const event = new KeyboardEvent(type, { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  host().dispatchEvent(event)
}
const labels = () => [...document.querySelectorAll<HTMLButtonElement>('.canvas-context-menu [role="menuitem"]')].map(button =>
  (button.querySelector('.context-label, span')?.textContent || button.textContent || '').trim())
const menuItem = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.canvas-context-menu [role="menuitem"]')]
  .find(button => button.getAttribute('aria-label') === label || button.textContent === label)!

test.each([
  ['zh-CN', '快速操作…'],
  ['en', 'Actions…'],
] as const)('the Figma empty-canvas menu opens %s quick actions with the matching label and shortcut (#8153)', async (locale, label) => {
  interfacePreference.set({ locale })
  const close = vi.fn(), before = editor.state.doc
  await act(async () => root.render(<CanvasContextMenu editor={editor} x={40} y={40}
    worldPoint={{ x: 30, y: 40 }} onClose={close} />))
  expect(commandSearchSnapshot()).toBe(0)
  const trigger = menuItem(label)
  expect(trigger.querySelector('kbd')?.textContent).toBe('⌘K')
  await act(async () => trigger.click())
  expect(close).toHaveBeenCalledOnce()
  expect(commandSearchSnapshot()).toBe(1)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test.each(['layers', 'inspector', 'canvas'] as const)('Figma %s menu keeps structural commands together', async origin => {
  const frame = node('frame', 20, 30, 80, 50), doc = blank()
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor.load(doc); editor.select([frame.id])
  await act(async () => root.render(<CanvasContextMenu editor={editor} x={40} y={40}
    worldPoint={{ x: 30, y: 40 }} origin={origin} onClose={() => {}}
    onCollapseLayers={origin === 'layers' ? () => {} : undefined} />))
  const ordered = labels()
  const structure = origin === 'inspector'
    ? ['编组', '创建选区画板', '用分区包裹', '解除编组', '重命名', '转换为分区']
    : ['编组', '创建选区画板', '用分区包裹', '解除编组', '转换为分区', '重命名', 'AI 重命名选中图层', '展平', '轮廓化描边', '用作蒙版']
  const start = ordered.indexOf(structure[0])
  expect(ordered.slice(start, start + structure.length)).toEqual(structure)
  expect(ordered.indexOf('添加自动布局')).toBeGreaterThan(ordered.indexOf('转换为分区'))
  if (origin === 'inspector') {
    expect(ordered.indexOf('建议自动布局…')).toBeGreaterThan(ordered.indexOf('添加自动布局'))
    expect(ordered.indexOf('展平')).toBeGreaterThan(ordered.indexOf('创建组件'))
    expect(ordered.indexOf('移动到页面')).toBeGreaterThan(ordered.indexOf('垂直翻转'))
    if (ordered.includes('选择图层')) expect(ordered.indexOf('选择图层')).toBeGreaterThan(ordered.indexOf('垂直翻转'))
    expect(menuItem('编组').parentElement!.querySelector('[role="separator"]')).toBeTruthy()
    for (const command of structure.slice(1))
      expect(menuItem(command).parentElement!.querySelector('[role="separator"]')).toBeNull()
  } else {
    expect(ordered[0]).toBe('复制')
    expect(ordered.indexOf('更多布局选项')).toBeGreaterThan(ordered.indexOf('添加自动布局'))
    expect(ordered.indexOf('创建组件')).toBeGreaterThan(ordered.indexOf('更多布局选项'))
    expect(ordered.indexOf('垂直翻转')).toBeGreaterThan(ordered.indexOf('水平翻转'))
    expect(ordered.indexOf('移动到页面')).toBeGreaterThan(ordered.indexOf('复制/粘贴为'))
  }
  expect(ordered).not.toContain('旋转 180°')
})

test('empty native paste reports feedback without reviving a stale clip; real paste here still undoes once', async () => {
  const rect = node('rectangle', 20, 30, 80, 50), doc = blank()
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor.load(doc); editor.select([rect.id]); editor.copy()
  const before = editor.state.doc, version = editor.state.version
  let clipboard: DesktopClipboard = {}
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true },
    clipboard: {
      read: async () => ({ status: 'ok', ...clipboard }),
      write: async (value: DesktopClipboard) => { clipboard = value; return { status: 'ok' } },
    },
  } })
  const choose = async (label: string, inMore = false) => {
    await act(async () => root.render(<CanvasContextMenu editor={editor} x={40} y={40}
      worldPoint={{ x: 300, y: 400 }} onClose={() => root.render(null)} />))
    if (inMore) {
      await act(async () => document.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!.click())
    }
    await act(async () => menuItem(label).click())
  }
  for (const label of ['粘贴替换']) {
    editor.set({ message: '' })
    await choose(label)
    expect(editor.state.message).toBe('剪贴板中没有可粘贴的图层、图片或文字')
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
  }
  await choose('复制')
  await choose('粘贴', true)
  const pasted = editor.state.doc.nodes[editor.state.selection[0]]
  expect(pasted.id).not.toBe(rect.id)
  expect(pasted.transform.slice(4)).toEqual([30, 40])
  expect(editor.state.version).toBe(version + 1)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('zoom menu and shortcut fit a selected frame and its outlying selected child', async () => {
  const frame = node('frame', 0, 0, 200, 100), child = node('rectangle', 180, 10, 80, 40)
  frame.children = [child.id]
  const before = await render([frame, child], [frame.id])
  await act(async () => editor.select([frame.id, child.id]))
  const expected = fitSelectedBounds({ x: 0, y: 0, width: 260, height: 100 }, { width: 1000, height: 800 }, 'figma')
  const menu = mount.querySelector<HTMLDetailsElement>('.view-menu')!
  await act(async () => {
    menu.open = true
    const fitSelection = [...menu.querySelectorAll('button')].find(button => button.textContent?.includes('适合选择'))!
    fitSelection.click()
  })
  expect(editor.state.view).toEqual(expected)
  await act(async () => {
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    host().focus()
    key('2', { code: 'Digit2', shiftKey: true })
  })
  expect(editor.state.view).toEqual(expected)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('a group click stays on the group; Cmd and double-click reach the child; a frame does not', async () => {
  const frame = node('frame', 80, 80, 240, 180), group = node('group', 20, 20, 160, 80)
  const rect = node('rectangle', 10, 10, 30, 30), other = node('ellipse', 60, 10, 28, 28)
  group.children = [rect.id, other.id]; frame.children = [group.id]
  const before = await render([frame, group, rect, other], [frame.id])
  await act(async () => pointer('pointerdown', 120, 120))
  await act(async () => pointer('pointerup', 120, 120))
  expect(editor.state.selection).toEqual([group.id])
  await act(async () => pointer('pointerdown', 120, 120, { ctrlKey: true }))
  await act(async () => pointer('pointerup', 120, 120, { ctrlKey: true }))
  expect(editor.state.selection).toEqual([group.id])
  await act(async () => pointer('pointerdown', 120, 120, { metaKey: true }))
  await act(async () => pointer('pointerup', 120, 120, { metaKey: true }))
  expect(editor.state.selection).toEqual([rect.id])
  await act(async () => { editor.select([group.id]); host().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 })) })
  expect(editor.state.selection).toEqual([rect.id])
  expect(editor.state.tool).toBe('select')
  await act(async () => { editor.select([]); host().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 })) })
  expect(editor.state.selection).toEqual([rect.id])
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('a frame still selects child paint and its empty interior', async () => {
  const board = node('frame', 80, 80, 220, 160), child = node('rectangle', 20, 20, 40, 30)
  board.children = [child.id]
  const before = await render([board, child], [board.id])
  await act(async () => pointer('pointerdown', 110, 110))
  await act(async () => pointer('pointerup', 110, 110))
  expect(editor.state.selection).toEqual([child.id])
  await act(async () => pointer('pointerdown', 90, 90))
  await act(async () => pointer('pointerup', 90, 90))
  expect(editor.state.selection).toEqual([board.id])
  expect(editor.state.doc).toBe(before)
})

test('Enter selects both children of a group and Shift+Enter returns to the group', async () => {
  const group = node('group', 40, 40, 200, 80), a = node('rectangle', 10, 10, 40, 40), b = node('ellipse', 80, 10, 36, 36)
  group.children = [a.id, b.id]
  const before = await render([group, a, b], [group.id])
  await act(async () => editor.select([group.id]))
  await act(async () => key('Enter'))
  expect(new Set(editor.state.selection)).toEqual(new Set([a.id, b.id]))
  await act(async () => key('Enter', { shiftKey: true }))
  expect(editor.state.selection).toEqual([group.id])
  await act(async () => editor.select([a.id, b.id]))
  await act(async () => key('Enter', { shiftKey: true }))
  expect(editor.state.selection).toEqual([group.id])
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test.each([
  { mode: 'figma' as const, direction: -1, accelerated: 100 },
  { mode: 'sketch' as const, direction: 1, accelerated: 10 },
])('empty-selection arrows pan $mode in every direction without writing history', async ({ mode, direction, accelerated }) => {
  interfacePreference.set({ uiMode: mode })
  const before = await render([])
  await act(async () => editor.set({ selection: [], view: { x: 12, y: -4, zoom: 2 } }))
  await act(async () => {
    key('ArrowRight'); key('ArrowLeft'); key('ArrowUp'); key('ArrowDown', { shiftKey: true })
    key('ArrowRight', { shiftKey: true }); key('ArrowDown', { shiftKey: true })
  })
  expect(editor.state.view).toEqual({ x: 12 + accelerated * direction, y: -4 - 10 * direction + 2 * accelerated * direction, zoom: 2 })
  expect(editor.state.selection).toEqual([])
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

test('Space held while an object is selected pans and does not move it', async () => {
  const rect = node('rectangle', 100, 100, 40, 40)
  const before = await render([rect])
  await act(async () => editor.select([rect.id]))
  await act(async () => key(' ', { code: 'Space' }))
  expect(host().className).toContain('canvas-space-held')
  await act(async () => pointer('pointerdown', 120, 120))
  await act(async () => pointer('pointermove', 180, 150))
  await act(async () => pointer('pointerup', 180, 150))
  await act(async () => key(' ', { code: 'Space' }, 'keyup'))
  expect(editor.state.doc.nodes[rect.id]).toEqual(before.nodes[rect.id])
  expect(editor.state.view.x).toBe(60)
  expect(editor.state.view.y).toBe(30)
  expect(editor.canUndo).toBe(false)
})

test('a layer-row Delete removes the shape and one undo restores it', async () => {
  const rect = node('rectangle', 20, 30, 80, 50)
  const doc = blank('delete'); doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  editor.load(doc); editor.select([rect.id])
  const before = editor.state.doc
  await act(async () => root.render(<CanvasContextMenu editor={editor} x={40} y={40}
    worldPoint={{ x: 30, y: 40 }} origin="layers" onClose={() => root.render(null)} />))
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-group="more"]')!.click() })
  await act(async () => { menuItem('删除').click(); await Promise.resolve() })
  expect(editor.state.doc.nodes[rect.id]).toBeUndefined()
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('Sketch layer and canvas menus keep Delete on the primary list', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const rect = node('rectangle', 20, 30, 80, 50)
  const doc = blank('sketch delete'); doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  editor.load(doc); editor.select([rect.id])
  for (const origin of ['layers', 'canvas'] as const) {
    await act(async () => {
      root.render(<CanvasContextMenu editor={editor} x={40} y={40}
        worldPoint={{ x: 30, y: 40 }} origin={origin} onClose={() => {}} />)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    const primary = document.querySelector<HTMLElement>('[role="menu"]')!
    const commands = [...primary.querySelectorAll('[data-menu-command]')].map(item => item.getAttribute('data-menu-command'))
    expect(commands, origin).toContain('delete')
    expect(primary.querySelector('[data-menu-command="delete"]')?.textContent).toContain('删除')
  }
  interfacePreference.set({ uiMode: 'figma' })
})

test('the selected rectangle menu follows the Mac order and opens plugins without Design API', async () => {
  const rect = node('rectangle', 20, 30, 80, 50)
  const doc = blank('menu'); doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  editor.load(doc); editor.select([rect.id])
  const grant = '11111111-1111-4111-8111-111111111111'
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1,
    renderPolicy: { cpuOnly: true },
    plugins: { list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: '{}', displayName: 'Layout kit', id: 'local.kit', name: 'Layout kit' }] }) },
  } })
  const opened: unknown[] = []
  const hear = (event: Event) => opened.push((event as CustomEvent).detail)
  window.addEventListener(OPEN_PLUGINS_EVENT, hear)
  await act(async () => root.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 30, y: 40 }} candidates={[{ id: rect.id, name: rect.name, locked: false }]} onClose={() => {}} />))
  expect(labels()).toEqual([
    '复制', '粘贴到此处', '粘贴替换', '复制/粘贴为',
    '选择图层', '移动到页面',
    '置于顶层', '置于底层',
    '编组', '创建选区画板', '用分区包裹', '重命名', 'AI 重命名选中图层',
    '展平', '轮廓化描边', '用作蒙版',
    '添加自动布局', '更多布局选项',
    '创建组件', '插件', '小组件', '更多',
    '显示/隐藏', '锁定/解锁', '水平翻转', '垂直翻转',
  ])
  const outline = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.getAttribute('aria-label') === '轮廓化描边')
  expect(outline?.disabled).toBe(true)
  expect(document.body.textContent).not.toContain('设计 API')
  expect(document.body.textContent).not.toContain('Design API')
  expect(document.body.textContent).not.toContain('Figma Make')
  expect(document.body.textContent).not.toContain('Widgets')
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-plugin-picker]')!.click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(labels()).toContain('打开插件…')
  expect(labels()).toContain('Layout kit')
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent?.includes('Layout kit'))!.click()
    await Promise.resolve()
  })
  expect(opened.at(-1)).toEqual({ grant })
  window.removeEventListener(OPEN_PLUGINS_EVENT, hear)
})

test('mounted empty-canvas menus list the Mac Figma and Sketch rows (#8153)', async () => {
  const commands = () => [...document.querySelectorAll<HTMLButtonElement>('[data-menu-command]')].map(button => button.getAttribute('data-menu-command'))
  await act(async () => root.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 10, y: 10 }} origin="empty-canvas" onToggleUi={() => {}} onClose={() => {}} />))
  expect(document.querySelector('.canvas-context-menu')?.getAttribute('data-menu-origin')).toBe('empty-canvas')
  expect(commands()).toEqual(['paste-here', 'toggle-ui', 'open-command-search'])
  expect(document.querySelector('[data-menu-command="toggle-ui"] kbd')?.textContent).toBe('⌘\\')
  expect(document.querySelector('[data-menu-command="open-command-search"] kbd')?.textContent).toBe('⌘K')
  expect(labels()).toContain('快速操作…')
  expect(labels()).toContain('插件')
  expect(document.querySelector('[data-menu-group="widgets"]')).toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(commands()).toEqual(['paste-here', 'select-all', 'zoom-100', 'zoom-fit'])
  expect(document.querySelector('[data-menu-section="zoom"]')?.textContent).toBe('缩放')
  expect(document.querySelector('[data-menu-group="data"]')).toBeNull()
  expect(labels()).not.toContain('插入画框')
  expect(labels()).not.toContain('命令栏…')
  await act(async () => document.querySelector<HTMLButtonElement>('[data-menu-group="view"]')!.click())
  const view = document.querySelector<HTMLElement>('.canvas-context-submenu[aria-label="查看"]')!
  expect([...view.querySelectorAll('[role="menuitemcheckbox"]')].map(item => item.getAttribute('aria-label')))
    .toEqual(['显示标尺', '网格', '布局', '显示界面'])
  interfacePreference.set({ uiMode: 'figma' })
})
