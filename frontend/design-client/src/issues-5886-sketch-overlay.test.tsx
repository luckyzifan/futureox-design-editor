// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defaultColorSettings } from './color'
import { figOverlayFrameSettings } from './fig-overlay-settings'
import { blank, node } from './model'
import { PrototypePlayer } from './PrototypePlayer'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { setSketchOverlay, writeSketchBackdrop } from './sketch-overlay'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))
vi.mock('./TransparentOverlay', () => ({ TransparentOverlay: () => null }))

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.restoreAllMocks()
})

function importedOverlayDoc(closeInteraction: 'CLOSE_ON_CLICK_OUTSIDE' | 'NONE') {
  const doc = blank(`Sketch imported overlay ${closeInteraction}`)
  doc.schemaVersion = 39
  const screen = node('frame', 0, 0, 300, 400); screen.name = 'Screen'
  const open = node('rectangle', 200, 300, 40, 30); open.name = 'Open'
  screen.children = [open.id]
  const overlay = node('frame', 400, 0, 100, 60); overlay.name = 'Imported Overlay'
  setSketchNodeBinding(doc, overlay, figOverlayFrameSettings, JSON.stringify({
    overlayPositionType: 'MANUAL',
    overlayBackgroundInteraction: closeInteraction,
    overlayBackgroundAppearance: { backgroundType: 'NONE' },
  }))
  doc.nodes = { [screen.id]: screen, [open.id]: open, [overlay.id]: overlay }
  doc.pages[0].children = [screen.id, overlay.id]
  doc.prototype = {
    startNode: screen.id,
    interactions: {
      [open.id]: [{
        trigger: 'click',
        actions: [{
          kind: 'overlay',
          target: overlay.id,
          overlayPosition: { origin: 'manual', x: -80, y: -100, padding: 0, background: true },
        }],
      }],
    },
  }
  return { doc, screen, open, overlay }
}

async function openOverlay(doc: ReturnType<typeof importedOverlayDoc>['doc'], screen: ReturnType<typeof importedOverlayDoc>['screen'], open: ReturnType<typeof importedOverlayDoc>['open'], overlay: ReturnType<typeof importedOverlayDoc>['overlay']) {
  await act(async () => {
    root.render(React.createElement(PrototypePlayer, { sketch: true, document: doc, startNode: screen.id, onClose: () => {} }))
  })
  const hotspot = host.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${open.id}"]`)!
  expect(hotspot).not.toBeNull()
  await act(async () => { hotspot.click() })
  const wrapper = host.querySelector<HTMLElement>(`[data-prototype-overlay="${overlay.id}"]`)!
  expect(wrapper).not.toBeNull()
  return { hotspot, wrapper }
}

describe('#5886 imported FIG overlays in Sketch playback', () => {
  test('honors MANUAL coordinates and closes on outside click for CLOSE_ON_CLICK_OUTSIDE', async () => {
    const { doc, screen, open, overlay } = importedOverlayDoc('CLOSE_ON_CLICK_OUTSIDE')
    const { hotspot, wrapper } = await openOverlay(doc, screen, open, overlay)
    const zoom = parseFloat(hotspot.style.width) / 40
    const positioned = wrapper.firstElementChild as HTMLElement
    expect(parseFloat(positioned.style.left)).toBeCloseTo((200 - 80) * zoom, 2)
    expect(parseFloat(positioned.style.top)).toBeCloseTo((300 - 100) * zoom, 2)
    expect(wrapper.getAttribute('data-overlay-close-outside')).toBe('true')
    await act(async () => { wrapper.click() })
    expect(host.querySelector(`[data-prototype-overlay="${overlay.id}"]`)).toBeNull()
  })

  test('keeps NONE non-dismissable on outside click', async () => {
    const { doc, screen, open, overlay } = importedOverlayDoc('NONE')
    const { wrapper } = await openOverlay(doc, screen, open, overlay)
    expect(wrapper.getAttribute('data-overlay-close-outside')).toBe('false')
    await act(async () => { wrapper.click() })
    expect(host.querySelector(`[data-prototype-overlay="${overlay.id}"]`)).not.toBeNull()
  })

  test('renders a Sketch overlay P3 backdrop with its authored color space', async () => {
    const doc = blank('Sketch P3 backdrop')
    doc.schemaVersion = 39
    doc.rasterProfile = 'figma'
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    const screen = node('frame', 0, 0, 300, 400); screen.name = 'Screen'
    const open = node('rectangle', 20, 30, 40, 30); open.name = 'Open'
    screen.children = [open.id]
    const overlay = node('frame', 400, 0, 100, 60); overlay.name = 'Overlay'
    doc.nodes = { [screen.id]: screen, [open.id]: open, [overlay.id]: overlay }
    doc.pages[0].children = [screen.id, overlay.id]
    setSketchOverlay(doc, overlay.id, 0)
    writeSketchBackdrop(doc, overlay, { color: 'color(display-p3 1 0.2 0.5)', opacity: 0.6, enabled: true })
    doc.prototype = {
      startNode: screen.id,
      interactions: { [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }] },
    }
    await act(async () => {
      root.render(React.createElement(PrototypePlayer, { sketch: true, document: doc, startNode: screen.id, onClose: () => {} }))
    })
    const hotspot = host.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${open.id}"]`)!
    await act(async () => { hotspot.click() })
    const wrapper = host.querySelector<HTMLElement>(`[data-prototype-overlay="${overlay.id}"]`)!
    expect(wrapper).not.toBeNull()
    expect(wrapper.style.background).toBe('color(display-p3 1 0.2 0.5 / 0.6)')
  })
})
