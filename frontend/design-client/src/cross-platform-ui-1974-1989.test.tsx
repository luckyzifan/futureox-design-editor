import { readFileSync } from 'node:fs'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ActionContextMenu } from './ActionContextMenu'
import CanvasContextMenu from './CanvasContextMenu'
import { importWarningText } from './ImportNotice'
import { PageList } from './PageList'
import { PrototypePlayer } from './PrototypePlayer'
import { WorkspaceTabs } from './WorkspaceTabs'
import type { DesktopSession, WorkspaceTab } from './desktop-session'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PluginPanel } from './plugins/PluginPanel'

vi.mock('./kernel/Surface', () => ({
  KernelSurface() {
    return <div data-testid="mock-kernel-surface" />
  },
}))

const figmaCss = readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8')
const modalCss = readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
const stylesCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

let dom: JSDOM, root: Root, mount: HTMLElement, editor: Editor

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  dom.window.HTMLElement.prototype.scrollIntoView = function () {}
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  editor = new Editor(blank('Alpha'))
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

test('context menus unify Figma dark surface, use menuitemcheckbox for checkable rows, and keep Sketch empty canvas clean (#1978)', async () => {
  expect(figmaCss).toMatch(/\.page-menu\[data-ui-mode="figma"\]\s*\{[^}]*background:\s*#1e1e1e/s)

  await act(async () => {
    root.render(<>
      <CanvasContextMenu editor={editor} x={24} y={24} worldPoint={{ x: 0, y: 0 }} origin="empty-canvas" onToggleUi={() => {}} onClose={() => {}} />
      <ActionContextMenu className="document-tab-menu" point={{ x: 80, y: 40 }} label="Document tab" onClose={() => {}}>
        <button type="button" role="menuitem">Close</button>
      </ActionContextMenu>
      <PageList editor={editor} onRename={() => {}} />
    </>)
  })

  const canvasMenu = document.querySelector<HTMLElement>('.canvas-context-menu:not(.document-tab-menu)')!
  const tabMenu = document.querySelector<HTMLElement>('.document-tab-menu')!
  expect(canvasMenu.getAttribute('data-ui-mode')).toBe('figma')
  expect(tabMenu.getAttribute('data-ui-mode')).toBe('figma')

  const pasteRow = canvasMenu.querySelector<HTMLButtonElement>('[data-menu-command="paste-here"]')!
  const toggleUiRow = canvasMenu.querySelector<HTMLButtonElement>('[data-menu-command="toggle-ui"]')!
  const actionsRow = canvasMenu.querySelector<HTMLButtonElement>('[data-menu-command="open-command-search"]')!
  expect(pasteRow.getAttribute('role')).toBe('menuitem')
  expect(toggleUiRow.querySelector('kbd')?.textContent).toBeTruthy()
  expect(actionsRow.querySelector('kbd')?.textContent).toBeTruthy()
  expect(canvasMenu.querySelector('[data-menu-command="figma-show-comments"]')).toBeNull()
  expect(canvasMenu.querySelector('[data-menu-group="widgets"]')).toBeNull()

  // ArrowDown navigates across empty-canvas menu items cleanly.
  pasteRow.focus()
  await act(async () => {
    canvasMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  expect(document.activeElement).toBe(toggleUiRow)

  const pageRow = document.querySelector<HTMLElement>('.page-row')!
  await act(async () => {
    pageRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60, button: 2 }))
  })
  expect(document.querySelector<HTMLElement>('.page-menu')?.getAttribute('data-ui-mode')).toBe('figma')

  await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
  const sketchLabels = [...canvasMenu.querySelectorAll<HTMLButtonElement>('button')].map(
    btn => btn.querySelector('.context-label')?.textContent?.trim() ?? btn.getAttribute('aria-label') ?? btn.textContent?.trim(),
  )
  expect(sketchLabels).toEqual(['Paste', 'Select All', 'Actual Size', 'Fit Canvas', 'View'])
  expect(canvasMenu.querySelector('[data-menu-section="zoom"]')?.textContent).toBe('Zoom')
  expect(sketchLabels).not.toContain('Data')
  expect(sketchLabels).not.toContain('Insert Frame')
  expect(sketchLabels).not.toContain('Command Bar…')
  expect(sketchLabels).not.toContain('Insert Artboard')
  expect(sketchLabels).not.toContain('Show/Hide UI')
  await act(async () => canvasMenu.querySelector<HTMLButtonElement>('[data-menu-group="view"]')!.click())
  const sketchView = document.querySelector('.canvas-context-submenu[aria-label="View"]')!
  expect(sketchView.querySelector('[aria-label="Show Rulers"]')?.getAttribute('role')).toBe('menuitemcheckbox')
  expect(sketchView.querySelector('[aria-label="Show Interface"]')?.getAttribute('role')).toBe('menuitemcheckbox')
})

test('WorkspaceTabs switches tabs on ⇧⌘[ / ⇧⌘] and adapts reveal label per platform (#1978)', async () => {
  const switched: string[] = []
  const tabs: WorkspaceTab[] = [
    { id: editor.state.doc.id, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
    { id: 'gamma-id', name: 'Gamma', persisted: true },
  ]
  const mockSession = {
    subscribeTabs: () => () => {},
    tabsSnapshot: () => tabs,
    async requestWorkspaceTab(id: string) { switched.push(id); return true },
    async closeWorkspaceTab() { return true },
    async duplicateDocument() { return true },
    async replace() { return false },
  } as unknown as DesktopSession

  await act(async () => {
    root.render(<WorkspaceTabs session={mockSession} activeId={editor.state.doc.id} editor={editor} />)
  })

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '}', code: 'BracketRight', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  })
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '{', code: 'BracketLeft', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  })
  expect(switched).toEqual(['beta-id', 'gamma-id'])

  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  switched.length = 0
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  })
  expect(switched).toEqual(['beta-id'])

  const tabRow = document.querySelector<HTMLElement>('.workspace-tab')!
  await act(async () => {
    tabRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 16, clientY: 16, button: 2 }))
  })
  expect(document.querySelector('[data-menu-command="reveal-workspace"]')?.textContent).toBe('Show workspace folder in File Manager')
})

test('importWarningText translates FIG, Sketch, and SVG compatibility notes into English without Chinese leaks (#1975)', () => {
  const samples = [
    'FIG compatibility warnings truncated; see droppedOccurrences.',
    'FIG 共享样式 Brand/Primary: FIG 填充 PATTERN 暂不能绘制，已保留为源元数据',
    'FIG 组件属性 SLOT 尚不能执行；变体、布尔、文本和实例交换已导入',
    'FIG 实例覆盖 blendMode=PLUS_DARKER 暂不能执行，其余覆盖已保留',
    'FIG 隐藏图片填充缺少图片资源，已跳过该隐藏填充',
    'FIG 独立非均匀边描边已保留统一线宽，四边宽度尚未分别绘制',
    '零尺寸线条已保留为精确可编辑矢量路径，逻辑包围盒使用最小正尺寸',
    '原型交互已保留为来源数据，尚不能直接播放',
    '字体 Inter 尚需匹配，已保留文字内容',
    '文字垂直对齐 CENTER 尚需核对',
    'FIG 笔刷图层已按原文件轮廓导入（共 3 处，可编辑矢量外形）',
    'Sketch: fonts without embedded resources',
    'Sketch: unsupported source fields',
    'Sketch: radial ellipse gradient',
    'SVG 文本锚点需要检查',
  ]
  for (const sample of samples) {
    const translated = importWarningText(sample, 'en')
    expect(translated).not.toMatch(/[\u4e00-\u9fff]/)
    expect(translated.length).toBeGreaterThan(8)
  }
})

test('Shift+A autoLayout preserves custom single-layer English name and localizes default wrapper name (#1982)', () => {
  const custom = node('rectangle', 20, 30, 120, 48)
  custom.name = 'Deep Rect'
  const untitled = node('rectangle', 20, 120, 120, 48)
  editor.change('seed', doc => {
    doc.nodes[custom.id] = custom
    doc.nodes[untitled.id] = untitled
    doc.pages[0].children = [custom.id, untitled.id]
  })

  editor.select([custom.id])
  editor.autoLayout()
  const customWrapper = editor.state.doc.nodes[editor.state.selection[0]]
  expect(customWrapper.kind).toBe('frame')
  expect(customWrapper.name).toBe('Deep Rect')

  editor.select([untitled.id])
  editor.autoLayout()
  const defaultWrapper = editor.state.doc.nodes[editor.state.selection[0]]
  expect(defaultWrapper.kind).toBe('frame')
  expect(defaultWrapper.name).toBe('Auto layout')
})

test('inline PrototypePlayer closes on window Escape even when focus is outside (#1988) and PluginPanel uses neutral title (#1989)', async () => {
  const frame = node('frame', 0, 0, 320, 240)
  frame.name = 'Home'
  const doc = blank('Proto')
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  let closed = 0

  await act(async () => {
    root.render(<PrototypePlayer document={doc} inline pageId={doc.pages[0].id} startNode={frame.id} onClose={() => { closed += 1 }} />)
  })
  document.body.focus()
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(closed).toBe(1)

  await act(async () => {
    root.render(<PluginPanel editor={editor} onClose={() => {}} />)
  })
  expect(document.querySelector('#plugin-panel-title')?.textContent).toBe('Plugins')
  await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })
  expect(document.querySelector('#plugin-panel-title')?.textContent).toBe('插件')
})

test('CSS contracts prevent left-clipped Export PNG chips, squashed Stroke Fill select, and ambiguous Ctrl+O / Ctrl+0 kbd (#1981, #1983, #1984)', () => {
  expect(modalCss).toMatch(/\.export-assets-grid a\s*\{[^}]*display:\s*block;[^}]*text-overflow:\s*ellipsis;/s)
  // #3808: native-save buttons in the export asset grid must stay inside the
  // card and ellipsize long filenames instead of overlapping neighbours.
  expect(modalCss).toMatch(/\.export-assets-grid figure\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;/s)
  expect(modalCss).toMatch(/\.export-assets-grid button\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;/s)
  expect(modalCss).toMatch(/\.export-assets-grid \.export-asset-name\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s)
  expect(stylesCss).toMatch(/\.field-grid\s*>\s*\.labeled-select\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/s)
  expect(stylesCss).toMatch(/\.labeled-select select\s*\{[^}]*min-width:\s*96px;/s)
  expect(stylesCss).toMatch(/\.file-menu kbd\s*\{[^}]*font-family:\s*inherit;[^}]*font-variant-numeric:\s*slashed-zero;/s)
})
