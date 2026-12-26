// jsdom is a test-only runtime dependency.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NumberField, sliderDisplayValue, sliderEditedValue } from './fields'
import { SharedTooltipHost, sharedTooltipPosition, tooltipParts } from './shared-tooltip'

let dom: any, root: Root, host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  vi.useRealTimers()
  await act(async () => root.unmount())
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const settle = () => vi.advanceTimersByTimeAsync(420)

test('shared tooltip upgrades native titles, restores them and renders a kbd capsule', async () => {
  await act(async () => root.render(<>
    <SharedTooltipHost />
    <button type="button" title="Code block (B)">code</button>
  </>))
  const button = document.querySelector<HTMLButtonElement>('button')!
  await act(async () => button.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  await act(async () => { await settle() })
  const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!
  expect(tip.className).toContain('toolbar-tooltip')
  expect(tip.textContent).toBe('Code blockB')
  expect(tip.querySelector('kbd')?.textContent).toBe('B')
  expect(button.hasAttribute('title')).toBe(false)
  expect(button.dataset.sharedTooltipTitle).toBe('Code block (B)')
  expect(button.getAttribute('aria-describedby')).toBe(tip.id)

  await act(async () => button.dispatchEvent(new dom.window.MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })))
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  expect(button.getAttribute('title')).toBe('Code block (B)')
  expect(button.hasAttribute('aria-describedby')).toBe(false)
})

test('shared tooltip hands off immediately between adjacent controls', async () => {
  await act(async () => root.render(<>
    <SharedTooltipHost />
    <button type="button" title="Undo (⌘Z)">undo</button>
    <button type="button" title="Redo (⇧⌘Z)">redo</button>
  </>))
  const [first, second] = [...document.querySelectorAll<HTMLButtonElement>('button')]
  await act(async () => first.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
  await act(async () => { await settle() })
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Undo⌘Z')
  await act(async () => second.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: first })))
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Redo⇧⌘Z')
  expect(first.getAttribute('title')).toBe('Undo (⌘Z)')
})

test('shared tooltip tears down when its control becomes disabled mid-hover', async () => {
  await act(async () => root.render(<>
    <SharedTooltipHost />
    <button type="button" title="Undo (⌘Z)">undo</button>
  </>))
  const button = document.querySelector<HTMLButtonElement>('button')!
  await act(async () => button.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
  await act(async () => { await settle() })
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull()
  await act(async () => { button.disabled = true; await Promise.resolve() })
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
})

test('shared tooltip positions non-toolbar chrome buttons inside the viewport and restores title on leave and unmount', async () => {
  Object.defineProperty(dom.window, 'innerWidth', { value: 1200, configurable: true })
  Object.defineProperty(dom.window, 'innerHeight', { value: 800, configurable: true })
  await act(async () => root.render(<>
    <SharedTooltipHost />
    <header className="editor-header">
      <button type="button" data-testid="header-btn" title="Zoom to fit (⇧1)">100%</button>
    </header>
    <aside className="layers-panel">
      <button type="button" data-testid="layers-btn" title="Collapse layers (⌥L)">collapse</button>
    </aside>
    <aside className="inspector">
      <button type="button" data-testid="inspector-btn" title="Add fill">add</button>
    </aside>
  </>))

  const headerBtn = document.querySelector<HTMLButtonElement>('[data-testid="header-btn"]')!
  const layersBtn = document.querySelector<HTMLButtonElement>('[data-testid="layers-btn"]')!
  const inspectorBtn = document.querySelector<HTMLButtonElement>('[data-testid="inspector-btn"]')!

  // Near top edge -> flips below anchor
  vi.spyOn(headerBtn, 'getBoundingClientRect').mockReturnValue({
    left: 200, right: 260, top: 6, bottom: 32, width: 60, height: 26, x: 200, y: 6, toJSON() {},
  } as DOMRect)
  // Mid-left -> sits above anchor
  vi.spyOn(layersBtn, 'getBoundingClientRect').mockReturnValue({
    left: 40, right: 80, top: 300, bottom: 324, width: 40, height: 24, x: 40, y: 300, toJSON() {},
  } as DOMRect)
  // Near right edge -> clamped inside viewport
  vi.spyOn(inspectorBtn, 'getBoundingClientRect').mockReturnValue({
    left: 1160, right: 1192, top: 240, bottom: 264, width: 32, height: 24, x: 1160, y: 240, toJSON() {},
  } as DOMRect)

  const originalProtoRect = dom.window.HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('role') === 'tooltip') {
      return { left: 0, right: 120, top: 0, bottom: 28, width: 120, height: 28, x: 0, y: 0, toJSON() {} } as DOMRect
    }
    return originalProtoRect.call(this)
  })

  await act(async () => headerBtn.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
  await act(async () => { await settle() })
  let tip = document.querySelector<HTMLElement>('[role="tooltip"]')!
  expect(tip).not.toBeNull()
  expect(parseFloat(tip.style.left)).toBe(170) // 200 + (60 - 120)/2
  expect(parseFloat(tip.style.top)).toBe(40) // flips below: 32 + 8
  expect(headerBtn.hasAttribute('title')).toBe(false)

  // Warm handoff to Layers button -> sits above anchor
  await act(async () => layersBtn.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: headerBtn })))
  tip = document.querySelector<HTMLElement>('[role="tooltip"]')!
  expect(parseFloat(tip.style.left)).toBe(8) // clamped to margin 8
  expect(parseFloat(tip.style.top)).toBe(264) // 300 - 28 - 8
  expect(headerBtn.getAttribute('title')).toBe('Zoom to fit (⇧1)')
  expect(layersBtn.hasAttribute('title')).toBe(false)

  // Warm handoff to right-edge Inspector button -> clamped inside 1200px viewport
  await act(async () => inspectorBtn.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: layersBtn })))
  tip = document.querySelector<HTMLElement>('[role="tooltip"]')!
  expect(parseFloat(tip.style.left)).toBe(1072) // 1200 - 120 - 8
  expect(parseFloat(tip.style.top)).toBe(204) // 240 - 28 - 8
  expect(layersBtn.getAttribute('title')).toBe('Collapse layers (⌥L)')

  await act(async () => root.render(<>
    {false && <SharedTooltipHost />}
    <header className="editor-header">
      <button type="button" data-testid="header-btn" title="Zoom to fit (⇧1)">100%</button>
    </header>
    <aside className="layers-panel">
      <button type="button" data-testid="layers-btn" title="Collapse layers (⌥L)">collapse</button>
    </aside>
    <aside className="inspector">
      <button type="button" data-testid="inspector-btn" title="Add fill">add</button>
    </aside>
  </>))
  expect(inspectorBtn.isConnected).toBe(true)
  expect(inspectorBtn.getAttribute('title')).toBe('Add fill')
  expect(inspectorBtn.dataset.sharedTooltipTitle).toBeUndefined()
  expect(inspectorBtn.getAttribute('data-shared-tooltip-managed')).toBeNull()
})

test('tooltipParts only promotes shortcut-shaped suffixes', () => {
  expect(tooltipParts('Code block (B)')).toEqual({ label: 'Code block', shortcut: 'B' })
  expect(tooltipParts('撤销 (⌘Z)')).toEqual({ label: '撤销', shortcut: '⌘Z' })
  expect(tooltipParts('Hello (world)')).toEqual({ label: 'Hello (world)' })
  expect(tooltipParts('Plain')).toEqual({ label: 'Plain' })
})

test('shared tooltip avoids the import compatibility banner vertically instead of covering it', async () => {
  Object.defineProperty(dom.window, 'innerWidth', { value: 1440, configurable: true })
  Object.defineProperty(dom.window, 'innerHeight', { value: 900, configurable: true })
  await act(async () => root.render(<>
    <SharedTooltipHost />
    <aside className="import-notice"><span>已导入，可以继续编辑 · 3 项兼容提示</span></aside>
    <button type="button" title="117 (有未保存更改)">117</button>
  </>))
  const banner = document.querySelector<HTMLElement>('.import-notice')!
  const button = document.querySelector<HTMLButtonElement>('button')!
  vi.spyOn(banner, 'getBoundingClientRect').mockReturnValue({
    left: 12, right: 432, top: 52, bottom: 118, width: 420, height: 66, x: 12, y: 52, toJSON() {},
  } as DOMRect)
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
    left: 300, right: 390, top: 8, bottom: 34, width: 90, height: 26, x: 300, y: 8, toJSON() {},
  } as DOMRect)
  const originalProtoRect = dom.window.HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('role') === 'tooltip') {
      return { left: 0, right: 160, top: 0, bottom: 28, width: 160, height: 28, x: 0, y: 0, toJSON() {} } as DOMRect
    }
    return originalProtoRect.call(this)
  })

  await act(async () => button.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
  await act(async () => { await settle() })
  const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!
  expect(tip).not.toBeNull()
  expect(tip.style.visibility).not.toBe('hidden')
  const top = parseFloat(tip.style.top)
  expect(top).toBeGreaterThanOrEqual(118 + 8)
  expect(top + 28).toBeLessThanOrEqual(900 - 8)
})

test('sharedTooltipPosition keeps the default placement without banners and hides when fully blocked', () => {
  const anchor = { left: 300, right: 390, top: 8, bottom: 34, width: 90, height: 26 }
  expect(sharedTooltipPosition({ anchor, bubbleWidth: 160, bubbleHeight: 28, viewportWidth: 1440, viewportHeight: 900 }))
    .toEqual({ left: 265, top: 42 })
  const blocked = sharedTooltipPosition({
    anchor, bubbleWidth: 160, bubbleHeight: 28, viewportWidth: 320, viewportHeight: 120,
    obstacles: [{ left: 0, right: 320, top: 0, bottom: 120, width: 320, height: 120 }],
  })
  expect(blocked).toBeNull()
})

function ScaledSlider() {
  const [value, setValue] = useState(250)
  return <>
    <NumberField label="Blur" value={value} onChange={setValue} min={0} max={1000} sliderLabel="Blur slider" sliderScale={0.1} />
    <output data-testid="value">{value}</output>
  </>
}

test('#2736 the Sketch blur slider displays 0–100 while the authored value keeps its scale', async () => {
  await act(async () => root.render(<ScaledSlider />))
  const slider = document.querySelector<HTMLInputElement>('input[type="range"]')!
  expect(slider.min).toBe('0')
  expect(slider.max).toBe('100')
  expect(slider.value).toBe('25')
  // The displayed scale converts only on an actual edit, so existing authored
  // precision (including values that are not multiples of ten) is untouched.
  expect(sliderDisplayValue(250, 0.1)).toBe(25)
  expect(sliderDisplayValue(123.456, 0.1)).toBe(12.3456)
  expect(sliderEditedValue(12.3456, 0.1)).toBe(123.456)
  expect(sliderEditedValue(50, 0.1)).toBe(500)
  expect(sliderDisplayValue(250, 1)).toBe(250)
})

test.each(['blur','scroll','resize'])('#7817 %s cancels pending hover and IME Escape preserves a visible hint', async type => {
  await act(async () => root.render(<><SharedTooltipHost/><button title="Test">target</button></>))
  const button = host.querySelector('button')!
  const enter = () => button.dispatchEvent(new MouseEvent('pointerover', { bubbles:true }))
  await act(async () => {
    enter()
    const target = type === 'scroll' ? document : window
    target.dispatchEvent(new Event(type))
    await settle()
  })
  expect(document.querySelector('[role=tooltip]')).toBeNull()
  await act(async () => { enter(); await settle() })
  act(() => { button.dispatchEvent(new KeyboardEvent('keydown', { bubbles:true, key:'Escape', keyCode:229 })) })
  expect(document.querySelector('[role=tooltip]')).toBeTruthy()
  act(() => { button.dispatchEvent(new KeyboardEvent('keydown', { bubbles:true, key:'Escape' })) })
  expect(document.querySelector('[role=tooltip]')).toBeNull()
})
