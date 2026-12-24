// Regression contract for #6116: a nested vertical list at its end/start keeps
// consuming pure vertical wheel input while the pointer remains inside it.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { PrototypePlayer } from './PrototypePlayer'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'HTMLSelectElement', 'HTMLDetailsElement', 'HTMLCanvasElement', 'SVGElement', 'Element',
  'Node', 'Event', 'WheelEvent', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'InputEvent',
  'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage',
  'crypto', 'DOMRect', 'getComputedStyle',
] as const

let dom: ReturnType<typeof installDom> | null = null
let root: Root | null = null
let mount: HTMLDivElement | null = null

beforeEach(() => {
  dom = installDom(DOM_GLOBALS, '<!doctype html><html><body><div id="root"></div></body></html>')
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 1200 })
  const matchMedia = (media: string) => ({
    matches: false, media, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })
  Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: matchMedia })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    matchMedia,
  })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} })
  mount = document.getElementById('root') as HTMLDivElement
  root = createRoot(mount)
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = null
  mount = null
  interfacePreference.reset()
  dom?.window.close()
  dom = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#6116 vertical nested list consumes wheel at both ends and releases outside', async () => {
  const doc = blank('Nested Scroll 6116')
  doc.schemaVersion = 39
  const screen = node('frame', 0, 0, 320, 700)
  screen.name = 'Screen'
  screen.prototypeOverflow = 'vertical'
  screen.clip = true
  screen.fills = [paint('#ffffff')]
  const list = node('frame', 124, 186, 166, 92)
  list.name = 'List'
  list.prototypeOverflow = 'vertical'
  list.clip = true
  list.fills = [paint('#eeeeee')]
  const items = [0, 1, 2].map(index => {
    const item = node('rectangle', 0, index * 94, 166, 90)
    item.name = `Item ${index}`
    item.fills = [paint(index === 2 ? '#00aa00' : '#333333')]
    return item
  })
  const spacer = node('rectangle', 0, 720, 320, 700)
  spacer.name = 'Spacer'
  spacer.fills = [paint('#cccccc')]
  list.children = items.map(item => item.id)
  screen.children = [list.id, spacer.id]
  for (const item of [screen, list, ...items, spacer]) doc.nodes[item.id] = item
  doc.pages[0].children = [screen.id]
  doc.prototype = { startNode: screen.id, interactions: {} }

  await act(async () => {
    root!.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={screen.id} onClose={() => {}} />)
  })
  const host = mount!.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
  const wheel = (clientX: number, clientY: number, deltaY: number) => {
    const event = new dom!.window.WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX, clientY, deltaY,
    })
    host.dispatchEvent(event)
    return event
  }
  // Inside list, first and subsequent same-direction wheel gestures are consumed.
  expect(wheel(207, 232, 500).defaultPrevented).toBe(true)
  expect(wheel(207, 232, 500).defaultPrevented).toBe(true)
  // Return to the top, then keep scrolling up inside the list: still consumed.
  expect(wheel(207, 232, -500).defaultPrevented).toBe(true)
  expect(wheel(207, 232, -500).defaultPrevented).toBe(true)
  // Same gesture outside the list targets the parent screen and is not swallowed.
  expect(wheel(20, 20, 500).defaultPrevented).toBe(false)
})
