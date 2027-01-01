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

describe('#6260 prototype overlay scrolling and delayed triggers', () => {
  test('a scrollable overlay scrolls with the wheel and clips out-of-bounds hotspots to its viewport', async () => {
    const doc = blank('Overlay Scroll')
    doc.schemaVersion = 39
    const home = frame('Home', 0, 0, 400, 300)
    const open = rect('Open Sheet', 10, 10, 80, 30)
    home.children = [open.id]
    const overlay = frame('SheetOverlay', 400, 0, 320, 260)
    overlay.prototypeOverflow = 'vertical'
    overlay.clip = true
    const bottom = rect('SheetBottomClose', 20, 520, 120, 48)
    overlay.children = [bottom.id]
    doc.nodes = { [home.id]: home, [open.id]: open, [overlay.id]: overlay, [bottom.id]: bottom }
    doc.pages[0].children = [home.id, overlay.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
        [bottom.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
      },
    }
    await mount(doc, home.id)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Sheet"]')?.click() })
    const overlayEl = host.querySelector<HTMLElement>('.prototype-overlay')
    expect(overlayEl).not.toBeNull()
    expect(overlayEl?.style.overflow).toBe('hidden')
    const bottomHotspot = host.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${bottom.id}"]`)
    expect(bottomHotspot).not.toBeNull()
    expect(bottomHotspot?.style.clipPath).toBe('inset(100%)')
    const before = renderedDocs.some(entry => entry.nodes[bottom.id]?.transform[5] === 520)
    expect(before).toBe(true)
    const wheel = new window.WheelEvent('wheel', { deltaY: 400, clientX: 10, clientY: 10, bubbles: true, cancelable: true })
    await act(async () => { overlayEl?.dispatchEvent(wheel) })
    expect(wheel.defaultPrevented).toBe(true)
    expect(renderedDocs.some(entry => entry.nodes[bottom.id]?.transform[5] === 212)).toBe(true)
    expect(parseFloat(bottomHotspot?.style.top ?? '')).toBeCloseTo(212, 1)
    expect(bottomHotspot?.style.clipPath).not.toBe('inset(100%)')
  })

  test('an interactive component variant inside an overlay schedules its after-delay trigger', async () => {
    vi.useFakeTimers()
    const doc = blank('Overlay Variant Delay')
    doc.schemaVersion = 39
    const compSet = node('section', 0, -240, 420, 120)
    compSet.componentSet = true
    compSet.name = 'Async Set'
    const off = frame('Async Off', 8, 8, 100, 40)
    off.component = { variants: { State: 'Off' }, properties: {} }
    const loading = frame('Async Loading', 116, 8, 100, 40)
    loading.component = { variants: { State: 'Loading' }, properties: {} }
    const done = frame('Async Done', 224, 8, 100, 40)
    done.component = { variants: { State: 'Done' }, properties: {} }
    compSet.children = [off.id, loading.id, done.id]
    const home = frame('Home', 0, 0, 400, 300)
    const open = rect('Open Sheet', 10, 10, 80, 30)
    home.children = [open.id]
    const overlay = frame('SheetOverlay', 400, 0, 320, 260)
    const instance = frame('AsyncToggle', 20, 20, 100, 40)
    instance.instance = { componentId: off.id, overrides: {}, propertyValues: {} }
    overlay.children = [instance.id]
    doc.nodes = {
      [compSet.id]: compSet, [off.id]: off, [loading.id]: loading, [done.id]: done,
      [home.id]: home, [open.id]: open, [overlay.id]: overlay, [instance.id]: instance,
    }
    doc.pages[0].children = [compSet.id, home.id, overlay.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
        [off.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: loading.id, transitionStyle: 'none' }] }],
        [loading.id]: [{ trigger: 'after-delay', delayMs: 200, actions: [{ kind: 'change-to', target: done.id, transitionStyle: 'none' }] }],
        [done.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
      },
    }
    await mount(doc, home.id)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Sheet"]')?.click() })
    expect(host.querySelector('button[aria-label="Async Off"]')).not.toBeNull()
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Async Off"]')?.click() })
    expect(host.querySelector('button[aria-label="Async Loading"]')).not.toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(host.querySelector('button[aria-label="Async Done"]')).not.toBeNull()
  })

  test('closing an upper overlay does not re-arm a lower overlay after-delay trigger', async () => {
    vi.useFakeTimers()
    const doc = blank('Stacked Overlay Delay')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.activeModes.theme = 'Light'
    doc.designSystem.variables.count = { name: 'Count', kind: 'number', collection: 'theme', values: { Light: 0 } }
    const home = frame('Home', 0, 0, 400, 300)
    const openCounter = rect('Open Counter', 10, 10, 100, 30)
    home.children = [openCounter.id]
    const counter = frame('CounterOverlay', 400, 0, 320, 260)
    const openSub = rect('Open Sub', 20, 20, 100, 30)
    const checkOne = rect('CheckCounter1', 20, 60, 100, 30)
    const checkTwo = rect('CheckCounter2', 20, 100, 100, 30)
    const marker = rect('Marker', 20, 140, 80, 30)
    marker.visible = false
    counter.children = [openSub.id, checkOne.id, checkTwo.id, marker.id]
    const sub = frame('SubOverlay', 800, 0, 220, 160)
    const closeSub = rect('Close Sub', 20, 20, 100, 30)
    sub.children = [closeSub.id]
    const end = frame('EndScreen', 1100, 0, 400, 300)
    doc.nodes = {
      [home.id]: home, [openCounter.id]: openCounter,
      [counter.id]: counter, [openSub.id]: openSub, [checkOne.id]: checkOne, [checkTwo.id]: checkTwo, [marker.id]: marker,
      [sub.id]: sub, [closeSub.id]: closeSub, [end.id]: end,
    }
    doc.pages[0].children = [home.id, counter.id, sub.id, end.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [openCounter.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: counter.id }] }],
        [counter.id]: [{
          trigger: 'after-delay', delayMs: 120,
          actions: [{
            kind: 'set-variable', target: 'count',
            expression: { kind: 'binary', op: 'add', left: { kind: 'variable', id: 'count' }, right: { kind: 'literal', value: 1 } },
          }],
        }],
        [openSub.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: sub.id }] }],
        [closeSub.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
        [checkOne.id]: [{ trigger: 'click', condition: { variable: 'count', equals: 1 }, actions: [{ kind: 'set-visibility', target: marker.id, value: true }] }],
        [checkTwo.id]: [{ trigger: 'click', condition: { variable: 'count', equals: 2 }, actions: [{ kind: 'navigate', target: end.id, transitionStyle: 'none' }] }],
        [marker.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
      },
    }
    await mount(doc, home.id)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Counter"]')?.click() })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="CheckCounter1"]')?.click() })
    expect(host.querySelector(`.prototype-hotspot[data-prototype-owner="${marker.id}"]`)).not.toBeNull()
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Sub"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(2)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Close Sub"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="CheckCounter2"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    expect(host.querySelector<HTMLElement>('.prototype-player')?.getAttribute('data-presented-frame')).toBe(home.id)
  })

  test('a modal overlay suppresses background screen after-delay navigation', async () => {
    vi.useFakeTimers()
    const doc = blank('Background Delay')
    doc.schemaVersion = 39
    const home = frame('TimedScreen', 0, 0, 400, 300)
    const openModal = rect('Open Modal', 20, 20, 100, 30)
    home.children = [openModal.id]
    const modal = frame('ModalOv', 400, 0, 240, 180)
    modal.fills = [paint('#ffffff')]
    const end = frame('EndScreen', 800, 0, 400, 300)
    doc.nodes = { [home.id]: home, [openModal.id]: openModal, [modal.id]: modal, [end.id]: end }
    doc.pages[0].children = [home.id, modal.id, end.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [home.id]: [{ trigger: 'after-delay', delayMs: 700, actions: [{ kind: 'navigate', target: end.id, transitionStyle: 'none' }] }],
        [openModal.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: modal.id }] }],
      },
    }
    await mount(doc, home.id)
    await act(async () => { await vi.advanceTimersByTimeAsync(120) })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Modal"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(800) })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    expect(host.querySelector<HTMLElement>('.prototype-player')?.getAttribute('data-presented-frame')).toBe(home.id)
  })
})

describe('#6260 keyboard frame stepping scroll reset', () => {
  test('ArrowRight resets the new screen scroll offset to the top', async () => {
    const doc = blank('Stepping Scroll')
    doc.schemaVersion = 39
    const home = frame('Home', 0, 0, 400, 420)
    home.prototypeOverflow = 'vertical'
    const body = rect('Body', 0, 0, 400, 900)
    home.children = [body.id]
    const detail = frame('Detail', 400, 0, 400, 420)
    detail.prototypeOverflow = 'vertical'
    const detailBody = rect('DetailBody', 0, 0, 400, 900)
    detail.children = [detailBody.id]
    doc.nodes = { [home.id]: home, [body.id]: body, [detail.id]: detail, [detailBody.id]: detailBody }
    doc.pages[0].children = [home.id, detail.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [body.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: detail.id, transitionStyle: 'none' }] }],
      },
    }
    await mount(doc, home.id)
    const scrollEl = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
    expect(scrollEl).not.toBeNull()
    if (scrollEl) {
      scrollEl.scrollTop = 260
      await act(async () => { scrollEl.dispatchEvent(new window.Event('scroll', { bubbles: true })) })
      expect(scrollEl.scrollTop).toBe(260)
    }
    const player = host.querySelector<HTMLElement>('.prototype-player')
    await act(async () => {
      player?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector<HTMLElement>('.prototype-player')?.getAttribute('data-presented-frame')).toBe(detail.id)
    expect(scrollEl?.scrollTop).toBe(0)
  })

  test('frame-step state resets scroll, unwinds transient holds, and preserves runtime history fields', () => {
    const doc = blank('Step State')
    const base: PrototypeState = {
      current: 'a',
      history: ['prev'],
      overlays: [],
      values: { count: 2 },
      instanceStates: { inst: 'variantHover' },
      layerVisibility: { badge: true },
      animationRuntime: { clip: { clipId: 'clip', status: 'playing', timeMs: 120, serial: 1 } },
      sectionHistory: { section: 'a' },
      historyTransitions: [{ style: 'dissolve', duration: 120 }],
      maintainedInteractions: {
        hit: [{
          trigger: 'while-hovering',
          endActions: [],
          changeToReverts: [{ stateKey: 'inst', revertTo: 'variantDefault' }],
          visibilityReverts: [{ targetId: 'badge', visible: false }],
        }],
      },
      transitionMs: 0,
      navigation: { serial: 4, preserveScroll: true },
    }
    const fresh: PrototypeState = { current: 'b', history: [], overlays: [], values: {}, transitionMs: 0 }
    const next = stepPrototypeFrameState(doc, base, fresh)
    expect(next.current).toBe('b')
    expect(next.navigation).toEqual({ serial: 5, preserveScroll: false })
    expect(next.values.count).toBe(2)
    expect(next.instanceStates?.inst).toBe('variantDefault')
    expect(next.layerVisibility?.badge).toBe(false)
    expect(next.maintainedInteractions).toBeUndefined()
    expect(next.animationRuntime?.clip.timeMs).toBe(120)
    expect(next.sectionHistory?.section).toBe('a')
    expect(next.history).toEqual(['prev', 'a'])
    expect(next.historyTransitions).toHaveLength(2)
  })
})

describe('#6188 Figma Present unbound Escape preserves overlays', () => {
  test('Escape keeps nested overlays while explicit close and outside click still dismiss only the top layer', async () => {
    const doc = blank('Nested Overlay Escape')
    doc.schemaVersion = 39
    const home = frame('Home', 0, 0, 400, 300)
    const openBlue = rect('Open Blue', 20, 20, 100, 30)
    home.children = [openBlue.id]
    const blue = frame('BlueMenu', 400, 0, 320, 260)
    const openYellow = rect('Open Yellow', 20, 20, 100, 30)
    blue.children = [openYellow.id]
    const yellow = frame('YellowConfirm', 800, 0, 220, 160)
    const closeYellow = rect('Close Yellow', 20, 20, 120, 30)
    yellow.children = [closeYellow.id]
    doc.nodes = {
      [home.id]: home, [openBlue.id]: openBlue,
      [blue.id]: blue, [openYellow.id]: openYellow,
      [yellow.id]: yellow, [closeYellow.id]: closeYellow,
    }
    doc.pages[0].children = [home.id, blue.id, yellow.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [openBlue.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: blue.id }] }],
        [openYellow.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: yellow.id }] }],
        [closeYellow.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
      },
    }
    let closed = 0
    await mount(doc, home.id, () => { closed += 1 })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Blue"]')?.click() })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Yellow"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(2)
    const player = host.querySelector<HTMLElement>('.prototype-player')
    for (let press = 0; press < 2; press += 1) {
      await act(async () => {
        player?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      })
    }
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(2)
    expect(closed).toBe(0)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Close Yellow"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    expect(host.querySelector(`[data-prototype-overlay="${blue.id}"]`)).not.toBeNull()
    expect(host.querySelector(`[data-prototype-overlay="${yellow.id}"]`)).toBeNull()
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Yellow"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(2)
    const yellowBackdrop = host.querySelector<HTMLElement>(`[data-prototype-overlay="${yellow.id}"]`)
    expect(yellowBackdrop).not.toBeNull()
    await act(async () => { yellowBackdrop?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    expect(host.querySelector(`[data-prototype-overlay="${blue.id}"]`)).not.toBeNull()
    expect(host.querySelector(`[data-prototype-overlay="${yellow.id}"]`)).toBeNull()
  })
})

describe('#6492 Back from stacked Figma overlays', () => {
  test('mounted player Back action dismisses only the top overlay when page history is empty', async () => {
    const doc = blank('Stacked Back')
    doc.schemaVersion = 39
    const home = frame('Home', 0, 0, 400, 300)
    const openFirst = rect('Open First', 20, 20, 120, 30)
    const first = frame('First', 400, 0, 320, 260)
    const openSecond = rect('Open Second', 20, 20, 100, 30)
    const backFirst = rect('Back First', 20, 80, 100, 30)
    const second = frame('Second', 800, 0, 220, 160)
    const backSecond = rect('Back Second', 20, 20, 100, 30)
    home.children = [openFirst.id]
    first.children = [openSecond.id, backFirst.id]
    second.children = [backSecond.id]
    doc.nodes = Object.fromEntries([home,openFirst,first,openSecond,backFirst,second,backSecond].map(n=>[n.id,n]))
    doc.pages[0].children = [home.id, first.id, second.id]
    doc.prototype = {startNode:home.id,interactions:{
      [openFirst.id]:[{trigger:'click',actions:[{kind:'overlay',target:first.id,transitionStyle:'none'}]}],
      [openSecond.id]:[{trigger:'click',actions:[{kind:'overlay',target:second.id,transitionStyle:'none'}]}],
      [backFirst.id]:[{trigger:'click',actions:[{kind:'back'}]}],
      [backSecond.id]:[{trigger:'click',actions:[{kind:'back'}]}],
    }}
    const click = async (label:string) => {
      const btn = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
      expect(btn).not.toBeNull()
      await act(async()=>{btn?.click()})
    }
    await mount(doc,home.id)
    await click('Open First')
    await click('Open Second')
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(2)
    await click('Back Second')
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    expect(host.querySelector(`[data-prototype-overlay="${first.id}"]`)).not.toBeNull()
    expect(host.querySelector(`[data-prototype-overlay="${second.id}"]`)).toBeNull()
    await click('Back First')
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(0)
    expect(host.querySelector('.prototype-player')?.getAttribute('data-presented-frame')).toBe(home.id)
  })
})

test.each(['screen', 'overlay'] as const)('#6673 aligns the target and its clickable area in the %s', async kind => {
  const doc = blank('Scroll alignment')
  doc.schemaVersion = 44
  const home = frame('Home', 10, 20, 320, 240)
  const open = rect('Open', 10, 10, 80, 30)
  const sheet = kind === 'screen' ? home : frame('Sheet', 400, 0, 320, 240)
  const go = rect('Go', 10, 10, 80, 30)
  const target = rect('Target', 430, 380, 80, 60)
  const tail = rect('Tail', 940, 830, 50, 40)
  sheet.prototypeOverflow = 'both'
  sheet.clip = true
  sheet.children = [go.id, target.id, tail.id]
  doc.nodes = Object.fromEntries([home, sheet, go, target, tail].map(n => [n.id, n]))
  doc.pages[0].children = [home.id]
  doc.prototype = { startNode: home.id, interactions: {
    [go.id]: [{ trigger: 'click', actions: [{ kind: 'scroll-to', target: target.id, durationMs: 0, alignX: 'center', alignY: 'end', scrollOffset: { x: 8, y: 6 } }] }],
    [target.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
  } }
  if (kind === 'overlay') {
    doc.nodes[open.id] = open
    home.children = [open.id]
    doc.pages[0].children.push(sheet.id)
    doc.prototype.interactions[open.id] = [{ trigger: 'click', actions: [{ kind: 'overlay', target: sheet.id, transitionStyle: 'none' }] }]
  }
  const click = (name: string) => act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="' + name + '"]')?.click() })
  await mount(doc, home.id)
  if (kind === 'overlay') await click('Open')
  const scroll = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
  if (!scroll) throw new Error('missing scroll viewport')
  Object.defineProperties(scroll, {
    clientWidth: { value: 320 }, clientHeight: { value: 240 },
    scrollWidth: { value: 990 }, scrollHeight: { value: 870 },
  })
  await click('Go')
  const hotspot = host.querySelector<HTMLButtonElement>('[data-prototype-owner="' + target.id + '"]')
  expect(hotspot).toBeTruthy()
  expect(parseFloat(hotspot?.style.left ?? '') - scroll.scrollLeft).toBeCloseTo(112, 1)
  expect(parseFloat(hotspot?.style.top ?? '') - scroll.scrollTop).toBeCloseTo(174, 1)
  expect(hotspot?.style.clipPath).not.toBe('inset(100%)')
})

describe('#6673 pointer delays', () => {
  function fixture() {
    vi.useFakeTimers()
    const doc = blank('Pointer delay')
    doc.schemaVersion = 44
    const home = frame('Home', 0, 0, 400, 300)
    const hotspot = rect('Timed link', 10, 10, 90, 40)
    const marker = rect('Marker', 120, 10, 20, 20)
    marker.visible = false
    const other = frame('Other', 450, 0, 250, 150)
    const end = frame('End', 800, 0, 400, 300)
    home.children = [hotspot.id, marker.id]
    for (const item of [home, hotspot, marker, other, end]) doc.nodes[item.id] = item
    doc.pages[0].children = [home.id, other.id, end.id]
    const navigate = { kind: 'navigate', target: end.id, transitionStyle: 'none' } as const
    const show = { kind: 'set-visibility', target: marker.id, value: true } as const
    const interactions: NonNullable<DesignDocument['prototype']>['interactions'] = {}
    doc.prototype = { startNode: home.id, interactions }
    return { doc, home, hotspot, marker, other, end, navigate, show, interactions }
  }
  function button(id: string) {
    const link = host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${id}"]`)
    if (!link) throw new Error('Missing hotspot')
    return link
  }
  const pointer = (id: string, type: 'pointerover' | 'pointerout' | 'pointercancel') => act(async () => {
    button(id).dispatchEvent(new MouseEvent(type, { bubbles: true }))
  })
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const screen = () => host.querySelector('.prototype-player')?.getAttribute('data-presented-frame')

  test.each(['hover', 'leave'] as const)('%s waits for a continuous interval and re-arms after cancellation', async trigger => {
    const { doc, home, hotspot, end, navigate, interactions } = fixture()
    interactions[hotspot.id] = [{ trigger, delayMs: 200, actions: [navigate] }]
    await mount(doc, home.id)
    const enter = () => pointer(hotspot.id, 'pointerover')
    const leave = () => pointer(hotspot.id, 'pointerout')
    if (trigger === 'leave') await enter()
    const [start, cancel] = trigger === 'hover' ? [enter, leave] : [leave, enter]
    await start()
    await advance(100)
    expect(screen()).toBe(home.id)
    await cancel()
    await advance(250)
    expect(screen()).toBe(home.id)
    await start()
    await advance(199)
    expect(screen()).toBe(home.id)
    await advance(1)
    expect(screen()).toBe(end.id)
  })

  test('zero and positive delays on the same event run independently in authored order', async () => {
    const { doc, home, hotspot, end, marker, navigate, show, interactions } = fixture()
    interactions[hotspot.id] = [
      { trigger: 'hover', delayMs: 0, actions: [show] },
      { trigger: 'hover', delayMs: 100, actions: [{ ...show, value: false }] },
      { trigger: 'hover', delayMs: 200, actions: [navigate] },
    ]
    await mount(doc, home.id)
    await pointer(hotspot.id, 'pointerover')
    expect(screen()).toBe(home.id)
    expect(renderedDocs.at(-1)?.nodes[marker.id]?.visible).toBe(true)
    await advance(100)
    expect(renderedDocs.at(-1)?.nodes[marker.id]?.visible).toBe(false)
    expect(screen()).toBe(home.id)
    await advance(100)
    expect(screen()).toBe(end.id)
  })

  test('same-deadline branches see live variables and earlier writes in the same transaction', async () => {
    const { doc, home, hotspot, end, navigate, interactions } = fixture()
    doc.designSystem = emptySystem()
    doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.activeModes.theme = 'Light'
    doc.designSystem.variables.count = { name: 'Count', kind: 'number', collection: 'theme', values: { Light: 0 } }
    interactions[hotspot.id] = [
      { trigger: 'click', actions: [{ kind: 'set-variable', target: 'count', value: 1 }] },
      { trigger: 'hover', delayMs: 150, condition: { variable: 'count', equals: 1 },
        actions: [{ kind: 'set-variable', target: 'count', value: 2 }] },
      { trigger: 'hover', delayMs: 150, condition: { variable: 'count', equals: 2 }, actions: [navigate] },
    ]
    await mount(doc, home.id)
    await pointer(hotspot.id, 'pointerover')
    await advance(75)
    await act(async () => { button(hotspot.id).click() })
    expect(screen()).toBe(home.id)
    await advance(75)
    expect(screen()).toBe(end.id)
  })

  test('while-hovering still starts and unwinds immediately alongside a delayed leave', async () => {
    const { doc, home, hotspot, end, marker, navigate, show, interactions } = fixture()
    interactions[hotspot.id] = [
      { trigger: 'while-hovering', actions: [show], endActions: [{ ...show, value: false }] },
      { trigger: 'leave', delayMs: 180, actions: [navigate] },
    ]
    await mount(doc, home.id)
    await pointer(hotspot.id, 'pointerover')
    expect(renderedDocs.at(-1)?.nodes[marker.id]?.visible).toBe(true)
    await pointer(hotspot.id, 'pointerout')
    expect(screen()).toBe(home.id)
    expect(renderedDocs.at(-1)?.nodes[marker.id]?.visible).toBe(false)
    await advance(180)
    expect(screen()).toBe(end.id)
  })

  test.each(['navigation', 'restart', 'pointercancel', 'modal', 'document'])('%s invalidates pending screen actions', async kind => {
    const { doc, home, hotspot, other, navigate, interactions } = fixture()
    interactions[hotspot.id] = [
      { trigger: 'hover', delayMs: 150, actions: [navigate] },
      { trigger: 'click', actions: [{ ...navigate, target: other.id, kind: kind === 'modal' ? 'overlay' : 'navigate' }] },
    ]
    await mount(doc, home.id)
    await pointer(hotspot.id, 'pointerover')
    expect(screen()).toBe(home.id)
    if (kind === 'restart') await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', key: 'r', bubbles: true }))
    })
    else if (kind === 'pointercancel') await pointer(hotspot.id, 'pointercancel')
    else if (kind === 'document') await mount(structuredClone(doc), home.id)
    else await act(async () => { button(hotspot.id).click() })
    await advance(200)
    if (kind === 'modal') expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    expect(screen()).toBe(kind === 'navigation' ? other.id : home.id)
  })

  test.each([true, false])('overlay owns its delayed interaction until dismissal (dismiss=%s)', async dismiss => {
    const { doc, home, hotspot, other, end, navigate, interactions } = fixture()
    const link = rect('Inside', 10, 10, 80, 40)
    doc.nodes[link.id] = link
    other.children = [link.id]
    interactions[hotspot.id] = [{ trigger: 'click', actions: [{ kind: 'overlay', target: other.id, transitionStyle: 'none' }] }]
    interactions[link.id] = [
      { trigger: 'hover', delayMs: 150, actions: [navigate] },
      { trigger: 'click', actions: [{ kind: 'close-overlay' }] },
    ]
    await mount(doc, home.id)
    await act(async () => { button(hotspot.id).click() })
    await pointer(link.id, 'pointerover')
    expect(screen()).toBe(home.id)
    if (dismiss) await act(async () => { button(link.id).click() })
    await advance(200)
    expect(screen()).toBe(dismiss ? home.id : end.id)
  })

  test.each(['normal', 'outside', 'cancel'])('touch down and up are separate from mouse events (%s)', async kind => {
    const { doc, home, hotspot, other, end, marker, navigate, show, interactions } = fixture()
    const wrong = { ...navigate, target: other.id }
    interactions[hotspot.id] = [
      { trigger: 'touch-down', actions: [show] },
      { trigger: 'touch-up', actions: [navigate] },
      { trigger: 'mouse-down', actions: [wrong] },
      { trigger: 'mouse-up', actions: [wrong] },
      { trigger: 'hover', actions: [wrong] },
      { trigger: 'leave', actions: [wrong] },
    ]
    await mount(doc, home.id)
    const send = (name: string, outside = false) => act(async () => {
      const input = new MouseEvent(name, { bubbles: true })
      Object.defineProperty(input, 'pointerType', { value: 'touch' })
      const target = outside ? document.body : button(hotspot.id)
      target.dispatchEvent(input)
    })
    await send('pointerover')
    expect(screen()).toBe(home.id)
    await send('pointerdown')
    expect(screen()).toBe(home.id)
    expect(renderedDocs.at(-1)?.nodes[marker.id]?.visible).toBe(true)
    await send(kind === 'cancel' ? 'pointercancel' : 'pointerup', kind === 'outside')
    if (kind === 'cancel') await send('pointerout')
    expect(screen()).toBe(kind === 'cancel' ? home.id : end.id)
  })

  test('mouse and touch-only handlers never fire for one another, and legacy links still accept a tap', async () => {
    const { doc, home, hotspot, other, end, navigate, interactions } = fixture()
    interactions[hotspot.id] = [
      { trigger: 'touch-down', actions: [navigate] },
      { trigger: 'touch-up', actions: [navigate] },
      { trigger: 'mouse-up', actions: [{ ...navigate, target: other.id }] },
    ]
    interactions[other.id] = [{ trigger: 'mouse-down', actions: [navigate] }]
    await mount(doc, home.id)
    const press = (id: string, type: string, pointerType: string) => act(async () => {
      const event = new MouseEvent(type, { bubbles: true })
      Object.defineProperty(event, 'pointerType', { value: pointerType })
      button(id).dispatchEvent(event)
    })
    await press(hotspot.id, 'pointerdown', 'mouse')
    expect(screen()).toBe(home.id)
    await press(hotspot.id, 'pointerup', 'mouse')
    expect(screen()).toBe(other.id)
    await press(other.id, 'pointerdown', 'touch')
    expect(screen()).toBe(end.id)
  })
})
