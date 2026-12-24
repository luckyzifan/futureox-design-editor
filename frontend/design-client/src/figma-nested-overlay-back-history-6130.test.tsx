import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { initialPrototype, prototypeEvent } from './prototype'
import { PrototypePlayer } from './PrototypePlayer'
import { installDom, installTestGlobals } from './test-dom'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))

function nestedOverlayFlow() {
  const doc = blank('Figma nested overlay Back history')
  doc.schemaVersion = 39
  const entry = node('frame', 0, 0, 360, 640)
  entry.name = 'Overlay Entry'
  const home = node('frame', 400, 0, 360, 640)
  home.name = 'Overlay Home'
  const menu = node('frame', 800, 0, 260, 360)
  menu.name = 'Dark blue menu'
  menu.fills = [paint('#1e3a8a')]
  const confirm = node('frame', 1100, 0, 220, 220)
  confirm.name = 'Yellow confirm'
  confirm.fills = [paint('#facc15')]
  const final = node('frame', 1360, 0, 220, 220)
  final.name = 'Green confirm'
  final.fills = [paint('#16a34a')]

  const navigateHome = node('rectangle', 24, 24, 120, 36)
  navigateHome.name = 'Navigate Home'
  const openMenu = node('rectangle', 24, 24, 120, 36)
  openMenu.name = 'Open Menu'
  const backFromMenu = node('rectangle', 24, 72, 120, 36)
  backFromMenu.name = 'Back Inside Menu'
  const openConfirm = node('rectangle', 24, 24, 120, 36)
  openConfirm.name = 'Open Confirm'
  const swapGreen = node('rectangle', 24, 24, 120, 36)
  swapGreen.name = 'Swap To Green'
  const backFromConfirm = node('rectangle', 24, 72, 120, 36)
  backFromConfirm.name = 'Back Inside Yellow'
  const closeFromConfirm = node('rectangle', 24, 120, 120, 36)
  closeFromConfirm.name = 'Close Yellow'
  const backFromFinal = node('rectangle', 24, 24, 120, 36)
  backFromFinal.name = 'Back Inside Green'
  const closeFromFinal = node('rectangle', 24, 72, 120, 36)
  closeFromFinal.name = 'Close Green'

  entry.children = [navigateHome.id]
  home.children = [openMenu.id]
  menu.children = [openConfirm.id, backFromMenu.id]
  confirm.children = [swapGreen.id, backFromConfirm.id, closeFromConfirm.id]
  final.children = [backFromFinal.id, closeFromFinal.id]

  for (const item of [
    entry, home, menu, confirm, final,
    navigateHome, openMenu, backFromMenu, openConfirm, swapGreen, backFromConfirm,
    closeFromConfirm, backFromFinal, closeFromFinal,
  ]) doc.nodes[item.id] = item
  doc.pages[0].children = [entry.id, home.id, menu.id, confirm.id, final.id]
  doc.prototype = {
    flows: [{ id: 'main', name: 'Main Flow', startNode: entry.id }],
    interactions: {
      [navigateHome.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: home.id, transitionStyle: 'none' }] }],
      [openMenu.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: menu.id, transitionStyle: 'none' }] }],
      [backFromMenu.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
      [openConfirm.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: confirm.id, transitionStyle: 'none' }] }],
      [swapGreen.id]: [{ trigger: 'click', actions: [{ kind: 'swap-overlay', target: final.id, transitionStyle: 'none' }] }],
      [backFromConfirm.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
      [closeFromConfirm.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
      [backFromFinal.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
      [closeFromFinal.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
    },
  }
  return {
    doc, entry, home, menu, confirm, final,
    navigateHome, openMenu, backFromMenu, openConfirm, swapGreen, backFromConfirm,
    closeFromConfirm, backFromFinal, closeFromFinal,
  }
}

function click(
  doc: ReturnType<typeof nestedOverlayFlow>['doc'],
  state: ReturnType<typeof initialPrototype>,
  id: string,
) {
  return prototypeEvent(doc, state, id, 'click')
}

test('Back from a swapped nested overlay returns to the previous ordinary frame and clears all overlays', () => {
  const flow = nestedOverlayFlow()
  const { doc } = flow
  let state = initialPrototype(doc, flow.entry.id)
  expect(state.current).toBe(flow.entry.id)
  expect(state.history).toEqual([])

  state = click(doc, state, flow.navigateHome.id)
  expect(state.current).toBe(flow.home.id)
  expect(state.history).toEqual([flow.entry.id])

  state = click(doc, state, flow.openMenu.id)
  expect(state.overlays).toEqual([flow.menu.id])
  expect(state.history).toEqual([flow.entry.id])

  state = click(doc, state, flow.openConfirm.id)
  expect(state.overlays).toEqual([flow.menu.id, flow.confirm.id])

  state = click(doc, state, flow.swapGreen.id)
  expect(state.overlays).toEqual([flow.menu.id, flow.final.id])
  // Swap overlay replaces the top layer without adding page history.
  expect(state.history).toEqual([flow.entry.id])

  state = click(doc, state, flow.backFromFinal.id)
  expect(state.current).toBe(flow.entry.id)
  expect(state.overlays).toEqual([])
  expect(state.overlayPositions).toEqual([])
  expect(state.history).toEqual([])
})

test('explicit Close overlay still closes only the top layer while Back returns to Entry', () => {
  const flow = nestedOverlayFlow()
  const { doc } = flow

  let state = initialPrototype(doc, flow.entry.id)
  state = click(doc, state, flow.navigateHome.id)
  state = click(doc, state, flow.openMenu.id)
  state = click(doc, state, flow.openConfirm.id)
  state = click(doc, state, flow.closeFromConfirm.id)
  expect(state.current).toBe(flow.home.id)
  expect(state.overlays).toEqual([flow.menu.id])
  expect(state.history).toEqual([flow.entry.id])
  state = click(doc, state, flow.backFromMenu.id)
  expect(state.current).toBe(flow.entry.id)
  expect(state.overlays).toEqual([])
  expect(state.history).toEqual([])

  let swapped = initialPrototype(doc, flow.entry.id)
  swapped = click(doc, swapped, flow.navigateHome.id)
  swapped = click(doc, swapped, flow.openMenu.id)
  swapped = click(doc, swapped, flow.openConfirm.id)
  swapped = click(doc, swapped, flow.swapGreen.id)
  swapped = click(doc, swapped, flow.closeFromFinal.id)
  expect(swapped.current).toBe(flow.home.id)
  expect(swapped.overlays).toEqual([flow.menu.id])
  expect(swapped.history).toEqual([flow.entry.id])
  swapped = click(doc, swapped, flow.backFromMenu.id)
  expect(swapped.current).toBe(flow.entry.id)
  expect(swapped.overlays).toEqual([])
  expect(swapped.history).toEqual([])
})

test('single-layer and two-layer overlay controls return to the previous frame on Back', () => {
  const flow = nestedOverlayFlow()
  const { doc } = flow

  let single = initialPrototype(doc, flow.entry.id)
  single = click(doc, single, flow.navigateHome.id)
  single = click(doc, single, flow.openMenu.id)
  expect(single.overlays).toEqual([flow.menu.id])
  single = click(doc, single, flow.backFromMenu.id)
  expect(single.current).toBe(flow.entry.id)
  expect(single.overlays).toEqual([])
  expect(single.history).toEqual([])

  let stacked = initialPrototype(doc, flow.entry.id)
  stacked = click(doc, stacked, flow.navigateHome.id)
  stacked = click(doc, stacked, flow.openMenu.id)
  stacked = click(doc, stacked, flow.openConfirm.id)
  expect(stacked.overlays).toEqual([flow.menu.id, flow.confirm.id])
  stacked = click(doc, stacked, flow.backFromConfirm.id)
  expect(stacked.current).toBe(flow.entry.id)
  expect(stacked.overlays).toEqual([])
  expect(stacked.history).toEqual([])
})

test('mounted Editor PrototypePlayer Back/Close/Swap semantics match Figma nested overlays', async () => {
  const dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'localStorage'])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  dom.window.HTMLElement.prototype.scrollTo = function () {}

  const flow = nestedOverlayFlow()
  const editor = new Editor(flow.doc)
  const host = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(host)
  const root = createRoot(host)
  const hotspot = (name: string) => {
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
    expect(button, `missing hotspot ${name}`).not.toBeNull()
    return button!
  }
  const tap = async (name: string) => {
    await act(async () => { hotspot(name).click() })
  }
  const overlayIds = () => Array.from(host.querySelectorAll('[data-prototype-overlay]'))
    .map(el => (el as HTMLElement).dataset.prototypeOverlay)

  try {
    await act(async () => {
      root.render(
        React.createElement(PrototypePlayer, {
          document: editor.state.doc,
          inline: true,
          startNode: flow.entry.id,
          onClose: () => {},
        }),
      )
    })

    await tap('Navigate Home')
    expect(hotspot('Open Menu')).toBeTruthy()
    expect(host.querySelector('button[aria-label="Navigate Home"]')).toBeNull()
    expect(overlayIds()).toEqual([])

    await tap('Open Menu')
    expect(overlayIds()).toEqual([flow.menu.id])
    await tap('Open Confirm')
    expect(overlayIds()).toEqual([flow.menu.id, flow.confirm.id])
    await tap('Swap To Green')
    expect(overlayIds()).toEqual([flow.menu.id, flow.final.id])
    expect(host.querySelector('button[aria-label="Swap To Green"]')).toBeNull()

    await tap('Back Inside Green')
    expect(overlayIds()).toEqual([])
    expect(host.querySelector('button[aria-label="Navigate Home"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label="Open Menu"]')).toBeNull()

    // Explicit Close overlay remains a top-layer-only dismissal.
    await tap('Navigate Home')
    await tap('Open Menu')
    await tap('Open Confirm')
    await tap('Swap To Green')
    expect(overlayIds()).toEqual([flow.menu.id, flow.final.id])
    await tap('Close Green')
    expect(overlayIds()).toEqual([flow.menu.id])
    expect(host.querySelector('button[aria-label="Open Confirm"]')).not.toBeNull()
    await tap('Back Inside Menu')
    expect(overlayIds()).toEqual([])
    expect(host.querySelector('button[aria-label="Navigate Home"]')).not.toBeNull()
  } finally {
    await act(async () => { root.unmount() })
    editor.dispose()
    host.remove()
    dom.window.close()
    vi.unstubAllGlobals()
  }
})
