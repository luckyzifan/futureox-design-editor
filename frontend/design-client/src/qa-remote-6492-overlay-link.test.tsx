// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { PrototypePlayer } from './PrototypePlayer'
import { stepPrototypeFrameState, type PrototypeState } from './prototype'

const renderedDocs = vi.hoisted(() => [] as DesignDocument[])
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument }) => {
    renderedDocs.push(props.document)
    return React.createElement('div', { 'data-testid': 'mock-kernel-surface' })
  },
}))
vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) => React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

let root: Root | undefined
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'light', sketchFrameOrder: 'ltr' })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: function (this: HTMLElement, options?: ScrollToOptions) {
      this.scrollLeft = options?.left ?? 0
      this.scrollTop = options?.top ?? 0
    },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
  renderedDocs.length = 0
  interfacePreference.reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function mount(doc: DesignDocument, startNode: string, onClose: () => void = () => {}) {
  await act(async () => {
    root?.render(React.createElement(PrototypePlayer, { document: doc, startNode, onClose }))
  })
}

function frame(name: string, x: number, y: number, width: number, height: number) {
  const item = node('frame', x, y, width, height)
  item.name = name
  return item
}

function rect(name: string, x: number, y: number, width: number, height: number) {
  const item = node('rectangle', x, y, width, height)
  item.name = name
  return item
}

test.each(['figma','sketch'] as const)('#6492 %s overlay text link tracks scroll and clips offscreen', async (mode) => {
  interfacePreference.set({ uiMode: mode })
  const doc = blank('Overlay Text Link')
  doc.schemaVersion = 39
  const home = frame('Home', 0, 0, 400, 300)
  const open = rect('Open Link Sheet', 10, 10, 100, 30)
  home.children = [open.id]
  const overlay = frame('Link Sheet', 400, 0, 320, 200)
  overlay.prototypeOverflow = 'vertical'
  overlay.clip = true
  const link = node('text', 20, 350, 120, 24)
  link.name = 'Linked text'
  link.text = 'Link here'
  link.textRuns = [{ start: 0, end: 9, link: 'https://example.com/' }]
  overlay.children = [link.id]
  doc.nodes = { [home.id]: home, [open.id]: open, [overlay.id]: overlay, [link.id]: link }
  doc.pages[0].children = [home.id, overlay.id]
  doc.prototype = { startNode: home.id, interactions: { [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }] } }
  await mount(doc, home.id)
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Link Sheet"]')?.click() })
  const overlayEl = host.querySelector<HTMLElement>('.prototype-overlay')
  expect(overlayEl).not.toBeNull()
  const hotspot = () => host.querySelector<HTMLButtonElement>('[data-testid="prototype-text-link-hotspot"]')!
  expect(hotspot()).not.toBeNull()
  const initial = { top: hotspot().style.top, clip: hotspot().style.clipPath }
  const wheel = new window.WheelEvent('wheel', { deltaY: 200, clientX: 10, clientY: 10, bubbles: true, cancelable: true })
  await act(async () => { overlayEl?.dispatchEvent(wheel) })
  const transformY = renderedDocs.at(-1)?.nodes[link.id]?.transform[5]
  const after = { top: hotspot().style.top, clip: hotspot().style.clipPath }
  console.log('OVERLAY_LINK_6492', JSON.stringify({ mode, initial, after, transformY, prevented: wheel.defaultPrevented }))
  expect(wheel.defaultPrevented).toBe(true)
  expect(transformY).toBe(176)
  expect(initial.top).toBe('350px')
  expect(initial.clip).toBe('inset(100%)')
  expect(after.top).toBe('176px')
  expect(after.clip).not.toBe('inset(100%)')
  expect(hotspot().dataset.linkUrl).toBe('https://example.com/')
})

test('#6492 rotated overlay text link follows the same matrix as its scene entry', async () => {
  const doc = blank('Rotated overlay link')
  doc.schemaVersion = 39
  const home = frame('Home', 0, 0, 400, 300)
  const open = rect('Open Rotated Sheet', 10, 10, 100, 30)
  home.children = [open.id]
  const overlay = frame('Rotated Sheet', 400, 0, 320, 200)
  overlay.prototypeOverflow = 'vertical'
  overlay.clip = true
  const link = node('text', 20, 350, 120, 24)
  link.name = 'Rotated link'
  link.text = 'Link here'
  link.transform = [0, 1, -1, 0, 120, 350]
  link.textRuns = [{ start: 0, end: 9, link: 'https://example.com/' }]
  overlay.children = [link.id]
  doc.nodes = { [home.id]: home, [open.id]: open, [overlay.id]: overlay, [link.id]: link }
  doc.pages[0].children = [home.id, overlay.id]
  doc.prototype = { startNode: home.id, interactions: { [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }] } }
  await mount(doc, home.id)
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Rotated Sheet"]')?.click() })
  const overlayEl = host.querySelector<HTMLElement>('.prototype-overlay')!
  const hotspot = () => host.querySelector<HTMLButtonElement>('[data-testid="prototype-text-link-hotspot"]')!
  const initial = { transform: hotspot().style.transform, clip: hotspot().style.clipPath }
  const wheel = new window.WheelEvent('wheel', { deltaY: 400, clientX: 10, clientY: 10, bubbles: true, cancelable: true })
  await act(async () => { overlayEl.dispatchEvent(wheel) })
  const transformY = renderedDocs.at(-1)?.nodes[link.id]?.transform[5]
  const after = { transform: hotspot().style.transform, clip: hotspot().style.clipPath, height: hotspot().style.height }
  console.log('ROTATED_OVERLAY_LINK_6492', JSON.stringify({initial,after,transformY}))
  expect(transformY).toBe(80)
  expect(initial.clip).toBe('inset(100%)')
  expect(initial.transform).toBe('matrix(0,1,-1,0,120,350)')
  expect(after.transform).toBe('matrix(0,1,-1,0,120,80)')
  expect(after.height).toBe('24px')
  expect(after.clip).not.toBe('inset(100%)')
})
