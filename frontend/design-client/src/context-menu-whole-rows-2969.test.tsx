// #2969: a context menu taller than the window scrolls inside the room it has.
// Its box must end on a row's bottom edge instead of cutting the last visible row
// at the window edge. jsdom has no layout engine, so the menu gets a fixed pitch.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import CanvasContextMenu from './CanvasContextMenu'
import { wholeRowsHeight } from './canvas-menu-model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

vi.mock('./kernel/Surface', () => ({
  KernelSurface() {
    return <div data-testid="mock-kernel-surface" />
  },
}))

const ROW = 30, PAD = 5, BORDER = 1
let dom: JSDOM, root: Root, editor: Editor
const menu = () => document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // Every menu row is ROW px tall and starts after the top padding and border.
  const index = (element: Element) => Math.max(0, Array.prototype.indexOf.call(element.parentElement?.children ?? [], element))
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetTop', { configurable: true, get(this: HTMLElement) { return PAD + BORDER + ROW * index(this) } })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return ROW } })
  Object.defineProperty(dom.window.Element.prototype, 'scrollHeight', { configurable: true,
    get(this: Element) { return this.classList.contains('canvas-context-menu') ? 2 * (PAD + BORDER) + ROW * this.children.length : 0 } })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  // Padding and border are read back as authored; jsdom applies no stylesheet.
  vi.spyOn(dom.window, 'getComputedStyle').mockImplementation((element: Element) => ({
    paddingBottom: `${PAD}px`, borderTopWidth: `${BORDER}px`, borderBottomWidth: `${BORDER}px`,
  }) as unknown as CSSStyleDeclaration)
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blank('Context'), rect = node('rectangle', 10, 10, 40, 30)
  doc.nodes = { [rect.id]: rect }; doc.pages[0].children = [rect.id]
  // Enough other pages for the page picker to be enabled and to overflow a short window.
  for (let n = 2; n <= 9; n++) doc.pages.push({ id: `page-${n}`, name: `Page ${n}`, children: [], background: '#ffffff' })
  editor = new Editor(doc)
  editor.select([rect.id])
  document.body.append(document.createElement('div'))
  root = createRoot(document.body.firstElementChild as HTMLElement)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function openAt(height: number, pointerY = 600) {
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: height })
  await act(async () => {
    root.render(<CanvasContextMenu editor={editor} x={40} y={pointerY} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
  })
  return menu()
}
const contentHeight = (element: Element) => 2 * (PAD + BORDER) + ROW * element.children.length

test('a menu taller than the window ends on the bottom edge of its last whole row', async () => {
  const element = await openAt(316)
  // The mock pitch applies to top-level children. Separators inside a
  // command wrapper do not contribute a separate row.
  expect(element.querySelectorAll('[role="menuitem"]')).toHaveLength(28)
  expect(element.querySelectorAll(':scope > [role="separator"]')).toHaveLength(2)
  expect(contentHeight(element)).toBeGreaterThan(316)
  // 316 px window: the box is pinned 8 px from the top, leaving 300 px of room.
  expect(element.style.top).toBe('8px')
  // Rows end at 36, 66, …; the ninth ends at 276 and the tenth would need 306.
  expect(element.style.maxHeight).toBe(`${PAD + BORDER + ROW * 9 + PAD + 2 * BORDER}px`)
  expect(Number.parseFloat(element.style.maxHeight)).toBeLessThan(300)
})

test('a menu that fits its window is neither shortened nor moved', async () => {
  // Too tall for the room below the pointer: it slides up and is shown whole.
  const lifted = await openAt(1040)
  expect(lifted.style.top).toBe(`${1040 - contentHeight(lifted) - 8}px`)
  expect(lifted.style.maxHeight).toBe(`${contentHeight(lifted)}px`)
  // Room enough below the pointer: it stays there with the room it always had.
  const inPlace = await openAt(1040, 40)
  expect(inPlace.style.top).toBe('40px')
  expect(inPlace.style.maxHeight).toBe(`${1040 - 40 - 8}px`)
})

test('wholeRowsHeight cuts at the last row that fits and keeps a floor', () => {
  const rows = [6, 36, 66, 96, 126].map(top => ({ top, height: 30 }))
  expect(wholeRowsHeight(rows, 100, 0)).toBe(96)
  expect(wholeRowsHeight(rows, 96, 0)).toBe(96)
  expect(wholeRowsHeight(rows, 95, 0)).toBe(66)
  // The floor never overrides a whole-row cut inside a room that is tall enough.
  expect(wholeRowsHeight(rows, 177)).toBe(156)
  // A room too short for the floor keeps it; some clipping is then unavoidable.
  expect(wholeRowsHeight([{ top: 6, height: 200 }], 100, 160)).toBe(160)
  expect(wholeRowsHeight([{ top: 6, height: 400 }], 300)).toBe(160)
  expect(wholeRowsHeight([], 300)).toBe(160)
})

test('the page flyout ends on a whole row as well', async () => {
  const element = await openAt(200)
  const picker = element.querySelector<HTMLButtonElement>('[data-page-picker]')
  expect(picker?.disabled).toBe(false)
  await act(async () => { picker!.focus(); picker!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
  const flyout = document.querySelector<HTMLElement>('.canvas-context-submenu')
  expect(flyout).toBeTruthy()
  // Eight other pages and the New Page row.
  expect(flyout!.children.length).toBe(9)
  expect(flyout!.style.top).toBe('8px')
  // 200 px window leaves 184 px of room; five rows end at 156 and the sixth at 186.
  expect(flyout!.style.maxHeight).toBe(`${PAD + BORDER + ROW * 5 + PAD + 2 * BORDER}px`)
})
