import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint } from './model'
import { DEVICE_FRAME_PRESETS } from './prototype-device'
import {
  computeFigmaPreviewMetrics,
  computeInitialInlineSize,
  computeInlinePreviewArea,
  fitInlinePreviewWindow,
  nextFigmaScaleMode,
  orderedPageFrames,
  resolveInitialFigmaStartNode,
  scaleDeviceMetrics,
  shouldUseTransparentOverlay,
} from './prototype-preview-layout'
import { PrototypePlayer } from './PrototypePlayer'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: ({ document, width, height, view, gpuFallbackOnBusy }: { document: { nodes: Record<string, { kind: string; width: number }> }; width: number; height: number; view: { zoom: number }; gpuFallbackOnBusy?: boolean }) =>
    React.createElement('div', {
      'data-testid': 'mock-kernel-surface', 'data-width': width, 'data-height': height, 'data-zoom': view.zoom,
      'data-gpu-fallback-on-busy': String(!!gpuFallbackOnBusy),
      'data-frame-widths': Object.values(document.nodes).filter(node => node.kind === 'frame').map(node => node.width).join(','),
    }),
}))

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id, zoom }: { id: string; zoom: number }) =>
    React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}`, 'data-zoom': zoom }),
}))

function mountDom(width = 1440, height = 900) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://design.invalid/' })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: height })
  const globals = [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent',
    'localStorage', 'sessionStorage',
  ] as const
  for (const key of globals) {
    const val = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    vi.stubGlobal(key, val)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  const host = dom.window.document.getElementById('root')!
  const root = createRoot(host)
  return { dom, host, root }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('prototype preview layout & parity math', () => {
  test('Figma scale modes compute responsive zoom without 900x720 clipping and cycle cleanly', () => {
    // 1920x1080 desktop frame in 1392x760 Present stage fills stage height cleanly (~70%) instead of 900px cap
    const presentFit = computeFigmaPreviewMetrics({
      frameWidth: 1920, frameHeight: 1080, stageWidth: 1392, stageHeight: 760, scaleMode: 'fit',
    })
    expect(presentFit.width).toBeGreaterThan(1300)
    expect(presentFit.width).toBeLessThanOrEqual(1392)
    expect(presentFit.height).toBe(760)
    expect(presentFit.percent).toBe(70)

    // 1920x1080 desktop frame in 500x300 Inline card fits inside card with zero horizontal overflow
    const inlineFit = computeFigmaPreviewMetrics({
      frameWidth: 1920, frameHeight: 1080, stageWidth: 500, stageHeight: 300, scaleMode: 'fit',
    })
    expect(inlineFit.width).toBeLessThanOrEqual(500)
    expect(inlineFit.height).toBeLessThanOrEqual(300)

    // Actual (100%), Width, Fill modes
    const actual = computeFigmaPreviewMetrics({
      frameWidth: 1920, frameHeight: 1080, stageWidth: 1000, stageHeight: 600, scaleMode: 'actual',
    })
    expect(actual.zoom).toBe(1)
    expect(actual.width).toBe(1000)
    expect(actual.height).toBe(600)

    const fitW = computeFigmaPreviewMetrics({
      frameWidth: 1920, frameHeight: 1080, stageWidth: 960, stageHeight: 400, scaleMode: 'width',
    })
    expect(fitW.zoom).toBeCloseTo(0.5, 4)

    const fill = computeFigmaPreviewMetrics({
      frameWidth: 1000, frameHeight: 1000, stageWidth: 1200, stageHeight: 600, scaleMode: 'fill',
    })
    expect(fill.zoom).toBeCloseTo(1.2, 4)

    // Fit zoom depends only on the frame box and stage, never on scroll overflow (#4856)
    const scrollFrame = computeFigmaPreviewMetrics({
      frameWidth: 393, frameHeight: 852, stageWidth: 1200, stageHeight: 760, scaleMode: 'fit', overflow: 'vertical',
    })
    const plainFrame = computeFigmaPreviewMetrics({
      frameWidth: 393, frameHeight: 852, stageWidth: 1200, stageHeight: 760, scaleMode: 'fit',
    })
    expect(scrollFrame.zoom).toBeCloseTo(plainFrame.zoom, 6)
    expect(scrollFrame.zoom).toBeCloseTo(760 / 852, 4)
    expect(scrollFrame.width).toBe(plainFrame.width)
    expect(scrollFrame.height).toBe(plainFrame.height)
    const tallScroll = computeFigmaPreviewMetrics({
      frameWidth: 390, frameHeight: 2200, stageWidth: 1200, stageHeight: 760, scaleMode: 'fit', overflow: 'vertical',
    })
    expect(tallScroll.zoom).toBeCloseTo(760 / 2200, 4)
    expect(tallScroll.height).toBe(760)

    // Z cycle order matches Figma Present
    expect(nextFigmaScaleMode('fit')).toBe('width')
    expect(nextFigmaScaleMode('width')).toBe('actual')
    expect(nextFigmaScaleMode('actual')).toBe('fill')
    expect(nextFigmaScaleMode('fill')).toBe('fit')
  })

  test('inline initial size adapts to landscape vs portrait aspect ratios and stays clamped', () => {
    const landscape = computeInitialInlineSize(1920, 1080, 1440, 900)
    expect(landscape.width).toBeGreaterThan(landscape.height)
    expect(landscape.width).toBeLessThanOrEqual(620)

    const portrait = computeInitialInlineSize(393, 852, 1440, 900)
    expect(portrait.height).toBeGreaterThan(portrait.width)
    expect(portrait.height).toBeLessThanOrEqual(660)
  })

  test('inline preview stays inside the canvas and restores its preferred size after expansion', () => {
    const preferred = { width: 300, height: 240 }
    const pos = { left: 450, top: 332 }
    const narrow = computeInlinePreviewArea(920, 650, { left: 240, right: 679, top: 38, bottom: 650 })
    expect(fitInlinePreviewWindow(narrow, preferred, pos)).toEqual({ left: 367, top: 332, ...preferred })
    const compact = computeInlinePreviewArea(700, 550, { left: 240, right: 459, top: 38, bottom: 550 })
    expect(fitInlinePreviewWindow(compact, preferred, pos)).toEqual({ left: 252, top: 298, width: 195, height: 240 })
    const expanded = computeInlinePreviewArea(1440, 940, { left: 240, right: 1199, top: 38, bottom: 940 })
    expect(fitInlinePreviewWindow(expanded, preferred, pos)).toEqual({ ...pos, ...preferred })
  })

  test('device frame bezel and Dynamic Island scale proportionally with zoom', () => {
    const iphone = DEVICE_FRAME_PRESETS.find(p => p.id === 'iphone-16-pro')!
    const full = scaleDeviceMetrics(iphone, 1)
    const half = scaleDeviceMetrics(iphone, 0.5)
    expect(half.bezelPx).toBeLessThan(full.bezelPx)
    expect(half.islandWidth).toBeLessThan(full.islandWidth)
    expect(half.islandHeight).toBeLessThan(full.islandHeight)
    expect(half.outerRadius).toBeLessThan(full.outerRadius)
  })

  test('orderedPageFrames sorts in reading order, skips component sets, and resolves selected frame', () => {
    const doc = blank('Multi')
    const f2 = node('frame', 500, 0, 320, 240); f2.name = 'Top Right'
    const f1 = node('frame', 0, 10, 320, 240); f1.name = 'Top Left'
    const f3 = node('frame', 0, 400, 320, 240); f3.name = 'Bottom Left'
    const child = node('rectangle', 20, 20, 60, 40); child.name = 'Inner Button'
    f2.children = [child.id]
    const compSet = node('section', 900, 0, 200, 100); compSet.componentSet = true
    const variant = node('frame', 10, 10, 80, 40); compSet.children = [variant.id]
    for (const item of [f2, f1, f3, child, compSet, variant]) doc.nodes[item.id] = item
    doc.pages[0].children = [f2.id, f1.id, f3.id, compSet.id]

    expect(orderedPageFrames(doc, doc.pages[0].id).map(f => f.name)).toEqual(['Top Left', 'Top Right', 'Bottom Left'])
    // Selecting a nested child resolves its outer frame when no authored flows exist
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [child.id], undefined, true)).toBe(f2.id)
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [f3.id], undefined, false)).toBe(f3.id)

    // Loose non-frame canvas layers before frames are skipped so Preview opens the first real Frame in reading order
    const looseImage = node('rectangle', -300, -300, 120, 120); looseImage.name = 'Loose Reference'
    doc.nodes[looseImage.id] = looseImage
    doc.pages[0].children.unshift(looseImage.id)
    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [], undefined, false)).toBe(f1.id)
  })

  test('shouldUseTransparentOverlay enables alpha export for rounded/translucent overlays in both Figma and Sketch', () => {
    const doc = blank('Overlays')
    const opaqueRect = node('frame', 0, 0, 200, 120)
    const roundedModal = node('frame', 0, 0, 200, 120)
    roundedModal.radii = [16, 16, 16, 16]
    const glassToast = node('frame', 0, 0, 200, 60)
    glassToast.fills = [{ ...paint('#111827'), opacity: 0.85 }]
    for (const n of [opaqueRect, roundedModal, glassToast]) doc.nodes[n.id] = n

    expect(shouldUseTransparentOverlay(doc, opaqueRect, false)).toBe(false)
    expect(shouldUseTransparentOverlay(doc, roundedModal, false)).toBe(true)
    expect(shouldUseTransparentOverlay(doc, glassToast, false)).toBe(true)
    expect(shouldUseTransparentOverlay(doc, roundedModal, true)).toBe(true)
  })
})

describe('mounted PrototypePlayer Figma & Sketch parity interactions', () => {
  test('Figma Present supports Z scale cycle, Left/Right stepping, R restart, Cmd+\\ chrome toggle, sidebar, and preserves overlays on unbound Escape', async () => {
    const { dom, host, root } = mountDom(1440, 900)
    const doc = blank('Present Deck')
    doc.schemaVersion = 39
    const s1 = node('frame', 0, 0, 1920, 1080); s1.name = 'Dashboard'
    const s2 = node('frame', 2000, 0, 1920, 1080); s2.name = 'Analytics'
    const modal = node('frame', 4100, 0, 320, 200); modal.name = 'Rounded Modal'; modal.radii = [16, 16, 16, 16]
    const trigger = node('rectangle', 40, 40, 120, 40); trigger.name = 'Open Modal'
    s1.children = [trigger.id]
    for (const item of [s1, s2, modal, trigger]) doc.nodes[item.id] = item
    doc.pages[0].children = [s1.id, s2.id, modal.id]
    doc.prototype = {
      flows: [{ id: 'flow-1', name: 'Main Flow', startNode: s1.id }],
      interactions: {
        [s1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: s2.id }] }],
        [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: modal.id }] }],
      },
    }

    let closed = 0
    try {
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: doc,
          pageId: doc.pages[0].id,
          startNode: s1.id,
          onClose: () => { closed++ },
        }))
      })

      const player = host.querySelector<HTMLElement>('.prototype-player')!
      expect(player.dataset.presentMode).toBe('true')
      expect(player.dataset.stageTone).toBe('dark')
      expect(player.dataset.scaleMode).toBe('fit')
      expect(host.querySelector('[data-testid="prototype-frame-counter"]')?.textContent).toContain('1 / 2')

      // Responsive sizing exceeds old 900px cap on 1440x900 stage
      const scrollEl = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
      expect(parseInt(scrollEl.style.width, 10)).toBeGreaterThan(1000)

      // Z cycles scale modes: fit -> width -> actual -> fill -> fit
      for (const expected of ['width', 'actual', 'fill', 'fit']) {
        await act(async () => {
          player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true }))
        })
        expect(player.dataset.scaleMode).toBe(expected)
      }

      // ArrowRight steps to frame 2, R restarts to frame 1
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }))
      })
      expect(host.querySelector('[data-testid="prototype-frame-counter"]')?.textContent).toContain('2 / 2')
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true }))
      })
      expect(host.querySelector('[data-testid="prototype-frame-counter"]')?.textContent).toContain('1 / 2')

      // Flows sidebar opens and jumps to Analytics
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="prototype-sidebar-toggle"]')!.click()
      })
      const sidebar = host.querySelector<HTMLElement>('[data-testid="prototype-flows-sidebar"]')!
      expect(sidebar).not.toBeNull()
      const analyticsBtn = [...sidebar.querySelectorAll('button')].find(b => b.textContent?.includes('Analytics'))!
      await act(async () => { analyticsBtn.click() })
      expect(host.querySelector('[data-testid="prototype-frame-counter"]')?.textContent).toContain('2 / 2')
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true }))
      })

      // Cmd+\ toggles presentation chrome visibility
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '\\', code: 'Backslash', metaKey: true, bubbles: true, cancelable: true }))
      })
      expect(host.querySelector('[data-testid="prototype-restore-toolbar"]')).not.toBeNull()
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="prototype-restore-toolbar"]')!.click()
      })
      expect(host.querySelector('[data-testid="prototype-restore-toolbar"]')).toBeNull()

      // Open rounded Figma overlay -> renders via TransparentOverlay with transparent background
      const openModalBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Open Modal"]')!
      await act(async () => { openModalBtn.click() })
      const overlayEl = host.querySelector<HTMLElement>('.prototype-overlay')!
      expect(overlayEl).not.toBeNull()
      expect(overlayEl.style.background).toBe('transparent')
      expect(host.querySelector(`[data-testid="mock-transparent-overlay-${modal.id}"]`)).not.toBeNull()

      // Unbound Escape in Figma Present preserves overlays instead of
      // dismissing them like a bound key interaction (#6188).
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(host.querySelector('.prototype-overlay')).not.toBeNull()
      expect(closed).toBe(0)

      // Explicit outside click closes the top overlay; Escape then closes the preview.
      const overlayBackdrop = host.querySelector<HTMLElement>(`[data-prototype-overlay="${modal.id}"]`)!
      await act(async () => { overlayBackdrop.click() })
      expect(host.querySelector('.prototype-overlay')).toBeNull()
      expect(closed).toBe(0)
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(closed).toBe(1)
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('Figma Inline Preview fits large 1920x1080 frame inside card without overflow and updates live on canvas edits', async () => {
    const { host, root } = mountDom(1440, 900)
    const doc = blank('Inline Live')
    const desktop = node('frame', 0, 0, 1920, 1080); desktop.name = 'Home v1'
    doc.nodes[desktop.id] = desktop
    doc.pages[0].children = [desktop.id]

    try {
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: doc,
          inline: true,
          pageId: doc.pages[0].id,
          startNode: desktop.id,
          onClose: () => {},
        }))
      })

      const card = host.querySelector<HTMLElement>('.prototype-player.prototype-inline-card')!
      const scrollEl = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
      expect(parseInt(scrollEl.style.width, 10)).toBeLessThanOrEqual(parseInt(card.style.width, 10))
      expect(card.querySelector('header strong')?.textContent).toContain('Home v1')
      expect([...host.querySelectorAll('[data-testid="mock-kernel-surface"]')].every(el => el.getAttribute('data-gpu-fallback-on-busy') === 'true')).toBe(true)

      // Edit canvas document while inline preview stays open -> title updates live
      const edited = structuredClone(doc)
      edited.nodes[desktop.id].name = 'Home v2 Live'
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: edited,
          inline: true,
          pageId: edited.pages[0].id,
          startNode: desktop.id,
          onClose: () => {},
        }))
      })
      expect(card.querySelector('header strong')?.textContent).toContain('Home v2 Live')
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('Figma Inline Preview marks opaque overlays and fixed layers as fail-fast GPU fallback surfaces', async () => {
    const { host, root } = mountDom(1440, 900)
    const doc = blank('Inline Overlay')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 260, 320); home.name = 'ProtoHome'; home.prototypeOverflow = 'vertical'
    const header = node('group', 0, 0, 260, 40); header.name = 'Fixed Header'; header.fixedToViewport = true
    const headerBg = node('rectangle', 0, 0, 260, 40); headerBg.fills = [paint('#fef08a')]
    header.children = [headerBg.id]
    const trigger = node('rectangle', 20, 60, 120, 40); trigger.name = 'Open overlay'
    home.children = [header.id, trigger.id]
    const overlay = node('frame', 0, 0, 180, 120); overlay.name = 'ProtoOverlay'; overlay.fills = [paint('#fef08a')]
    const red = node('rectangle', 20, 20, 60, 40); red.fills = [paint('#ef4444')]
    overlay.children = [red.id]
    doc.nodes = { [home.id]: home, [header.id]: header, [headerBg.id]: headerBg, [trigger.id]: trigger,
      [overlay.id]: overlay, [red.id]: red }
    doc.pages[0].children = [home.id, overlay.id]
    doc.prototype = {
      interactions: {
        [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
      },
    }
    try {
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: doc, inline: true, pageId: doc.pages[0].id, startNode: home.id, onClose: () => {},
        }))
      })
      const surfaces = () => [...host.querySelectorAll<HTMLElement>('[data-testid="mock-kernel-surface"]')]
      expect(surfaces().length).toBeGreaterThanOrEqual(2) // base + fixed layer
      expect(host.querySelector('[data-testid="prototype-fixed-layer"]')).not.toBeNull()
      expect(surfaces().every(el => el.dataset.gpuFallbackOnBusy === 'true')).toBe(true)
      await act(async () => {
        host.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${trigger.id}"]`)!.click()
      })
      expect(host.querySelector(`[data-prototype-overlay="${overlay.id}"]`)).not.toBeNull()
      expect(surfaces().every(el => el.dataset.gpuFallbackOnBusy === 'true')).toBe(true)
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('Figma Inline Options closes on Escape before the preview itself', async () => {
    const { dom, host, root } = mountDom(1440, 900)
    const doc = blank('Inline Esc'), first = node('frame', 0, 0, 400, 300), second = node('frame', 500, 0, 400, 300)
    doc.nodes[first.id] = first; doc.nodes[second.id] = second; doc.pages[0].children = [first.id, second.id]
    let closed = 0
    try {
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: doc, inline: true, pageId: doc.pages[0].id, startNode: first.id, onClose: () => { closed++ },
        }))
      })
      const options = host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
      options.open = true
      await act(async () => {
        options.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(options.open).toBe(false)
      expect(closed).toBe(0)
      await act(async () => {
        host.querySelector<HTMLElement>('.prototype-player')!.dispatchEvent(
          new dom.window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(closed).toBe(1)
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('Figma Inline Escape closes the preview when the last-frame pager disabled and focus fell to body', async () => {
    const { dom, host, root } = mountDom(1440, 900)
    const doc = blank('Inline Last'), first = node('frame', 0, 0, 400, 300), second = node('frame', 500, 0, 400, 300)
    doc.nodes[first.id] = first; doc.nodes[second.id] = second; doc.pages[0].children = [first.id, second.id]
    let closed = 0
    try {
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: doc, inline: true, pageId: doc.pages[0].id, startNode: first.id, onClose: () => { closed++ },
        }))
      })
      const next = host.querySelector<HTMLButtonElement>('[data-testid="prototype-next-frame"]')!
      await act(async () => next.click())
      expect(next.disabled).toBe(true)
      await act(async () => {
        dom.window.document.body.focus()
        dom.window.document.body.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
        }))
      })
      expect(closed).toBe(1)
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('Figma Inline Options expose Responsive and Follow prototype instead of scaling the authored frame', async () => {
    const { host, root } = mountDom(1440, 900)
    const doc = blank('Inline Responsive'), first = node('frame', 0, 0, 1920, 1080), second = node('frame', 2100, 0, 1920, 1080)
    doc.nodes[first.id] = first; doc.nodes[second.id] = second; doc.pages[0].children = [first.id, second.id]
    const followed: string[] = []
    try {
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: doc, inline: true, pageId: doc.pages[0].id, startNode: first.id,
          onClose: () => {}, onFollowFrame: id => followed.push(id),
        }))
      })
      const player = host.querySelector<HTMLElement>('.prototype-player')!
      const responsive = host.querySelector<HTMLInputElement>('[data-testid="prototype-responsive-toggle"]')!
      expect(responsive).not.toBeNull()
      const scrollEl = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
      const frameWidths = () => (host.querySelector<HTMLElement>('[data-testid="mock-kernel-surface"]')!.dataset.frameWidths || '')
        .split(',').filter(Boolean).map(Number)
      const scaled = Number(scrollEl.dataset.zoomPercent)
      expect(scaled).toBeLessThan(50)
      expect(Math.min(...frameWidths())).toBe(1920)
      await act(async () => { responsive.click() })
      expect(player.dataset.responsive).toBe('true')
      expect(Number(scrollEl.dataset.zoomPercent)).toBe(100)
      // Responsive relayouts the current frame at the container size; it does
      // not keep the authored 1920-wide scaling snapshot.
      expect(Math.min(...frameWidths())).toBeLessThan(600)
      expect(Math.max(...frameWidths())).toBe(1920)

      const follow = host.querySelector<HTMLInputElement>('[data-testid="prototype-follow-prototype"]')!
      await act(async () => { follow.click() })
      expect(followed.at(-1)).toBe(first.id)
      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-next-frame"]')!.click() })
      expect(followed.at(-1)).toBe(second.id)
      await act(async () => { follow.click() })
      const count = followed.length
      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-prev-frame"]')!.click() })
      expect(followed).toHaveLength(count)
      expect(player.dataset.followPrototype).toBeUndefined()
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('Figma Inline Options resize the window to 100% and reset a freely dragged aspect ratio', async () => {
    const { dom, host, root } = mountDom(1440, 900)
    const doc = blank('Inline Resize'), frame = node('frame', 0, 0, 400, 300)
    doc.nodes[frame.id] = frame; doc.pages[0].children = [frame.id]
    try {
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: doc, inline: true, pageId: doc.pages[0].id, startNode: frame.id, onClose: () => {},
        }))
      })
      const card = host.querySelector<HTMLElement>('.prototype-inline-card')!
      const handle = host.querySelector<HTMLElement>('[data-testid="prototype-inline-resize"]')!
      const pointer = (type: string, x: number, y: number) => new dom.window.MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y,
      })
      await act(async () => handle.dispatchEvent(pointer('pointerdown', 0, 0)))
      await act(async () => handle.dispatchEvent(pointer('pointermove', 80, 120)))
      await act(async () => handle.dispatchEvent(pointer('pointerup', 80, 120)))
      const stretched = { width: parseInt(card.style.width, 10), height: parseInt(card.style.height, 10) }
      expect(stretched.width / stretched.height).not.toBeCloseTo(400 / 300, 2)

      await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="prototype-reset-aspect"]')!.click())
      const ratio = (parseInt(card.style.width, 10) - 20) / (parseInt(card.style.height, 10) - 56)
      expect(ratio).toBeCloseTo(400 / 300, 1)

      await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="prototype-resize-window"]')!.click())
      expect(parseInt(card.style.width, 10)).toBeGreaterThanOrEqual(300)
      expect(parseInt(card.style.height, 10)).toBeGreaterThanOrEqual(240)
      expect(parseInt(card.style.width, 10)).toBeLessThanOrEqual(dom.window.innerWidth - 24)
      expect(parseInt(card.style.height, 10)).toBeLessThanOrEqual(dom.window.innerHeight - 96)
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('Sketch Preview supports Left/Right stepping, R restart, wide non-native viewport, and overlay-first Escape', async () => {
    const { dom, host, root } = mountDom(1600, 1000)
    const doc = blank('Sketch Preview')
    doc.schemaVersion = 39
    const f1 = node('frame', 0, 0, 1440, 900); f1.name = 'Landing'
    const f2 = node('frame', 1600, 0, 1440, 900); f2.name = 'Checkout'
    const sheet = node('frame', 3200, 0, 320, 200); sheet.name = 'Confirm Sheet'
    const openSheet = node('rectangle', 20, 20, 100, 40); openSheet.name = 'Show Confirm'
    f1.children = [openSheet.id]
    for (const item of [f1, f2, sheet, openSheet]) doc.nodes[item.id] = item
    doc.pages[0].children = [f1.id, f2.id, sheet.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [openSheet.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: sheet.id }] }],
      },
    }

    let closed = 0
    try {
      await act(async () => {
        root.render(React.createElement(PrototypePlayer, {
          document: doc,
          sketch: true,
          pageId: doc.pages[0].id,
          startNode: f1.id,
          onClose: () => { closed++ },
        }))
      })

      const player = host.querySelector<HTMLElement>('.prototype-player')!
      const scrollEl = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
      // Non-native Sketch preview adapts beyond old 900px cap on 1600x1000 viewport
      expect(parseInt(scrollEl.style.width, 10)).toBeGreaterThan(950)

      const framePicker = () => player.querySelector<HTMLElement>('[data-testid="prototype-frame-picker"]')!
      expect(framePicker().dataset.current).toBe(f1.id)

      // ArrowRight steps to Checkout; R restarts to Landing
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }))
      })
      expect(framePicker().dataset.current).toBe(f2.id)

      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true }))
      })
      expect(framePicker().dataset.current).toBe(f1.id)

      // Open overlay -> first Escape closes overlay, second Escape closes preview
      await act(async () => {
        host.querySelector<HTMLButtonElement>('button[aria-label="Show Confirm"]')!.click()
      })
      expect(host.querySelector('.prototype-overlay')).not.toBeNull()
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(host.querySelector('.prototype-overlay')).toBeNull()
      expect(closed).toBe(0)

      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(closed).toBe(1)
    } finally {
      await act(async () => root.unmount())
    }
  })
})
