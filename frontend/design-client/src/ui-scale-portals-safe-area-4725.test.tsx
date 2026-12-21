// #4725: interface scale 75%/150%. Body-portaled menus are scaled around their
// top-left anchor by styles.css, so their JS must convert anchor offsets,
// viewport clamps and maxHeight into the scaled visual space, and the macOS
// traffic-light inset must stay physical. jsdom has no layout engine, so rects
// and content metrics come from prototype mocks; no pixel claim is made here.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import CanvasContextMenu from './CanvasContextMenu'
import { AnchoredMenu } from './anchored-menu'
import { FigmaFontPicker } from './FigmaFontPicker'
import { InlineColorDialog } from './ColorPickerPopover'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { installDom, installTestGlobals } from './test-dom'

// React binds its input-event mode to the document present at import time, so a
// DOM must exist before the first import below (same bootstrap as the mounted
// popover tests; it is closed immediately after).
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrap.window.close()

vi.mock('./kernel/Surface', () => ({
  KernelSurface() {
    return <div data-testid="mock-kernel-surface" />
  },
}))

const ROW = 30, PAD = 5, BORDER = 1
let dom: ReturnType<typeof installDom>, root: Root, mount: HTMLElement, editor: Editor

function setScale(scale: number | null) {
  const rootStyle = document.documentElement.style
  if (scale === null) {
    document.documentElement.removeAttribute('data-interface-scale')
    rootStyle.removeProperty('--workspace-ui-scale')
  } else {
    document.documentElement.setAttribute('data-interface-scale', String(scale))
    rootStyle.setProperty('--workspace-ui-scale', String(scale))
  }
}

function setViewport(width: number, height: number) {
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: height })
}

function mockMenuRows() {
  // Every menu row is ROW px tall after the top padding and border; the menu
  // scrolls its full content height like a menu taller than the window.
  const index = (element: Element) => Math.max(0, Array.prototype.indexOf.call(element.parentElement?.children ?? [], element))
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetTop', { configurable: true, get(this: HTMLElement) { return PAD + BORDER + ROW * index(this) } })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return ROW } })
  Object.defineProperty(dom.window.Element.prototype, 'scrollHeight', { configurable: true,
    get(this: Element) { return this.classList.contains('canvas-context-menu') ? 2 * (PAD + BORDER) + ROW * this.children.length : 0 } })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  vi.spyOn(dom.window, 'getComputedStyle').mockImplementation((element: Element) => ({
    paddingBottom: `${PAD}px`, borderTopWidth: `${BORDER}px`, borderBottomWidth: `${BORDER}px`,
  }) as unknown as CSSStyleDeclaration)
}

const contextMenu = () => document.querySelector<HTMLElement>('.canvas-context-menu:not(.canvas-context-submenu)')
const colorPopover = () => document.querySelector<HTMLElement>('.property-color-popover')
const fontPopover = () => document.querySelector<HTMLElement>('.figma-font-popover')
const fileMenu = () => document.querySelector<HTMLElement>('.file-menu')

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node',
    'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'localStorage',
  ])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  setViewport(1280, 900)
  setScale(null)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Scale portals'), item = node('rectangle', 10, 10, 40, 30)
  doc.nodes = { [item.id]: item }
  doc.pages[0].children = [item.id]
  editor = new Editor(doc)
  editor.select([item.id])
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
  vi.restoreAllMocks()
})

test('at 150% the canvas context menu clamps its visual height inside the window', async () => {
  setViewport(1280, 900)
  setScale(1.5)
  mockMenuRows()
  await act(async () => {
    root.render(<CanvasContextMenu editor={editor} x={920} y={760} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
  })
  const menu = contextMenu()
  expect(menu).toBeTruthy()
  const element = menu as HTMLElement
  // The clamp reserves the menu's scaled visual size, and the room below the
  // fixed top converts into layout pixels, so the rendered box ends at the
  // window's bottom margin instead of running 1.5x past it (#4725).
  const top = Number.parseFloat(element.style.top)
  const maxHeight = Number.parseFloat(element.style.maxHeight)
  expect(top + maxHeight * 1.5).toBeLessThanOrEqual(900 - 8)
  expect(top).toBe(8)
})

test('at interface scale 1 the canvas context menu geometry is unchanged', async () => {
  setViewport(1280, 900)
  mockMenuRows()
  await act(async () => {
    root.render(<CanvasContextMenu editor={editor} x={920} y={760} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
  })
  const unscaled = contextMenu() as HTMLElement
  const baseline = { left: unscaled.style.left, top: unscaled.style.top, maxHeight: unscaled.style.maxHeight }
  expect(Number.parseFloat(baseline.top) + Number.parseFloat(baseline.maxHeight)).toBeLessThanOrEqual(900 - 8)
  await act(async () => root.unmount())
  // The declared attribute must be a no-op, exactly like the absent one.
  setScale(1)
  root = createRoot(mount)
  await act(async () => {
    root.render(<CanvasContextMenu editor={editor} x={920} y={760} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
  })
  const declared = contextMenu() as HTMLElement
  expect(declared.style.left).toBe(baseline.left)
  expect(declared.style.top).toBe(baseline.top)
  expect(declared.style.maxHeight).toBe(baseline.maxHeight)
})

test('at 150% the color popover docks fully left of the inspector and fits the window', async () => {
  setViewport(1440, 900)
  setScale(1.5)
  const trigger = document.createElement('button')
  document.body.append(trigger)
  trigger.getBoundingClientRect = () => rect(1100, 8, 120, 32)
  // A real right-hand inspector: full-bleed, narrower than half the window.
  const inspector = document.createElement('div')
  inspector.className = 'properties-workspace'
  document.body.append(inspector)
  inspector.getBoundingClientRect = () => rect(1047, 52, 393, 840)
  Object.defineProperty(dom.window.Element.prototype, 'scrollHeight', { configurable: true,
    get(this: Element) { return this.classList.contains('property-color-popover') ? 600 : 0 } })
  await act(async () => {
    root.render(<InlineColorDialog trigger={{ current: trigger }} color="#123456" onCommit={() => {}} onCancel={() => {}} onSample={() => {}} />)
  })
  const popover = colorPopover() as HTMLElement
  expect(popover).toBeTruthy()
  // The 252px panel renders 378px wide at 150%; its right edge must stay left
  // of the inspector edge, which the unscaled 252px reservation misses (#4725).
  const left = Number.parseFloat(popover.style.left)
  expect(left + 252 * 1.5).toBeLessThanOrEqual(1047)
  // The viewport cap divides back into layout pixels so the visual bottom,
  // not the layout one, lands on the window margin.
  const top = Number.parseFloat(popover.style.top)
  const maxHeight = Number.parseFloat(popover.style.maxHeight)
  expect(top + maxHeight * 1.5).toBeLessThanOrEqual(900 - 8)
})

test('at 150% the font picker anchors beside the trigger with its visual width', async () => {
  setViewport(1440, 900)
  setScale(1.5)
  await act(async () => {
    root.render(<FigmaFontPicker editor={editor} activeFontId="" activeWeight={400}
      onSelectResolved={() => {}} onImportFiles={() => {}} />)
  })
  const trigger = mount.querySelector<HTMLElement>('[data-testid="figma-font-picker-trigger"]')
  expect(trigger).toBeTruthy()
  const triggerEl = trigger as HTMLElement
  triggerEl.getBoundingClientRect = () => rect(1070, 240, 170, 32)
  await act(async () => { triggerEl.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
  const popover = fontPopover() as HTMLElement
  expect(popover).toBeTruthy()
  // The 300px popover renders 450px wide at 150%; anchoring with the unscaled
  // width parks its right edge 157px over the inspector (#4725).
  expect(Number.parseFloat(popover.style.left)).toBe(1070 - 16 - 300 * 1.5)
  // It flips above because its visual height no longer fits below the trigger.
  expect(Number.parseFloat(popover.style.top)).toBe(900 - 8 - 430 * 1.5)
})

test('at 150% the file menu converts its room into an unscaled maxHeight', async () => {
  setViewport(1280, 900)
  setScale(1.5)
  const anchor = document.createElement('button')
  document.body.append(anchor)
  anchor.getBoundingClientRect = () => rect(12, 8, 32, 28)
  const originalRect = dom.window.HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('file-menu')) return rect(12, 44, 220, 150)
    return originalRect.call(this)
  })
  await act(async () => {
    root.render(
      <div className="file-menu-layer">
        <AnchoredMenu anchor={anchor} className="file-menu" prefer="below" role="menu" label="File">
          <button type="button">New</button>
        </AnchoredMenu>
      </div>,
    )
  })
  const menu = fileMenu() as HTMLElement
  expect(menu).toBeTruthy()
  expect(menu.style.top).toBe('44px')
  // Room below the fixed top is visual; the CSS maxHeight is layout pixels,
  // so the unconverted room renders 1.5x past the window edge (#4725).
  const top = Number.parseFloat(menu.style.top)
  const maxHeight = Number.parseFloat(menu.style.maxHeight)
  expect(top + maxHeight * 1.5).toBeLessThanOrEqual(900 - 8)
})

test('the hiddenInset header inset divides by the interface scale so 75% keeps the physical clearance', () => {
  // At 75% the zoomed shell renders 80 layout px as 60 physical px, which
  // intrudes into the macOS traffic lights (< 72px). Both inset rules must
  // divide by --workspace-ui-scale to keep 80 physical px (#4725).
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  const inset = 'calc(80px / var(--workspace-ui-scale, 1))'
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  expect(css).toMatch(new RegExp(`\\.editor-shell\\[data-window-controls="inset"\\] > \\.editor-header \\{\\s*padding-left: ${escape(inset)};`))
  expect(css).toContain(`.editor-shell[data-ui-mode="sketch"][data-window-controls="inset"] > .editor-header { padding-left: ${inset}; }`)
})
