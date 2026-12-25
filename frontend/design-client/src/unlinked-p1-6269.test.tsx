// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFloatingPanelOffset, useFloatingPanelOffset } from './floating-panel-position'
import { interfacePreference } from './interface-preference'

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const cleanups: (() => void | Promise<void>)[] = []
const originalRect = HTMLElement.prototype.getBoundingClientRect

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  interfacePreference.reset()
  document.documentElement.removeAttribute('data-interface-scale')
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  setViewport(1024, 768)
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  document.body.innerHTML = ''
  localStorage.clear()
  interfacePreference.reset()
  document.documentElement.removeAttribute('data-interface-scale')
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  setViewport(1024, 768)
  vi.restoreAllMocks()
})

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

function styleOffset(element: HTMLElement) {
  const match = /translate\(([-0-9.eE]+)px,\s*([-0-9.eE]+)px\)/.exec(element.style.transform)
  if (match) return { x: Number(match[1]), y: Number(match[2]) }
  return { x: Number.parseFloat(element.style.left) || 0, y: Number.parseFloat(element.style.top) || 0 }
}

function mockPanelRect(input: { baseLeft: number; baseTop: number; width: number; height: number; scale?: number; offsetScale?: number; headerHeight?: number }) {
  const scale = input.scale ?? 1
  const offsetScale = input.offsetScale ?? 1
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.testid === 'panel') {
      const offset = styleOffset(this)
      const left = input.baseLeft + offset.x * offsetScale
      const top = input.baseTop + offset.y * offsetScale
      return rect(left, top, input.width * scale, input.height * scale)
    }
    if (this.tagName === 'HEADER') return rect(0, 0, 100, (input.headerHeight ?? 32) * scale)
    return originalRect.call(this)
  })
}

function Harness({ storageKey, insideShell = false, mode = 'transform', autoDocked = false }: {
  storageKey: string; insideShell?: boolean; mode?: 'transform' | 'left'; autoDocked?: boolean
}) {
  const panelDrag = useFloatingPanelOffset(storageKey, autoDocked)
  const style = mode === 'transform'
    ? { transform: `translate(${panelDrag.offset.x}px, ${panelDrag.offset.y}px)` }
    : { position: 'fixed' as const, left: panelDrag.offset.x, top: panelDrag.offset.y }
  const panel = <section data-testid="panel" role="dialog" style={style}>
    <header {...panelDrag.dragHandleProps}>Drag panel</header>
    <output data-testid="offset" data-x={panelDrag.offset.x} data-y={panelDrag.offset.y} />
  </section>
  return insideShell ? <div className="editor-shell">{panel}</div> : panel
}

function render(element: React.ReactNode): Root {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  cleanups.push(() => act(() => root.unmount()))
  return root
}

function offset() {
  const output = document.querySelector<HTMLElement>('[data-testid="offset"]') as HTMLElement
  return { x: Number(output.dataset.x), y: Number(output.dataset.y) }
}

function fire(target: EventTarget, type: string, init: { pointerId?: number; x?: number; y?: number; button?: number } = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, {
    pointerId: init.pointerId ?? 1,
    clientX: init.x ?? 0,
    clientY: init.y ?? 0,
    button: init.button ?? 0,
    isPrimary: true,
  })
  target.dispatchEvent(event)
  return event
}

function header() {
  return document.querySelector<HTMLElement>('[data-testid="panel"] header') as HTMLElement
}

test('#6269 persisted off-screen offsets clamp to the panel size and viewport on mount and persist the recovery', () => {
  setViewport(800, 600)
  const key = 'futureox.test.floating.initial'
  localStorage.setItem(key, JSON.stringify({ x: -3500, y: 3500 }))
  expect(readFloatingPanelOffset(key)).toEqual({ x: -800, y: 600 })
  mockPanelRect({ baseLeft: 300, baseTop: 200, width: 280, height: 200 })
  render(<Harness storageKey={key} />)
  expect(offset()).toEqual({ x: -292, y: 192 })
  const panel = document.querySelector<HTMLElement>('[data-testid="panel"]') as HTMLElement
  const box = panel.getBoundingClientRect()
  expect(box.left).toBeGreaterThanOrEqual(8)
  expect(box.top).toBeGreaterThanOrEqual(8)
  expect(box.right).toBeLessThanOrEqual(800 - 8)
  expect(box.bottom).toBeLessThanOrEqual(600 - 8)
  expect(JSON.parse(localStorage.getItem(key) ?? '{}')).toEqual({ x: -292, y: 192 })
})

test('#6269 tall panels keep their header inside the viewport instead of disappearing', () => {
  setViewport(800, 400)
  const key = 'futureox.test.floating.tall'
  localStorage.setItem(key, JSON.stringify({ x: 0, y: 350 }))
  mockPanelRect({ baseLeft: 100, baseTop: 100, width: 280, height: 600, headerHeight: 32 })
  render(<Harness storageKey={key} />)
  expect(offset().y).toBe(260)
  const panel = document.querySelector<HTMLElement>('[data-testid="panel"]') as HTMLElement
  const box = panel.getBoundingClientRect()
  expect(box.top).toBeGreaterThanOrEqual(8)
  expect(box.top + 32).toBeLessThanOrEqual(400 - 8)
})

test('#6269 drag clamps inside the viewport, commits on release and re-clamps on window resize', () => {
  setViewport(800, 600)
  const key = 'futureox.test.floating.drag'
  mockPanelRect({ baseLeft: 100, baseTop: 100, width: 280, height: 200 })
  render(<Harness storageKey={key} />)
  expect(offset()).toEqual({ x: 0, y: 0 })
  act(() => { fire(header(), 'pointerdown', { pointerId: 1, x: 120, y: 110 }) })
  act(() => { fire(window, 'pointermove', { pointerId: 1, x: 2000, y: 2000 }) })
  expect(offset()).toEqual({ x: 412, y: 292 })
  act(() => { fire(window, 'pointerup', { pointerId: 1, x: 2000, y: 2000 }) })
  expect(JSON.parse(localStorage.getItem(key) ?? '{}')).toEqual({ x: 412, y: 292 })

  setViewport(500, 400)
  act(() => { window.dispatchEvent(new Event('resize')) })
  expect(offset()).toEqual({ x: 112, y: 92 })
  expect(JSON.parse(localStorage.getItem(key) ?? '{}')).toEqual({ x: 112, y: 92 })
})

test('#6269 blur, lostpointercapture and Escape clean up dragging state and listeners', () => {
  setViewport(800, 600)
  const key = 'futureox.test.floating.cleanup'
  mockPanelRect({ baseLeft: 100, baseTop: 100, width: 280, height: 200 })
  render(<Harness storageKey={key} />)

  act(() => { fire(header(), 'pointerdown', { pointerId: 1, x: 100, y: 100 }) })
  expect(header().getAttribute('data-dragging')).toBe('true')
  act(() => { fire(window, 'pointermove', { pointerId: 1, x: 150, y: 130 }) })
  expect(offset()).toEqual({ x: 50, y: 30 })
  act(() => { window.dispatchEvent(new Event('blur')) })
  expect(header().hasAttribute('data-dragging')).toBe(false)
  act(() => { fire(window, 'pointermove', { pointerId: 1, x: 300, y: 300 }) })
  expect(offset()).toEqual({ x: 50, y: 30 })

  act(() => { fire(header(), 'pointerdown', { pointerId: 2, x: 100, y: 100 }) })
  act(() => { fire(window, 'pointermove', { pointerId: 2, x: 140, y: 120 }) })
  expect(offset()).toEqual({ x: 90, y: 50 })
  const keyEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { window.dispatchEvent(keyEvent) })
  expect(keyEvent.defaultPrevented).toBe(true)
  expect(header().hasAttribute('data-dragging')).toBe(false)
  expect(offset()).toEqual({ x: 50, y: 30 })
  act(() => { fire(window, 'pointermove', { pointerId: 2, x: 300, y: 300 }) })
  expect(offset()).toEqual({ x: 50, y: 30 })

  act(() => { fire(header(), 'pointerdown', { pointerId: 3, x: 100, y: 100 }) })
  act(() => { fire(window, 'pointermove', { pointerId: 3, x: 110, y: 110 }) })
  expect(offset()).toEqual({ x: 60, y: 40 })
  act(() => { fire(header(), 'lostpointercapture', { pointerId: 3 }) })
  expect(header().hasAttribute('data-dragging')).toBe(false)
  act(() => { fire(window, 'pointermove', { pointerId: 3, x: 300, y: 300 }) })
  expect(offset()).toEqual({ x: 60, y: 40 })
})

test('#6269 reentrant pointerdowns stop the previous drag and leave no captured window listeners behind', () => {
  setViewport(800, 600)
  const key = 'futureox.test.floating.reentrant'
  mockPanelRect({ baseLeft: 100, baseTop: 100, width: 280, height: 200 })
  render(<Harness storageKey={key} />)
  const addSpy = vi.spyOn(window, 'addEventListener')
  const removeSpy = vi.spyOn(window, 'removeEventListener')
  const types = new Set(['pointermove', 'pointerup', 'pointercancel', 'blur', 'lostpointercapture'])
  act(() => { fire(header(), 'pointerdown', { pointerId: 4, x: 100, y: 100 }) })
  act(() => { fire(window, 'pointermove', { pointerId: 4, x: 120, y: 110 }) })
  expect(offset()).toEqual({ x: 20, y: 10 })
  act(() => { fire(header(), 'pointerdown', { pointerId: 5, x: 120, y: 110 }) })
  act(() => { fire(window, 'pointermove', { pointerId: 4, x: 300, y: 300 }) })
  expect(offset()).toEqual({ x: 20, y: 10 })
  act(() => { fire(window, 'pointermove', { pointerId: 5, x: 150, y: 130 }) })
  expect(offset()).toEqual({ x: 50, y: 30 })
  act(() => { fire(window, 'pointerup', { pointerId: 5, x: 150, y: 130 }) })
  expect(header().hasAttribute('data-dragging')).toBe(false)
  const count = (spy: typeof addSpy) => spy.mock.calls.filter(call => types.has(String(call[0])) && call[2] === true).length
  expect(count(addSpy)).toBeGreaterThan(0)
  expect(count(removeSpy)).toBe(count(addSpy))
})

test('#6269 drag delta follows the interface scale inside the zoomed shell but stays 1:1 for body portals', () => {
  setViewport(1200, 800)
  document.documentElement.setAttribute('data-interface-scale', '1.5')
  document.documentElement.style.setProperty('--workspace-ui-scale', '1.5')
  interfacePreference.set({ interfaceScale: 1.5 })
  const key = 'futureox.test.floating.scale'
  mockPanelRect({ baseLeft: 200, baseTop: 150, width: 280, height: 200, scale: 1.5, offsetScale: 1.5 })
  render(<Harness storageKey={key} insideShell />)
  act(() => { fire(header(), 'pointerdown', { pointerId: 1, x: 100, y: 100 }) })
  act(() => { fire(window, 'pointermove', { pointerId: 1, x: 160, y: 130 }) })
  expect(offset().x).toBeCloseTo(40, 6)
  expect(offset().y).toBeCloseTo(20, 6)
  act(() => { fire(window, 'pointerup', { pointerId: 1, x: 160, y: 130 }) })
})

test('#6269 body-portaled CSS-scaled panels keep 1:1 pointer tracking and viewport clamping', () => {
  setViewport(1200, 800)
  document.documentElement.setAttribute('data-interface-scale', '1.5')
  document.documentElement.style.setProperty('--workspace-ui-scale', '1.5')
  interfacePreference.set({ interfaceScale: 1.5 })
  const key = 'futureox.test.floating.portal'
  mockPanelRect({ baseLeft: 200, baseTop: 150, width: 280, height: 200, scale: 1.5, offsetScale: 1 })
  render(<Harness storageKey={key} mode="left" />)
  act(() => { fire(header(), 'pointerdown', { pointerId: 1, x: 100, y: 100 }) })
  act(() => { fire(window, 'pointermove', { pointerId: 1, x: 160, y: 130 }) })
  expect(offset()).toEqual({ x: 60, y: 30 })
  act(() => { fire(window, 'pointermove', { pointerId: 1, x: 2000, y: 2000 }) })
  // Visual width is 280 * 1.5 = 420; max left is 1200 - 8 - 420 = 772.
  // Visual height is 200 * 1.5 = 300; max top is 800 - 8 - 300 = 492.
  expect(offset().x).toBe(572)
  expect(offset().y).toBe(342)
  act(() => { fire(window, 'pointerup', { pointerId: 1, x: 2000, y: 2000 }) })
})


test('#6644 auto-docked zero offset does not persist a correction from the old dock on resize', () => {
  setViewport(1200,800)
  const key='futureox.test.floating.autodock'
  const geometry={baseLeft:900,baseTop:500,width:252,height:200}
  mockPanelRect(geometry)
  const root=render(<Harness storageKey={key} autoDocked />)
  expect(offset()).toEqual({x:0,y:0})
  setViewport(560,420)
  act(()=>window.dispatchEvent(new Event('resize')))
  expect(offset()).toEqual({x:0,y:0})
  expect(localStorage.getItem(key)).toBeNull()
  geometry.baseLeft=300;geometry.baseTop=212
  act(()=>root.render(<Harness storageKey={key} autoDocked/>))
  const panel=document.querySelector<HTMLElement>('[data-testid="panel"]')!
  expect(panel.getBoundingClientRect().left).toBe(300)
  expect(panel.getBoundingClientRect().top).toBe(212)
  act(()=>fire(header(),'pointerdown',{pointerId:9,x:320,y:230}))
  act(()=>fire(window,'pointermove',{pointerId:9,x:240,y:190}))
  act(()=>fire(window,'pointerup',{pointerId:9,x:240,y:190}))
  expect(offset()).toEqual({x:-80,y:-40})
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({x:-80,y:-40})
  setViewport(400,350)
  act(()=>window.dispatchEvent(new Event('resize')))
  expect(panel.getBoundingClientRect().right).toBeLessThanOrEqual(392)
  expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(342)
  expect(offset()).not.toEqual({x:0,y:0})
})
