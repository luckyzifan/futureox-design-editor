// @vitest-environment jsdom
// Issue #4751: Sketch insert/shape popover alignment & shortcuts, inspector
// listbox/filter alignment, MenuSelect trigger-safe placement and row-aligned
// zoom popover scrolling. jsdom/CSS contracts only; no Electron pixel acceptance.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SketchWindowTools } from './SketchWindowTools'
import { MenuSelect } from './MenuSelect'
import { ViewControls } from './ViewControls'
import { Editor } from './engine'
import { blank } from './model'
import { clampAnchoredMenu } from './anchored-menu'
import { wholeRowsMaxHeight } from './menu-rows'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const sheet = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(root: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    if (normalize(rule.selector) === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}
function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() { return {} } } as DOMRect
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
const originalResizeObserver = globalThis.ResizeObserver

beforeEach(() => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  if (!originalResizeObserver) Reflect.deleteProperty(globalThis, 'ResizeObserver')
  vi.restoreAllMocks()
})

const styles = sheet('./styles.css')
const commandSearch = sheet('./command-search.css')
const appSelect = sheet('./app-select.css')

test('#4751 tool dropdowns and menus explicitly left-align options', () => {
  expect(declarations(styles, '.tool-popover-content > button::before')).toMatchObject({
    content: "''",
    width: '12px',
    flex: '0 0 12px',
  })
  expect(source('./styles.css')).not.toContain('.tool-popover-content > button[role=menuitemradio]::before')
  expect(declarations(styles, '.tool-popover-content > button[aria-checked=true]::before')).toMatchObject({ content: "'✓'" })
  expect(declarations(styles, '.menu-select-menu > button')).toMatchObject({
    'justify-content': 'flex-start',
    'text-align': 'start',
  })
  expect(declarations(commandSearch, '.command-search-filter-menu button')).toMatchObject({
    'justify-content': 'flex-start',
  })
  expect(declarations(appSelect, '.app-select-menu > button.app-select-option')).toMatchObject({
    'justify-content': 'flex-start',
  })
})

test('#4751 Sketch insert and shape popovers share aligned labels and right-aligned shortcuts', async () => {
  editor = new Editor(blank('popover'))
  const noop = () => {}
  await act(async () => {
    root!.render(<SketchWindowTools editor={editor!} disabled={false} onPresets={noop} onImages={noop}
      onSystems={noop} onShapeBuilder={noop} onSection={noop} onEditText={noop} />)
  })
  const trigger = (label: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  await act(async () => { trigger('置入').click() })
  const insertMenu = document.body.querySelector<HTMLElement>('[role="menu"][aria-label="置入"]')!
  expect(insertMenu).not.toBeNull()
  expect(insertMenu.getAttribute('data-ui-mode')).toBe('sketch')
  const item = (menu: ParentNode, label: string) => [...menu.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.querySelector('span')?.textContent === label)
  const label = (menu: ParentNode, text: string) => item(menu, text)?.querySelector('span')?.textContent
  const shortcut = (menu: ParentNode, text: string) => item(menu, text)?.querySelector('kbd')?.textContent ?? ''
  expect(label(insertMenu, '交互')).toBe('交互')
  expect(shortcut(insertMenu, '交互')).toBe('I')
  expect(shortcut(insertMenu, '画框')).toBe('F')
  expect(shortcut(insertMenu, '组件…')).toBe('C')
  expect(shortcut(insertMenu, '矢量')).toBe('V')
  expect(shortcut(insertMenu, '字符')).toBe('T')
  expect(insertMenu.querySelectorAll('[role="separator"]')).toHaveLength(4)
  await act(async () => { insertMenu.querySelector<HTMLButtonElement>('[data-insert-submenu="shapes"]')!.click() })
  const shapesSubmenu = document.body.querySelector<HTMLElement>('[data-insert-submenu-panel="shapes"]')!
  expect(shortcut(shapesSubmenu, '圆角矩形')).toBe('U')
  expect(shortcut(shapesSubmenu, '三角形')).toBe('')
  await act(async () => { insertMenu.querySelector<HTMLButtonElement>('[data-insert-submenu="libraries"]')!.click() })
  const librariesSubmenu = document.body.querySelector<HTMLElement>('[data-insert-submenu-panel="libraries"]')!
  expect(shortcut(librariesSubmenu, '批量置入图片…')).toBe('⇧⌘K')
  expect(item(librariesSubmenu, '批量置入图片…')?.textContent).not.toContain('(⇧⌘K)')
  // All direct menu buttons receive the same leading indicator slot.
  expect([...insertMenu.children].filter(child => child.tagName === 'BUTTON')).toHaveLength(12)
  await act(async () => { trigger('置入').click() })
  await act(async () => { trigger('形状').click() })
  const shapeMenu = document.body.querySelector<HTMLElement>('[role="menu"][aria-label="形状"]')!
  expect(shapeMenu).not.toBeNull()
  expect([...shapeMenu.querySelectorAll<HTMLButtonElement>('button')].map(button => button.querySelector('span')?.textContent))
    .toEqual(['矩形', '圆角矩形', '椭圆', '三角形', '直线', '箭头', '多边形', '星形'])
  expect(shortcut(shapeMenu, '矩形')).toBe('R')
  expect(shortcut(shapeMenu, '圆角矩形')).toBe('U')
  expect(shortcut(shapeMenu, '椭圆')).toBe('O')
  expect(shortcut(shapeMenu, '三角形')).toBe('')
  expect(shortcut(shapeMenu, '箭头')).toBe('⇧L')
})

test('#4751 MenuSelect keeps its list out of the trigger row using available above/below room', async () => {
  expect(clampAnchoredMenu(
    { left: 1193, top: 472, right: 1336, bottom: 497 },
    { width: 120, height: 541 },
    { prefer: 'below', avoidTrigger: true, viewport: { width: 1440, height: 900 } },
  )).toEqual({ left: 1193, top: 8, maxHeight: 456 })

  const originalRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('menu-select-menu')) return domRect(1193, 351, 120, 541)
    if (this.getAttribute('aria-label') === '混合模式') return domRect(1193, 472, 143, 25)
    return originalRect.call(this)
  })
  const height = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  const width = Object.getOwnPropertyDescriptor(window, 'innerWidth')
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  try {
    await act(async () => {
      root!.render(<MenuSelect label="混合模式" value="normal" options={[
        { value: 'normal', label: '正常' },
        { value: 'multiply', label: '正片叠底' },
      ]} onChange={() => {}} />)
    })
    const trigger = host!.querySelector<HTMLButtonElement>('button[aria-label="混合模式"]')!
    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>('.menu-select-menu')!
    expect(menu).not.toBeNull()
    const top = Number.parseFloat(menu.style.top)
    const maxHeight = Number.parseFloat(menu.style.maxHeight)
    expect(maxHeight).toBe(456)
    expect(top).toBeGreaterThanOrEqual(8)
    expect(top + Math.min(541, maxHeight)).toBeLessThanOrEqual(472)
    expect(menu.style.overflowY).toBe('auto')
    await act(async () => { trigger.click() })
  } finally {
    if (height) Object.defineProperty(window, 'innerHeight', height)
    if (width) Object.defineProperty(window, 'innerWidth', width)
  }
})

test('#4751 zoom popover keeps shortcuts at the row end and bounds scrolling to whole rows', async () => {
  editor = new Editor(blank('zoom'))
  host!.className = 'sketch-window-zoom'
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.tagName === 'SUMMARY') return domRect(100, 10, 80, 32)
    return originalRect.call(this)
  })
  const height = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  const width = Object.getOwnPropertyDescriptor(window, 'innerWidth')
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  try {
    await act(async () => root!.render(<ViewControls editor={editor!} size={{ width: 1200, height: 800 }} fit={() => {}} />))
    const details = host!.querySelector<HTMLDetailsElement>('details.view-menu')!
    const body = details.querySelector<HTMLElement>('.view-menu-body')!
    const pixelTrigger = body.querySelector<HTMLButtonElement>('button[aria-label="像素预览"]')!
    const pixelLabel = pixelTrigger.closest('label')!
    expect(pixelLabel.lastElementChild?.tagName).toBe('KBD')
    expect(pixelLabel.querySelector('kbd')?.textContent).toBe('⌃P')
    // Simulate 28 rows of 30px pitch (30px rows + 10px grid gap) from 12px padding.
    const rows = [...body.children]
    expect(rows.length).toBeGreaterThan(21)
    rows.forEach((row, index) => {
      Object.defineProperty(row, 'offsetTop', { configurable: true, value: 12 + index * 40 })
      Object.defineProperty(row, 'offsetHeight', { configurable: true, value: 30 })
    })
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 12 + rows.length * 40 + 12 })
    await act(async () => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    expect(body.style.position).toBe('fixed')
    // top = 42 + 6 = 48; available = 900 - 48 - 8 = 844. Row ends are
    // 42, 82, 122, ...; the last whole row under 844 ends at 842.
    expect(Number.parseFloat(body.style.maxHeight)).toBe(842)
    expect(Number.parseFloat(body.style.maxHeight)).toBeLessThanOrEqual(844)
    expect(body.style.overflowY).toBe('auto')
  } finally {
    if (height) Object.defineProperty(window, 'innerHeight', height)
    if (width) Object.defineProperty(window, 'innerWidth', width)
  }
})

test('#4751 wholeRowsMaxHeight stops an overflowing menu on the last complete row', () => {
  const menu = document.createElement('div')
  for (let index = 0; index < 5; index++) {
    const row = document.createElement('button')
    Object.defineProperty(row, 'offsetTop', { configurable: true, value: 12 + index * 40 })
    Object.defineProperty(row, 'offsetHeight', { configurable: true, value: 30 })
    menu.append(row)
  }
  Object.defineProperty(menu, 'scrollHeight', { configurable: true, value: 212 })
  expect(wholeRowsMaxHeight(menu, 100)).toBe(82)
  expect(wholeRowsMaxHeight(menu, 300)).toBe(300)
})
