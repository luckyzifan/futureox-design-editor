// Regression coverage for issue #6062 Sketch prototype runtime defects.
// Real React/jsdom, kernel layout/state model; no native window or GPU claim.
// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, defaultLayout, node, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { Editor } from './engine'
import { initialPrototype, prototypeDocument, prototypeEvent, endPrototypeMaintainedTrigger } from './prototype'
import { kernelLayout } from './kernel/picking'
import { nestedPrototypeView, nestedPrototypeScroll } from './prototype-nested-scroll'
import { scene } from './geometry'
import { pruneDeletedOverlays } from './prototype-player-runtime'
import { setSketchOverlay } from './sketch-overlay'
import { writeSketchViewport } from './sketch-prototype-viewport'
import { setSketchVisibility } from './sketch-visibility'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { PrototypePlayer } from './PrototypePlayer'

const renderedDocs = vi.hoisted(() => [] as DesignDocument[])
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument }) => {
    renderedDocs.push(props.document)
    return React.createElement('div', { 'data-testid': 'mock-kernel-surface' })
  },
}))
vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: () => React.createElement('div', { 'data-testid': 'mock-transparent-overlay' }),
}))

let root: Root | undefined
let host: HTMLDivElement
beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch', sketchAppearance: 'light', sketchFrameOrder: 'ltr' })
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
  vi.restoreAllMocks()
})

function frame(name: string, x: number, y: number, width: number, height: number) {
  const item = node('frame', x, y, width, height); item.name = name; return item
}
function rect(name: string, x: number, y: number, width: number, height: number) {
  const item = node('rectangle', x, y, width, height); item.name = name; return item
}
function pointerEvent(type: string, x: number, y: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  Object.assign(event, { pointerId, pointerType: 'mouse' })
  return event
}
async function mountPlayer(doc: DesignDocument, startNode: string) {
  await act(async () => {
    root?.render(React.createElement(PrototypePlayer, { key: startNode, document: doc, startNode, onClose: () => {}, sketch: true }))
  })
}

test('#6062 SketchInteractionPanel allows multiple triggers and multiple visibility targets on one layer', async () => {
  const doc = blank('Panel #6062'); doc.schemaVersion = 42
  const target = frame('Target', 0, 0, 320, 640)
  const layer = rect('Button', 20, 30, 80, 40)
  const other = rect('Other', 120, 30, 80, 40)
  target.children = [layer.id]
  doc.nodes = { [target.id]: target, [layer.id]: layer, [other.id]: other }
  doc.pages[0].children = [target.id, other.id]
  doc.prototype = { interactions: {
    [layer.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }],
  } }
  const editor = new Editor(doc)
  editor.select([layer.id])
  const render = async (floating = false) => {
    await act(async () => {
      root?.render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} floating={floating} />)
    })
  }
  try {
    await render()
    const add = host.querySelector<HTMLButtonElement>('button[aria-label="Add interaction"]')
    expect(add).not.toBeNull()
    await act(async () => { add!.click() })
    expect(editor.state.doc.prototype?.interactions[layer.id].map(event => event.trigger)).toEqual(['click', 'hover'])
    await render()
    expect(host.querySelectorAll('[data-testid="sketch-interaction-events"] button')).toHaveLength(2)

    editor.change('Seed multiple targets', draft => {
      draft.prototype!.interactions[layer.id] = [{
        trigger: 'click',
        actions: [
          { kind: 'navigate', target: target.id, transitionStyle: 'none' },
          { kind: 'set-visibility', target: target.id, value: 'show' },
          { kind: 'set-visibility', target: other.id, value: 'hide' },
        ],
      }]
    })
    await render(true)
    expect(host.querySelectorAll('[data-testid="sketch-visibility-row"]')).toHaveLength(2)
    expect(host.querySelector('button[aria-label="Add visibility target"]')).not.toBeNull()
    expect(host.querySelectorAll('button[aria-label="Toggle layer visibility"]').length).toBe(2)
  } finally {
    editor.dispose()
  }
})

test('#6062 self-visibility reflows a Stack and Hover+Press visibility survives drag-out until release', () => {
  const doc = blank('Visibility #6062'); doc.schemaVersion = 42
  const stack = frame('Stack', 0, 0, 200, 200)
  stack.layout = { ...defaultLayout(), mode: 'vertical', gap: 0, padding: [0, 0, 0, 0] }
  const header = rect('Header', 0, 0, 200, 40)
  const banner = rect('Banner', 0, 40, 200, 60)
  const footer = rect('Footer', 0, 100, 200, 40)
  stack.children = [header.id, banner.id, footer.id]
  doc.nodes = { [stack.id]: stack, [header.id]: header, [banner.id]: banner, [footer.id]: footer }
  doc.pages[0].children = [stack.id]
  setSketchVisibility(doc, banner.id, { mode: 'hide', trigger: 'hover' })
  const hiddenState = prototypeEvent(doc, initialPrototype(doc, stack.id, undefined, true), banner.id, 'while-hovering')
  const projected = prototypeDocument(doc, hiddenState)
  expect(projected.nodes[banner.id].visible).toBe(false)
  expect(projected.nodes[banner.id].opacity).toBe(0)
  expect(kernelLayout(projected).nodes[footer.id].transform[5]).toBe(40)

  setSketchVisibility(doc, banner.id, { mode: 'show', trigger: 'both' })
  const initial = initialPrototype(doc, stack.id, undefined, true)
  const hovered = prototypeEvent(doc, initial, banner.id, 'while-hovering')
  expect(prototypeDocument(doc, hovered).nodes[banner.id].visible).toBe(true)
  const pressed = prototypeEvent(doc, hovered, banner.id, 'while-pressing')
  const draggedOut = endPrototypeMaintainedTrigger(doc, pressed, banner.id, 'while-hovering')
  expect(prototypeDocument(doc, draggedOut).nodes[banner.id].visible).toBe(true)
  const released = endPrototypeMaintainedTrigger(doc, draggedOut, banner.id, 'while-pressing')
  expect(prototypeDocument(doc, released).nodes[banner.id].visible).toBe(false)
})

test('#6062 overlay scrolling respects custom viewport, fixed/sticky children, and pointer drag pan', async () => {
  const doc = blank('Overlay #6062'); doc.schemaVersion = 42
  const home = frame('Home', 0, 0, 400, 300)
  const open = rect('Open Sheet', 10, 10, 80, 30)
  home.children = [open.id]
  const overlay = frame('SheetOverlay', 400, 0, 200, 200)
  overlay.prototypeOverflow = 'vertical'; overlay.clip = true
  const body = rect('Body', 0, 0, 150, 500)
  const footer = rect('FixedFooter', 0, 180, 150, 20)
  footer.fixedToViewport = true
  footer.constraints = { horizontal: 'start', vertical: 'end' }
  const sticky = rect('StickyHeader', 0, 80, 150, 20)
  sticky.stickyScroll = true
  overlay.children = [body.id, footer.id, sticky.id]
  doc.nodes = { [home.id]: home, [open.id]: open, [overlay.id]: overlay, [body.id]: body, [footer.id]: footer, [sticky.id]: sticky }
  doc.pages[0].children = [home.id, overlay.id]
  setSketchOverlay(doc, overlay.id, 0)
  writeSketchViewport(doc, overlay.id, { name: 'Custom', width: 150, height: 120 })
  doc.prototype = { startNode: home.id, interactions: {
    [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
  } }
  await mountPlayer(doc, home.id)
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Sheet"]')?.click() })
  const overlayEl = host.querySelector<HTMLElement>('.prototype-overlay')!
  const wheel = new WheelEvent('wheel', { deltaY: 500, clientX: 10, clientY: 10, bubbles: true, cancelable: true })
  await act(async () => { overlayEl.dispatchEvent(wheel) })
  expect(wheel.defaultPrevented).toBe(true)
  const scrolled = renderedDocs.at(-1)!
  expect(scrolled.nodes[body.id].transform[5]).toBe(-380)
  expect(scrolled.nodes[footer.id].transform[5]).toBe(100)
  expect(scrolled.nodes[sticky.id].transform[5]).toBe(0)

  const down = pointerEvent('pointerdown', 10, 60, 7)
  const move = pointerEvent('pointermove', 10, 100, 7)
  const up = pointerEvent('pointerup', 10, 100, 7)
  await act(async () => { overlayEl.dispatchEvent(down) })
  await act(async () => { window.dispatchEvent(move) })
  await act(async () => { window.dispatchEvent(up) })
  expect(renderedDocs.at(-1)!.nodes[body.id].transform[5]).toBe(-340)
})

test('#6062 hover overlay content stays interactive and leaving it closes the hold', async () => {
  const doc = blank('Hover #6062'); doc.schemaVersion = 42
  const home = frame('Home', 0, 0, 400, 300)
  const trigger = rect('HoverMe', 10, 10, 80, 30)
  home.children = [trigger.id]
  const tip = frame('Tip', 400, 0, 200, 120)
  const inside = rect('Inside', 10, 10, 60, 20)
  tip.children = [inside.id]
  doc.nodes = { [home.id]: home, [trigger.id]: trigger, [tip.id]: tip, [inside.id]: inside }
  doc.pages[0].children = [home.id, tip.id]
  setSketchOverlay(doc, tip.id, 0)
  doc.prototype = { startNode: home.id, interactions: {
    [trigger.id]: [{ trigger: 'hover', actions: [{ kind: 'navigate', target: tip.id }] }],
  } }
  await mountPlayer(doc, home.id)
  const hit = host.querySelector<HTMLButtonElement>('button[aria-label="HoverMe"]')!
  await act(async () => { hit.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) })
  const overlay = host.querySelector<HTMLElement>('[data-prototype-overlay]')!
  expect(overlay).not.toBeNull()
  const content = overlay.querySelector<HTMLElement>('.prototype-overlay')!.parentElement!
  expect(content.style.pointerEvents).toBe('auto')
  await act(async () => { hit.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: content })) })
  expect(host.querySelector('[data-prototype-overlay]')).not.toBeNull()
  await act(async () => { content.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })) })
  expect(host.querySelector('[data-prototype-overlay]')).toBeNull()
})

test('#6062/#6740 scroll history uses design coordinates across zoom changes: Sketch resets nested scroll on Back while Figma restores it', async () => {
  const doc = blank('Scroll #6062'); doc.schemaVersion = 42
  const a = frame('A', 0, 0, 400, 300)
  a.prototypeOverflow = 'vertical'; a.clip = true
  const tallA = rect('TallA', 0, 0, 400, 900)
  const nested = frame('Nested', 20, 220, 100, 100)
  nested.prototypeOverflow = 'vertical'; nested.clip = true
  const nestedContent = rect('NestedContent', 0, 0, 100, 300)
  nested.children = [nestedContent.id]
  const next = rect('Next', 300, 10, 60, 20)
  a.children = [tallA.id, nested.id, next.id]
  const b = frame('B', 500, 0, 2000, 300)
  const back = rect('Back', 10, 10, 60, 20)
  b.children = [back.id]
  doc.nodes = { [a.id]: a, [tallA.id]: tallA, [nested.id]: nested, [nestedContent.id]: nestedContent,
    [next.id]: next, [b.id]: b, [back.id]: back }
  doc.pages[0].children = [a.id, b.id]
  doc.prototype = { startNode: a.id, interactions: {
    [next.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] }],
    [back.id]: [{ trigger: 'click', actions: [{ kind: 'back', transitionStyle: 'none' }] }],
  } }
  // Sketch Preview (#6740): outer scroll restores in design coords; inner nested scroll resets to 0.
  await mountPlayer(doc, a.id)
  const scrollEl = () => host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
  scrollEl().scrollTop = 200
  await act(async () => { scrollEl().dispatchEvent(new Event('scroll', { bubbles: true })) })
  const wheel = new WheelEvent('wheel', { deltaY: 50, clientX: 30, clientY: 50, bubbles: true, cancelable: true })
  await act(async () => { scrollEl().dispatchEvent(wheel) })
  expect(renderedDocs.at(-1)!.nodes[nestedContent.id].transform[5]).toBe(-50)
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Next"]')?.click() })
  expect(Number(scrollEl().dataset.zoomPercent)).toBeLessThan(100)
  expect(scrollEl().scrollTop).toBe(0)
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Back"]')?.click() })
  expect(scrollEl().scrollTop).toBe(200)
  expect(renderedDocs.at(-1)!.nodes[nestedContent.id].transform[5]).toBe(0)

  // Figma Preview: Back restores both outer scroll and nested scroll.
  await act(async () => {
    root?.render(React.createElement(PrototypePlayer, { key: `figma-${a.id}`, document: doc, startNode: a.id, onClose: () => {}, sketch: false }))
  })
  scrollEl().scrollTop = 200
  await act(async () => { scrollEl().dispatchEvent(new Event('scroll', { bubbles: true })) })
  await act(async () => { scrollEl().dispatchEvent(new WheelEvent('wheel', { deltaY: 50, clientX: 30, clientY: 50, bubbles: true, cancelable: true })) })
  expect(renderedDocs.at(-1)!.nodes[nestedContent.id].transform[5]).toBe(-50)
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Next"]')?.click() })
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Back"]')?.click() })
  expect(scrollEl().scrollTop).toBe(200)
  expect(renderedDocs.at(-1)!.nodes[nestedContent.id].transform[5]).toBe(-50)
})

test('#6062 2D drag pan, Actual Size fixed bars, tall Fit zoom, and overlay pruning without slot drift', async () => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 })
  const doc = blank('Viewport #6062'); doc.schemaVersion = 42
  const phone = frame('Phone', 0, 0, 393, 852)
  phone.prototypeOverflow = 'vertical'; phone.clip = true
  const body = rect('Body', 0, 0, 393, 1600)
  const footer = rect('Footer', 0, 792, 393, 60)
  footer.fixedToViewport = true
  footer.constraints = { horizontal: 'start', vertical: 'end' }
  phone.children = [body.id, footer.id]
  doc.nodes = { [phone.id]: phone, [body.id]: body, [footer.id]: footer }
  doc.pages[0].children = [phone.id]
  await mountPlayer(doc, phone.id)
  const player = host.querySelector<HTMLElement>('.prototype-player')!
  await act(async () => {
    player.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true }))
  })
  expect(player.dataset.scaleMode).toBe('actual')
  expect(host.querySelector('[data-testid="prototype-fixed-layer"]')).not.toBeNull()
  const pinnedFooter = renderedDocs.find(entry => entry.nodes[footer.id]?.visible === true &&
    entry.nodes[body.id]?.visible === false && entry.nodes[footer.id].transform[5] !== 792)
  expect(pinnedFooter?.nodes[footer.id].transform[5]).toBeCloseTo(508, 1)

  const map = frame('Map', 0, 0, 200, 200)
  map.prototypeOverflow = 'both'; map.clip = true
  const big = rect('Big', 0, 0, 600, 600)
  map.children = [big.id]
  doc.nodes[map.id] = map; doc.nodes[big.id] = big
  doc.pages[0].children.push(map.id)
  await mountPlayer(doc, map.id)
  const mapScroll = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
  await act(async () => { mapScroll.dispatchEvent(pointerEvent('pointerdown', 150, 150, 3)) })
  await act(async () => { window.dispatchEvent(pointerEvent('pointermove', 100, 120, 3)) })
  expect(mapScroll.scrollLeft).toBeGreaterThan(0)
  expect(mapScroll.scrollTop).toBeGreaterThan(0)

  const tall = frame('Long web', 800, 0, 1600, 5000)
  tall.prototypeOverflow = 'vertical'; tall.clip = true
  doc.nodes[tall.id] = tall
  doc.pages[0].children.push(tall.id)
  await mountPlayer(doc, tall.id)
  expect(Number(host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!.dataset.zoomPercent)).toBeGreaterThan(40)

  const previous = {
    current: 'home', history: [], overlays: ['gone', phone.id], values: {}, transitionMs: 0,
    overlayPositions: [undefined, { origin: 'center' as const, padding: 0, background: false }],
  }
  const next = pruneDeletedOverlays(previous, doc)
  expect(next.overlays).toEqual([phone.id])
  expect(next.overlayPositions).toEqual([{ origin: 'center', padding: 0, background: false }])
})

test('#6062 nested scroll off-axis gestures and Stack trailing padding remain intact', () => {
  const doc = blank('Nested #6062'); doc.schemaVersion = 42
  const root = frame('Root', 0, 0, 600, 300)
  const carousel = frame('Carousel', 0, 0, 200, 100)
  carousel.prototypeOverflow = 'horizontal'
  const card = rect('Card', 0, 0, 600, 100)
  carousel.children = [card.id]
  const stack = frame('Stack', 300, 0, 200, 100)
  stack.prototypeOverflow = 'vertical'
  stack.layout = { ...defaultLayout(), mode: 'vertical', padding: [0, 0, 20, 0] }
  const item = rect('Item', 0, 0, 200, 100)
  stack.children = [item.id]
  root.children = [carousel.id, stack.id]
  doc.nodes = { [root.id]: root, [carousel.id]: carousel, [card.id]: card, [stack.id]: stack, [item.id]: item }
  doc.pages[0].children = [root.id]
  const view = nestedPrototypeView(doc, root.id, {}, true)
  expect(view.ranges.get(stack.id)?.max.y).toBe(20)
  const entries = scene(view.doc, doc.pages[0].id)
  expect(nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: 1, y: 20 }, {})).toBeUndefined()
  expect(nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: 20, y: 1 }, {})).toEqual({ id: carousel.id, x: 20, y: 0 })
})
