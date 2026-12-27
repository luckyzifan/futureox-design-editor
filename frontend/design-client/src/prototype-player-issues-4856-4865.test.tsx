// Regression contracts for #4856 and #4865. jsdom DOM/CSS contracts only:
// no real Electron window or pixel/GPU acceptance is run here.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { PrototypePlayer } from './PrototypePlayer'
import { filterFramePresets } from './frame-presets'
import { DEVICE_FRAME_PRESETS, resolveDeviceFrame } from './prototype-device'
import { computeFigmaPreviewMetrics } from './prototype-preview-layout'
import { writePrototypeDevicePreset, writePrototypeScrollBehavior } from './prototype-presentation'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { width: number; height: number; transparent?: boolean }) =>
    React.createElement('div', {
      'data-testid': 'mock-kernel-surface',
      'data-width': props.width,
      'data-height': props.height,
      'data-transparent': String(!!props.transparent),
    }),
}))

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) => React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'HTMLSelectElement', 'HTMLDetailsElement', 'HTMLCanvasElement', 'SVGElement', 'Element',
  'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'InputEvent', 'ResizeObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage', 'crypto', 'DOMRect',
  'getComputedStyle',
] as const

let dom: ReturnType<typeof installDom> | null = null
let mount: HTMLDivElement | null = null
let root: Root | null = null
const cleanups: Array<() => void> = []

beforeEach(() => {
  dom = installDom(DOM_GLOBALS, '<!doctype html><html><body><div id="root"></div></body></html>')
  const matchMedia = (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 1200 })
  Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: matchMedia })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    matchMedia,
  })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} })
  mount = document.getElementById('root') as HTMLDivElement
  root = createRoot(mount)
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'light', sketchFrameOrder: 'ltr' })
})

afterEach(async () => {
  vi.useRealTimers()
  cleanups.splice(0).forEach(cleanup => cleanup())
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  mount = null
  interfacePreference.reset()
  dom?.window.close()
  dom = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function flush(times = 8) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve()
  })
}

describe('#4856 full-screen prototype presentation', () => {
  test('Fit zoom is identical for equal scrolling and non-scrolling frames', () => {
    for (const overflow of [undefined, 'none', 'vertical', 'horizontal', 'both'] as const) {
      const metrics = computeFigmaPreviewMetrics({
        frameWidth: 393, frameHeight: 852, stageWidth: 1200, stageHeight: 760, scaleMode: 'fit', overflow,
      })
      expect(metrics.zoom).toBeCloseTo(760 / 852, 6)
      expect(metrics.percent).toBe(89)
    }
  })

  test('applies authored frame radii and overflow clipping to the borderless viewport and pinned children', async () => {
    const doc = blank('Rounded scroll')
    doc.schemaVersion = 39
    const frame = node('frame', 0, 0, 393, 852)
    frame.name = 'Home Screen'
    frame.radii = [36, 36, 36, 36]
    frame.clip = true
    frame.prototypeOverflow = 'vertical'
    frame.fills = [paint('#0f172a')]
    const fixed = node('rectangle', 0, 0, 393, 64)
    fixed.name = 'Sticky Nav'
    fixed.fixedToViewport = true
    fixed.fills = [paint('#111827')]
    const sticky = node('rectangle', 0, 120, 393, 48)
    sticky.name = 'Sticky Bar'
    sticky.fills = [paint('#334155')]
    writePrototypeScrollBehavior(doc, sticky, 'sticky')
    const body = node('rectangle', 0, 0, 393, 1400)
    body.name = 'Body'
    body.fills = [paint('#f8fafc')]
    frame.children = [fixed.id, sticky.id, body.id]
    doc.nodes = { [frame.id]: frame, [fixed.id]: fixed, [sticky.id]: sticky, [body.id]: body }
    doc.pages[0].children = [frame.id]
    doc.prototype = { interactions: {} }

    await act(async () => {
      root!.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={frame.id} onClose={() => {}} />)
    })
    await flush()
    const viewport = mount!.querySelector<HTMLElement>('[data-testid="prototype-viewport"]')!
    expect(viewport.style.borderRadius).toBe('36px 36px 36px 36px')
    expect(viewport.style.overflow).toBe('hidden')
    const scroll = mount!.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    expect(viewport.contains(scroll)).toBe(true)
    expect(viewport.contains(mount!.querySelector('[data-testid="prototype-fixed-layer"]'))).toBe(true)
    expect(viewport.contains(mount!.querySelector('[data-testid="prototype-sticky-layer"]'))).toBe(true)
  })

  test('transition reaches progress 1 at the authored duration and unmounts the previous frame', async () => {
    vi.useFakeTimers()
    installTestGlobals({
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    })
    const doc = blank('Ghost cleanup')
    doc.schemaVersion = 39
    const from = node('frame', 0, 0, 260, 320)
    from.name = 'Home Screen'
    from.fills = [paint('#ffffff')]
    const to = node('frame', 400, 0, 300, 400)
    to.name = 'Detail Screen'
    to.fills = [paint('#0f172a')]
    writePrototypeDevicePreset(doc, to, 'iphone-16-pro')
    const go = node('rectangle', 20, 20, 120, 40)
    go.name = 'Go Detail'
    go.fills = [paint('#16a34a')]
    from.children = [go.id]
    doc.nodes = { [from.id]: from, [to.id]: to, [go.id]: go }
    doc.pages[0].children = [from.id, to.id]
    doc.prototype = {
      interactions: {
        [go.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'navigate', target: to.id, transitionStyle: 'dissolve',
            transitionShouldSmartAnimate: false, durationMs: 300,
          }],
        }],
      },
    }

    await act(async () => {
      root!.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={from.id} onClose={() => {}} />)
    })
    await act(async () => {
      mount!.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${go.id}"]`)!.click()
    })
    const player = mount!.querySelector<HTMLElement>('.prototype-player')!
    expect(player.dataset.transitionProgress).not.toBe('1')
    const previous = mount!.querySelector<HTMLElement>('[data-testid="prototype-previous-layer"]')!
    expect(previous).not.toBeNull()
    // The departing frame shares the centered target viewport offset but keeps its own bounds.
    expect(previous.style.left).toBe('51px')
    expect(previous.style.top).toBe('237px')
    expect(previous.style.width).toBe('260px')
    expect(previous.style.height).toBe('320px')
    expect(previous.style.overflow).toBe('hidden')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(mount!.querySelector<HTMLElement>('.prototype-player')!.dataset.transitionProgress).toBe('1')
    expect(mount!.querySelector('[data-testid="prototype-previous-layer"]')).toBeNull()
    expect(mount!.querySelectorAll('[data-testid="mock-kernel-surface"]')).toHaveLength(1)
  })
})

describe('#4865 prototype device crop and presets', () => {
  test('clamps frame offsets and aligns fixed/sticky layers with the centered frame viewport', async () => {
    const doc = blank('Centered crop')
    doc.schemaVersion = 39
    const frame = node('frame', 0, 0, 300, 400)
    frame.name = 'Small Frame'
    frame.prototypeOverflow = 'vertical'
    frame.radii = [20, 20, 20, 20]
    const fixed = node('rectangle', 0, 0, 300, 50)
    fixed.name = 'Fixed Nav'
    fixed.fixedToViewport = true
    const sticky = node('rectangle', 0, 90, 300, 36)
    sticky.name = 'Sticky Row'
    writePrototypeScrollBehavior(doc, sticky, 'sticky')
    const body = node('rectangle', 0, 0, 300, 900)
    body.name = 'Long Body'
    frame.children = [fixed.id, sticky.id, body.id]
    const neighbor = node('frame', 320, 0, 300, 400)
    neighbor.name = 'Neighbor'
    doc.nodes = { [frame.id]: frame, [fixed.id]: fixed, [sticky.id]: sticky, [body.id]: body, [neighbor.id]: neighbor }
    doc.pages[0].children = [frame.id, neighbor.id]
    doc.prototype = { interactions: {} }
    writePrototypeDevicePreset(doc, frame, 'iphone-16-pro')

    await act(async () => {
      root!.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={frame.id} onClose={() => {}} />)
    })
    await flush()
    const scroll = mount!.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    expect(parseFloat(scroll.style.width) / parseFloat(scroll.style.height)).toBeCloseTo(402 / 874, 3)
    const fixedLayer = mount!.querySelector<HTMLElement>('[data-testid="prototype-fixed-layer"]')!
    const stickyLayer = mount!.querySelector<HTMLElement>('[data-testid="prototype-sticky-layer"]')!
    for (const layer of [fixedLayer, stickyLayer]) {
      expect(layer.style.left).toBe('51px')
      expect(layer.style.top).toBe('237px')
      expect(layer.style.width).toBe('300px')
      expect(layer.style.height).toBe('400px')
    }
    const baseSurface = mount!.querySelector<HTMLElement>('[data-testid="mock-kernel-surface"]')!
    expect(baseSurface.dataset.width).toBe('300')
    expect(baseSurface.dataset.height).toBe('400')
  })

  test('a frame larger than its auto device clamps to the top-left instead of clipping authored content', async () => {
    const doc = blank('Oversized crop')
    doc.schemaVersion = 39
    const oversized = node('frame', 0, 0, 402, 874)
    oversized.name = 'Oversized'
    doc.nodes = { [oversized.id]: oversized }
    doc.pages[0].children = [oversized.id]
    doc.prototype = { interactions: {} }
    writePrototypeDevicePreset(doc, oversized, 'iphone-16')
    await act(async () => {
      root!.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={oversized.id} onClose={() => {}} />)
    })
    await flush()
    const surface = mount!.querySelector<HTMLElement>('[data-testid="mock-kernel-surface"]')!
    expect(surface.dataset.width).toBe('402')
    const holder = surface.closest<HTMLElement>('[style*="left: 0px"]')!
    expect(holder).not.toBeNull()
    expect(holder.style.top).toBe('0px')
  })

  test('device presets match Figma 126.13.5 phone dimensions and auto-detect orientation and watches', () => {
    const byId = (id: string) => DEVICE_FRAME_PRESETS.find(preset => preset.id === id)
    expect(byId('iphone-16-pro')).toMatchObject({ width: 402, height: 874 })
    expect(byId('iphone-17')).toMatchObject({ width: 402, height: 874, supportsOrientation: true })
    expect(byId('iphone-17-air')).toMatchObject({ width: 420, height: 912, supportsOrientation: true })
    expect(byId('iphone-17-pro')).toMatchObject({ width: 402, height: 874, supportsOrientation: true })
    expect(byId('iphone-17-pro-max')).toMatchObject({ width: 440, height: 956, supportsOrientation: true })
    expect(byId('iphone-18-pro')).toMatchObject({ width: 402, height: 874, supportsOrientation: true })
    expect(byId('iphone-18-pro-max')).toMatchObject({ width: 440, height: 956, supportsOrientation: true })
    expect(byId('desktop-1440')).toMatchObject({ width: 1440, height: 1024 })

    expect(resolveDeviceFrame('auto', 400, 400).id).toBe('none')
    expect(resolveDeviceFrame('auto', 402, 874)).toMatchObject({ id: 'iphone-16-pro', width: 402, height: 874 })
    expect(resolveDeviceFrame('auto', 852, 393)).toMatchObject({ width: 852, height: 393, supportsOrientation: true })
    expect(resolveDeviceFrame('auto', 410, 502).id).toBe('apple-watch-ultra')
    for (const [width, height] of [[136, 170], [162, 197], [176, 215], [187, 223], [184, 224], [198, 242], [208, 248]] as const) {
      expect(resolveDeviceFrame('auto', width, height).category).toBe('watch')
    }

    // Current Figma 126.13.7 phone presets stay available without fictional entries (#8188).
    const names = filterFramePresets('', 'phone').map(preset => preset.name)
    expect(names).toEqual(expect.arrayContaining([
      'iPhone 17', 'iPhone 16 & 17 Pro',
      'iPhone 16 & 17 Pro Max', 'iPhone Air',
      'Android Compact', 'Android Medium',
    ]))
    for (const fictional of ['iPhone 18 Pro', 'iPhone 18 Pro Max', 'iPhone Duo, Closed', 'iPhone Duo, Open']) {
      expect(names).not.toContain(fictional)
    }
  })
})
