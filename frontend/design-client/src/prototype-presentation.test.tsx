import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint, validateDocument } from './model'
import { PrototypePlayer } from './PrototypePlayer'
import {
  computeStickyScreenTop,
  formatOverlayBackdropCss,
  prototypeStickyViews,
  readOverlayBackdropConfig,
  readPrototypeDevicePreset,
  readPrototypeScrollBehavior,
  resolveDeviceFrame,
  smartAnimateMatchedLayers,
  writeOverlayBackdropConfig,
  writePrototypeDevicePreset,
  writePrototypeScrollBehavior,
} from './prototype-presentation'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: ({ width, height }: { width: number; height: number }) =>
    React.createElement('canvas', { 'data-testid': 'mock-kernel-surface', width, height }),
}))

const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.splice(0).forEach(fn => fn())
  vi.unstubAllGlobals()
})

describe('Sticky scroll behavior & splitting', () => {
  test('computeStickyScreenTop pins at viewport top and releases at container bottom', () => {
    // Before scrolling to natural top (y=120): scrolls naturally
    expect(computeStickyScreenTop(120, 500, 40)).toBe(80)
    // While between natural top (120) and container bottom limit (500): pinned at 0
    expect(computeStickyScreenTop(120, 500, 120)).toBe(0)
    expect(computeStickyScreenTop(120, 500, 320)).toBe(0)
    // Past maxTop (500): pushed up out of viewport by container bottom
    expect(computeStickyScreenTop(120, 500, 540)).toBe(-40)
  })

  test('writePrototypeScrollBehavior persists scroll/fixed/sticky and passes validateDocument', () => {
    const doc = blank('sticky-doc')
    doc.schemaVersion = 12
    const frame = node('frame', 0, 0, 390, 844)
    frame.prototypeOverflow = 'vertical'
    const header = node('rectangle', 0, 120, 390, 56)
    header.name = 'Sticky Header'
    const body = node('rectangle', 0, 200, 390, 1200)
    frame.children = [header.id, body.id]
    doc.nodes = { [frame.id]: frame, [header.id]: header, [body.id]: body }
    doc.pages[0].children = [frame.id]

    expect(readPrototypeScrollBehavior(doc, header)).toBe('scroll')

    writePrototypeScrollBehavior(doc, header, 'sticky')
    expect(readPrototypeScrollBehavior(doc, header)).toBe('sticky')
    expect(header.fixedToViewport).toBeUndefined()
    expect(validateDocument(structuredClone(doc))).toBeTruthy()

    const split = prototypeStickyViews(doc, doc, frame.id, true, false)
    expect(split).not.toBeNull()
    expect(split!.layers).toHaveLength(1)
    expect(split!.layers[0].id).toBe(header.id)
    expect(split!.layers[0].naturalTop).toBeCloseTo(120, 4)
    expect(split!.main.nodes[header.id].visible).toBe(false)
    expect(split!.layers[0].document.nodes[header.id].visible).toBe(true)

    writePrototypeScrollBehavior(doc, header, 'fixed')
    expect(readPrototypeScrollBehavior(doc, header)).toBe('fixed')
    expect(header.fixedToViewport).toBe(true)
    expect(validateDocument(structuredClone(doc))).toBeTruthy()

    writePrototypeScrollBehavior(doc, header, 'scroll')
    expect(readPrototypeScrollBehavior(doc, header)).toBe('scroll')
    expect(header.fixedToViewport).toBeUndefined()
    expect(header.bindings).toBeUndefined()
  })
})

describe('Smart Animate matching, overlay backdrop & device frame presets', () => {
  test('smartAnimateMatchedLayers identifies shared layer names across two frames', () => {
    const doc = blank('smart-animate')
    const frameA = node('frame', 0, 0, 390, 844)
    const frameB = node('frame', 500, 0, 390, 844)
    const heroA = node('rectangle', 20, 40, 120, 80); heroA.name = 'Hero Card'
    const badgeA = node('ellipse', 20, 140, 32, 32); badgeA.name = 'Avatar'
    const onlyA = node('rectangle', 20, 200, 100, 20); onlyA.name = 'Intro Copy'
    const heroB = node('rectangle', 20, 120, 350, 200); heroB.name = 'Hero Card'
    const badgeB = node('ellipse', 300, 40, 48, 48); badgeB.name = 'Avatar'
    const onlyB = node('rectangle', 20, 360, 200, 40); onlyB.name = 'CTA Button'
    frameA.children = [heroA.id, badgeA.id, onlyA.id]
    frameB.children = [heroB.id, badgeB.id, onlyB.id]
    doc.nodes = Object.fromEntries([frameA, frameB, heroA, badgeA, onlyA, heroB, badgeB, onlyB].map(n => [n.id, n]))
    doc.pages[0].children = [frameA.id, frameB.id]

    const match = smartAnimateMatchedLayers(doc, frameA.id, frameB.id)
    expect(match.matchedNames).toEqual(['Hero Card', 'Avatar'])
    expect(match.onlyInFrom).toEqual(['Intro Copy'])
    expect(match.onlyInTo).toEqual(['CTA Button'])
  })

  test('excludes duplicate siblings, different shapes, and layers under unmatched parents from the match count', () => {
    const doc = blank('smart-animate-ambiguous')
    const source = node('frame', 0, 0, 200, 200)
    const destination = node('frame', 300, 0, 200, 200)
    const oldParent = node('group'); oldParent.name = 'Source group'
    const newParent = node('group'); newParent.name = 'Destination group'
    const rectangle = node('rectangle'); rectangle.name = 'Badge'
    const ellipse = node('ellipse'); ellipse.name = 'Badge'
    const oldNested = node('rectangle'); oldNested.name = 'Nested title'
    const newNested = node('rectangle'); newNested.name = 'Nested title'
    const oldDuplicate = node('rectangle'); oldDuplicate.name = 'Card'
    const oldSibling = node('rectangle'); oldSibling.name = 'Card'
    const newCard = node('rectangle'); newCard.name = 'Card'
    oldParent.children = [oldNested.id]
    newParent.children = [newNested.id]
    source.children = [oldParent.id, rectangle.id, oldDuplicate.id, oldSibling.id]
    destination.children = [newParent.id, ellipse.id, newCard.id]
    const graph = [source, destination, oldParent, newParent, rectangle, ellipse, oldNested, newNested, oldDuplicate, oldSibling, newCard]
    doc.nodes = Object.fromEntries(graph.map(node => [node.id, node]))
    expect(smartAnimateMatchedLayers(doc, source.id, destination.id).matchedNames).toEqual(['Card'])
  })

  test('overlay backdrop config formats rgba CSS and persists cleanly in bindings', () => {
    const doc = blank('overlay-backdrop')
    const modal = node('frame', 0, 0, 300, 200)
    doc.nodes = { [modal.id]: modal }
    doc.pages[0].children = [modal.id]

    writeOverlayBackdropConfig(doc, modal, { color: '#1e293b', opacity: 0.6, closeOnOutsideClick: false })
    expect(readOverlayBackdropConfig(doc, modal)).toEqual({
      color: '#1e293b',
      opacity: 0.6,
      closeOnOutsideClick: false,
    })
    expect(formatOverlayBackdropCss('#1e293b', 0.6)).toBe('rgba(30, 41, 59, 0.6)')
    expect(validateDocument(structuredClone(doc))).toBeTruthy()
  })

  test('resolveDeviceFrame handles explicit and auto-matched frame sizes', () => {
    expect(resolveDeviceFrame('auto', 393, 852).id).toBe('iphone-16')
    expect(resolveDeviceFrame('auto', 402, 874).id).toBe('iphone-16-pro')
    expect(resolveDeviceFrame('auto', 834, 1194).id).toBe('ipad-pro-11')
    expect(resolveDeviceFrame('auto', 1440, 900).id).toBe('macbook-pro-14')
    expect(resolveDeviceFrame('none', 393, 852).id).toBe('none')
    expect(resolveDeviceFrame('desktop-1440', 393, 852).id).toBe('desktop-1440')

    const doc = blank('device-preset')
    const frame = node('frame', 0, 0, 393, 852)
    doc.nodes = { [frame.id]: frame }
    doc.pages[0].children = [frame.id]
    writePrototypeDevicePreset(doc, frame, 'iphone-16-pro')
    expect(readPrototypeDevicePreset(doc, frame)).toBe('iphone-16-pro')
    expect(validateDocument(structuredClone(doc))).toBeTruthy()
  })
})

describe('Mounted PrototypePlayer device frame, sticky preview, and overlay backdrop', () => {
  test('renders device shell, sticky layer, custom overlay backdrop, and click-outside dismissal', async () => {
    ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
    vi.stubGlobal('window', dom.window)
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
    vi.stubGlobal('Element', dom.window.Element)
    vi.stubGlobal('Node', dom.window.Node)
    vi.stubGlobal('Event', dom.window.Event)
    vi.stubGlobal('MouseEvent', dom.window.MouseEvent)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))

    const doc = blank('player-1930')
    doc.schemaVersion = 12
    const screen = node('frame', 0, 0, 393, 852)
    screen.name = 'Home'
    screen.prototypeOverflow = 'vertical'
    writePrototypeDevicePreset(doc, screen, 'iphone-16-pro')

    const stickyNav = node('rectangle', 0, 80, 393, 48)
    stickyNav.name = 'Sticky Nav'
    stickyNav.fills = [paint('#0f172a')]
    writePrototypeScrollBehavior(doc, stickyNav, 'sticky')

    const openBtn = node('rectangle', 24, 200, 140, 44)
    openBtn.name = 'Open Modal'
    openBtn.fills = [paint('#0d99ff')]

    const modal = node('frame', 500, 0, 260, 180)
    modal.name = 'Confirm Sheet'
    modal.fills = [paint('#ffffff')]
    writeOverlayBackdropConfig(doc, modal, { color: '#112233', opacity: 0.5, closeOnOutsideClick: true })

    screen.children = [stickyNav.id, openBtn.id]
    doc.nodes = {
      [screen.id]: screen,
      [stickyNav.id]: stickyNav,
      [openBtn.id]: openBtn,
      [modal.id]: modal,
    }
    doc.pages[0].children = [screen.id, modal.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [openBtn.id]: [
          {
            trigger: 'click',
            actions: [
              {
                kind: 'overlay',
                target: modal.id,
                overlayPosition: { origin: 'center', padding: 24, background: true },
              },
            ],
          },
        ],
      },
    }

    const host = dom.window.document.createElement('div')
    dom.window.document.body.appendChild(host)
    const root = createRoot(host)
    cleanups.push(() => {
      act(() => root.unmount())
      host.remove()
    })

    await act(async () => {
      root.render(
        React.createElement(PrototypePlayer, {
          document: doc,
          startNode: screen.id,
          onClose: () => {},
        }),
      )
    })

    // Device frame shell reflects persisted preset
    const shell = host.querySelector('[data-testid="prototype-device-shell"]') as HTMLElement
    expect(shell).not.toBeNull()
    expect(shell.getAttribute('data-device-frame')).toBe('iphone-16-pro')

    // Sticky layer renders in dedicated sticky container
    const stickyEl = host.querySelector('[data-testid="prototype-sticky-layer"]') as HTMLElement
    expect(stickyEl).not.toBeNull()
    expect(stickyEl.getAttribute('data-sticky-node')).toBe(stickyNav.id)

    // Open overlay and verify custom backdrop color/opacity + outside click dismisses
    const openHotspot = host.querySelector('button[aria-label="Open Modal"]') as HTMLButtonElement
    expect(openHotspot).not.toBeNull()
    await act(async () => { openHotspot.click() })
    const backdrop = host.querySelector(`[data-prototype-overlay="${modal.id}"]`) as HTMLElement
    expect(backdrop).not.toBeNull()
    expect(backdrop.style.background).toContain('rgba(17, 34, 51, 0.5)')
    expect(backdrop.getAttribute('data-overlay-close-outside')).toBe('true')

    await act(async () => { backdrop.click() })
    expect(host.querySelector(`[data-prototype-overlay="${modal.id}"]`)).toBeNull()
  })
})
