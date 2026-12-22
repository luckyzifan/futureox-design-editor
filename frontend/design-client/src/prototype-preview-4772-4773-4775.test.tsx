// Regression contracts for #4772, #4773 and #4775. jsdom DOM/CSS contracts
// only: no real Electron window or pixel/GPU acceptance was run.
import { readFileSync } from 'node:fs'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, type DesignDocument } from './model'
import { PrototypePlayer } from './PrototypePlayer'
import type { PrototypeWindowBridge, PrototypeWindowState } from './prototype-window-contract'

const surfaces = vi.hoisted(() => [] as Array<{ document: unknown; width: number; height: number; transparent?: boolean }>)

vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: unknown; width: number; height: number; transparent?: boolean }) => {
    surfaces.push(props)
    return React.createElement('div', {
      'data-testid': 'mock-kernel-surface',
      'data-width': props.width,
      'data-height': props.height,
      'data-transparent': String(!!props.transparent),
    })
  },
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
  surfaces.length = 0
  dom = installDom(DOM_GLOBALS, '<!doctype html><html><body><div id="root"></div></body></html>')
  const matchMedia = (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })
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
  cleanups.splice(0).forEach(cleanup => cleanup())
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  mount = null
  document.documentElement.removeAttribute('data-sketch-appearance')
  document.documentElement.removeAttribute('data-prototype-window')
  interfacePreference.reset()
  dom?.window.close()
  dom = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function flush(times = 12) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve()
  })
}

function frameDocument() {
  const doc = blank('Preview issues')
  doc.schemaVersion = 39
  const frame = node('frame', 0, 0, 340, 420)
  frame.name = 'HomeScreen'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.prototype = { flows: [{ id: 'main', name: 'Main Flow', startNode: frame.id }], interactions: {} }
  return { doc, frame }
}

describe('#4772 prototype preview options, mode identity and device frame', () => {
  test('choosing a portaled AppSelect option keeps the options popover open', async () => {
    const { doc } = frameDocument()
    await act(async () => {
      root!.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={doc.pages[0].children[0]} onClose={() => {}} />)
    })
    const options = mount!.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
    options.open = true
    const player = mount!.querySelector<HTMLElement>('.prototype-player')!
    const trigger = mount!.querySelector<HTMLButtonElement>('[data-testid="prototype-scale-select"]')!
    await act(async () => { trigger.click() })
    const menu = document.querySelector<HTMLElement>('[data-testid="prototype-scale-select-menu"]')!
    expect(menu).not.toBeNull()
    const option = menu.querySelector<HTMLButtonElement>('[data-value="actual"]')!
    await act(async () => {
      option.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(options.open).toBe(true)
    await act(async () => { option.click() })
    expect(options.open).toBe(true)
    expect(player.dataset.scaleMode).toBe('actual')
    expect(trigger.textContent).toContain('Actual size (100%)')

    // A real outside pointerdown still dismisses the popover.
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(options.open).toBe(false)
  })

  test('Figma mode switching keeps device, scale and navigation state; App key excludes kind', async () => {
    const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    const previewKey = appSource.match(/<DeferredPanel key=\{`\$\{showPrototype[^`]*`\}/)?.[0] ?? ''
    expect(previewKey).toContain('showPrototype.startNode')
    expect(previewKey).not.toContain('showPrototype.kind')

    const doc = blank('Mode swap')
    doc.schemaVersion = 39
    const first = node('frame', 0, 0, 340, 420); first.name = 'First'
    const second = node('frame', 400, 0, 340, 420); second.name = 'Second'
    const next = node('rectangle', 20, 20, 100, 40); next.name = 'Next'
    first.children = [next.id]
    doc.nodes = { [first.id]: first, [second.id]: second, [next.id]: next }
    doc.pages[0].children = [first.id, second.id]
    doc.prototype = {
      flows: [{ id: 'main', name: 'Main Flow', startNode: first.id }],
      interactions: { [next.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: second.id }] }] },
    }
    const render = async (inline: boolean) => {
      await act(async () => {
        root!.render(<PrototypePlayer
          document={doc}
          inline={inline}
          presentation={!inline}
          pageId={doc.pages[0].id}
          startNode={first.id}
          onTogglePresent={() => {}}
          onClose={() => {}}
        />)
      })
    }
    await render(true)
    const options = mount!.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
    options.open = true
    const scale = mount!.querySelector<HTMLButtonElement>('[data-testid="prototype-scale-select"]')!
    await act(async () => { scale.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="prototype-scale-select-menu"] [data-value="actual"]')!.click()
    })
    const device = mount!.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select"]')!
    await act(async () => { device.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select-menu"] [data-value="iphone-16"]')!.click()
    })
    await act(async () => {
      mount!.querySelector<HTMLButtonElement>('[data-testid="prototype-device-orientation"]')!.click()
    })
    // Navigate to the second frame so history/current frame must survive too.
    await act(async () => {
      mount!.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${next.id}"]`)!.click()
    })
    expect(mount!.querySelector<HTMLElement>('[data-testid="prototype-device-shell"]')?.dataset.deviceOrientation).toBe('landscape')

    await render(false)
    const player = mount!.querySelector<HTMLElement>('.prototype-player')!
    expect(player.dataset.presentMode).toBe('true')
    expect(player.dataset.scaleMode).toBe('actual')
    const shell = mount!.querySelector<HTMLElement>('[data-testid="prototype-device-shell"]')!
    expect(shell.dataset.deviceFrame).toBe('iphone-16')
    expect(shell.dataset.deviceOrientation).toBe('landscape')
    expect(player.dataset.presentedFrame).toBe(second.id)
    expect(mount!.querySelector<HTMLElement>('.prototype-inline-header')).toBeNull()
    expect(mount!.querySelector<HTMLButtonElement>('[data-testid="prototype-back"]')?.disabled).toBe(false)

    await render(true)
    expect(mount!.querySelector<HTMLElement>('.prototype-player')!.dataset.scaleMode).toBe('actual')
    expect(mount!.querySelector<HTMLElement>('[data-testid="prototype-device-shell"]')?.dataset.deviceOrientation).toBe('landscape')
    expect(mount!.querySelector<HTMLElement>('.prototype-inline-header strong')?.textContent).toBe('Second')
    expect(mount!.querySelector<HTMLButtonElement>('[data-testid="prototype-back"]')?.disabled).toBe(false)
  })

  test('landscape device rotates cutouts and centers a clipped frame instead of painting page canvas', async () => {
    const doc = blank('Landscape device')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 340, 420); home.name = 'HomeScreen'
    home.fills = [paint('#ffffff')]
    const neighbor = node('frame', 360, 0, 340, 420); neighbor.name = 'Neighbor'
    neighbor.fills = [paint('#ff00ff')]
    doc.nodes = { [home.id]: home, [neighbor.id]: neighbor }
    doc.pages[0].children = [home.id, neighbor.id]
    doc.prototype = { flows: [{ id: 'main', name: 'Main Flow', startNode: home.id }], interactions: {} }
    await act(async () => {
      root!.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={home.id} onClose={() => {}} />)
    })
    const options = mount!.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
    options.open = true
    await act(async () => { mount!.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select"]')!.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select-menu"] [data-value="iphone-16"]')!.click()
    })
    await act(async () => { mount!.querySelector<HTMLButtonElement>('[data-testid="prototype-device-orientation"]')!.click() })
    const shell = mount!.querySelector<HTMLElement>('[data-testid="prototype-device-shell"]')!
    expect(shell.dataset.deviceOrientation).toBe('landscape')
    const scroll = mount!.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    expect(parseFloat(scroll.style.width) / parseFloat(scroll.style.height)).toBeCloseTo(852 / 393, 2)
    expect(scroll.style.overflowY).toBe('hidden')

    const island = mount!.querySelector<HTMLElement>('.prototype-device-island')!
    expect(island.style.top).toBe('50%')
    expect(island.style.left).not.toBe('50%')
    expect(island.style.transform).toContain('rotate(90deg)')
    const css = readFileSync(new URL('./chrome-polish.css', import.meta.url), 'utf8')
    expect(css).toContain('.prototype-device-shell[data-device-orientation="landscape"] .prototype-device-island')
    expect(css).toContain('.prototype-device-shell[data-device-orientation="landscape"] .prototype-device-camera')

    // The frame surface is clipped to the authored frame rect (340x420) and
    // centered inside the 852x393 device viewport; a frame taller than the
    // screen clamps its top-left origin to 0 instead of clipping authored content.
    const surface = mount!.querySelector<HTMLElement>('[data-testid="mock-kernel-surface"]')!
    expect(surface.dataset.width).toBe('340')
    expect(surface.dataset.height).toBe('420')
    const holder = surface.closest<HTMLElement>('[style*="left: 256px"]')
    expect(holder).not.toBeNull()
    expect(holder!.style.top).toBe('0px')
    expect(surfaces.at(-1)?.document).not.toBeNull()
    const rendered = surfaces.at(-1)?.document as DesignDocument
    expect(rendered.nodes[neighbor.id]?.visible).toBe(false)
  })
})

describe('#4773 fixed and sticky layers align with the scroll content viewport', () => {
  test('fixed and sticky layers match clientWidth/clientHeight when a scrollbar occupies gutter space', async () => {
    const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) { return this.getAttribute?.('data-testid') === 'prototype-scroll' ? 330 : 0 },
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) { return this.getAttribute?.('data-testid') === 'prototype-scroll' ? 400 : 0 },
    })
    cleanups.push(() => {
      if (originalWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalWidth)
      else delete (HTMLElement.prototype as unknown as { clientWidth?: number }).clientWidth
      if (originalHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight)
      else delete (HTMLElement.prototype as unknown as { clientHeight?: number }).clientHeight
    })

    const doc = blank('Fixed gutter')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 340, 420); screen.name = 'HomeScreen'
    screen.prototypeOverflow = 'vertical'
    screen.clip = true
    const header = node('rectangle', 0, 0, 340, 60); header.name = 'Nav'; header.fixedToViewport = true
    header.fills = [paint('#111111')]
    const stickyBar = node('rectangle', 0, 120, 340, 40); stickyBar.name = 'Sticky'; stickyBar.stickyScroll = true
    const body = node('rectangle', 0, 60, 340, 900); body.name = 'Body'
    const target = node('frame', 400, 0, 340, 420); target.name = 'Target'
    screen.children = [header.id, stickyBar.id, body.id]
    doc.nodes = { [screen.id]: screen, [header.id]: header, [stickyBar.id]: stickyBar, [body.id]: body, [target.id]: target }
    doc.pages[0].children = [screen.id, target.id]
    doc.prototype = { interactions: { [header.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }] } }

    await act(async () => {
      root!.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={screen.id} onClose={() => {}} />)
    })
    await flush()
    const scroll = mount!.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    expect(scroll.style.width).toBe('340px')
    const fixedLayer = mount!.querySelector<HTMLElement>('[data-testid="prototype-fixed-layer"]')!
    const stickyLayer = mount!.querySelector<HTMLElement>('[data-testid="prototype-sticky-layer"]')!
    for (const layer of [fixedLayer, stickyLayer]) {
      expect(layer.style.width).toBe('330px')
      expect(layer.style.height).toBe('400px')
      expect(layer.style.overflow).toBe('hidden')
      const surface = layer.querySelector<HTMLElement>('[data-testid="mock-kernel-surface"]')!
      expect(surface.dataset.width).toBe('330')
      expect(surface.dataset.height).toBe('400')
    }
    expect(fixedLayer.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${header.id}"]`)).not.toBeNull()
    await act(async () => {
      fixedLayer.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${header.id}"]`)!.click()
    })
    expect(mount!.querySelector<HTMLElement>('.prototype-player')!.dataset.presentedFrame).toBe(target.id)
  })
})

describe('#4775 standalone Sketch preview live edits and options chrome', () => {
  test('ordinary main-canvas revisions update in place and preserve history, scroll and overlays; replay/deletion reset', async () => {
    const { Preview } = await import('./PrototypeWindow')
    const doc = blank('Live preview')
    doc.schemaVersion = 39
    const screenA = node('frame', 0, 0, 320, 480); screenA.name = 'Screen A'
    const go = node('rectangle', 20, 20, 100, 40); go.name = 'Go B'
    screenA.children = [go.id]
    const screenB = node('frame', 400, 0, 320, 480); screenB.name = 'Screen B'
    const target = node('rectangle', 20, 20, 100, 40); target.name = 'Btn Target'; target.fills = [paint('#16A34A')]
    const openOverlay = node('rectangle', 20, 80, 100, 40); openOverlay.name = 'Open Overlay'
    screenB.children = [target.id, openOverlay.id]
    const overlay = node('frame', 800, 0, 200, 160); overlay.name = 'Overlay'
    const overlayItem = node('rectangle', 10, 10, 60, 30); overlayItem.name = 'Overlay Item'
    overlay.children = [overlayItem.id]
    doc.nodes = { [screenA.id]: screenA, [go.id]: go, [screenB.id]: screenB, [target.id]: target, [openOverlay.id]: openOverlay, [overlay.id]: overlay, [overlayItem.id]: overlayItem }
    doc.pages[0].children = [screenA.id, screenB.id, overlay.id]
    doc.prototype = {
      flows: [{ id: 'main', name: 'Main Flow', startNode: screenA.id }],
      interactions: {
        [go.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenB.id }] }],
        [openOverlay.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id, overlayPosition: { origin: 'center', padding: 0, background: true } }] }],
      },
    }
    let state: PrototypeWindowState = {
      revision: 1,
      snapshot: JSON.stringify(doc),
      start: screenA.id,
      page: doc.pages[0].id,
      selection: null,
      locale: 'en',
      follow: false,
      floating: false,
      playbackRequest: 0,
    }
    let listener: (() => void) | undefined
    const host: PrototypeWindowBridge = {
      async close() {},
      async read(last) {
        return last === state.revision ? { ...state, snapshot: undefined } : { ...state }
      },
      onChange(callback) { listener = callback; return () => { listener = undefined } },
      follow: async () => {},
      floating: async () => {},
      flag: async () => {},
      reveal: async () => {},
    }
    await act(async () => { root!.render(<Preview host={host} />) })
    await flush(20)
    await vi.waitFor(() => expect(mount!.querySelector('.prototype-player[data-sketch-preview]')).not.toBeNull())
    const header = () => mount!.querySelector<HTMLElement>('.prototype-player[data-sketch-preview] header')!
    const back = () => header().querySelector<HTMLButtonElement>('button:first-child')!
    expect(back().disabled).toBe(true)

    await act(async () => {
      mount!.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${go.id}"]`)!.click()
    })
    expect(back().disabled).toBe(false)
    expect(document.title).toContain('Screen B')
    await vi.waitFor(() => {
      expect(mount!.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${openOverlay.id}"]`)?.disabled).toBe(false)
    })
    await act(async () => {
      mount!.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${openOverlay.id}"]`)!.click()
    })
    expect(mount!.querySelector(`[data-prototype-overlay="${overlay.id}"]`)).not.toBeNull()
    const scroll = mount!.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    scroll.scrollTop = 137
    await act(async () => { scroll.dispatchEvent(new Event('scroll')) })

    // Main-canvas color edit arrives as a newer revision without a replay.
    const edited = structuredClone(doc)
    edited.nodes[target.id].fills = [paint('#EAB308')]
    const applyState = async (next: Partial<PrototypeWindowState>) => {
      state = { ...state, ...next }
      await act(async () => {
        listener?.()
        await flush(20)
      })
    }
    await applyState({ revision: 2, snapshot: JSON.stringify(edited) })
    expect(back().disabled).toBe(false)
    expect(document.title).toContain('Screen B')
    expect(mount!.querySelector(`[data-prototype-overlay="${overlay.id}"]`)).not.toBeNull()
    expect(mount!.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')).toBe(scroll)
    expect(scroll.scrollTop).toBe(137)
    expect(surfaces.some(surface => (surface.document as DesignDocument).nodes[target.id]?.fills[0]?.color === '#EAB308')).toBe(true)

    // A deliberate Play/Restart remounts and clears playback history.
    await applyState({ playbackRequest: 1, revision: 2, snapshot: undefined })
    await vi.waitFor(() => expect(document.title).toContain('Screen A'))
    expect(back().disabled).toBe(true)
    expect(mount!.querySelector(`[data-prototype-overlay="${overlay.id}"]`)).toBeNull()

    // Re-navigate, then delete the current frame: the preview resets to start.
    await act(async () => {
      mount!.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${go.id}"]`)!.click()
    })
    expect(document.title).toContain('Screen B')
    const withoutB = structuredClone(edited)
    delete withoutB.nodes[screenB.id]
    delete withoutB.nodes[target.id]
    delete withoutB.nodes[openOverlay.id]
    withoutB.nodes[screenA.id].children = [go.id]
    withoutB.pages[0].children = [screenA.id, overlay.id]
    withoutB.prototype = { flows: [{ id: 'main', name: 'Main Flow', startNode: screenA.id }], interactions: {} }
    await applyState({ revision: 3, snapshot: JSON.stringify(withoutB) })
    await vi.waitFor(() => expect(document.title).toContain('Screen A'))
    expect(back().disabled).toBe(true)
  })

  test('narrow header distinguishes preview options from more and fixes menu wrapping/alignment CSS', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const { doc } = frameDocument()
    const nativePreview = {
      follow: false, floating: false, page: doc.pages[0].id,
      onCurrent: () => {}, onFlag: () => {}, onFollow: () => {}, onFloating: () => {}, onReveal: () => {},
    }
    await act(async () => {
      root!.render(<PrototypePlayer document={doc} sketch pageId={doc.pages[0].id} startNode={doc.pages[0].children[0]}
        nativePreview={nativePreview} onClose={() => {}} />)
    })
    const optionsSummary = mount!.querySelector<HTMLElement>('.prototype-window-settings summary')!
    const moreSummary = mount!.querySelector<HTMLElement>('.prototype-window-more summary')!
    const optionsIcon = optionsSummary.querySelector('svg')!.getAttribute('class') ?? ''
    const moreIcon = moreSummary.querySelector('svg')!.getAttribute('class') ?? ''
    expect(optionsIcon).not.toBe(moreIcon)
    expect(optionsIcon).toContain('sliders-horizontal')
    expect(optionsSummary.getAttribute('aria-label')).toBe('Preview Options')

    const css = readFileSync(new URL('./sketch-prototyping.css', import.meta.url), 'utf8')
    const settingsRule = css.match(/\.prototype-window-settings\[open\] > div\s*\{[^}]*\}/)?.[0] ?? ''
    expect(settingsRule).toContain('width: max-content')
    const labelRule = css.match(/\.prototype-window-settings label\s*\{[^}]*\}/)?.[0] ?? ''
    expect(labelRule).toContain('white-space: nowrap')
    const moreButtonRule = css.match(/\.prototype-native \.prototype-window-more\[open\] > div > button\s*\{[^}]*\}/)?.[0] ?? ''
    expect(moreButtonRule).toContain('justify-content: flex-start')
    expect(moreButtonRule).toContain('height: 28px')
  })
})

describe('#5152 Sketch preview replay, RTL stepping, deletion recovery and embedded hints', () => {
  test('R replays the frame chosen from the Sketch frame picker', async () => {
    const doc = blank('Picker replay')
    doc.schemaVersion = 39
    const first = node('frame', 0, 0, 320, 480); first.name = 'First'
    const second = node('frame', 400, 0, 320, 480); second.name = 'Second'
    doc.nodes = { [first.id]: first, [second.id]: second }
    doc.pages[0].children = [first.id, second.id]
    doc.prototype = { startNode: first.id, interactions: {} }
    await act(async () => {
      root!.render(<PrototypePlayer sketch document={doc} pageId={doc.pages[0].id} startNode={first.id} onClose={() => {}} />)
    })
    await flush()
    const picker = () => mount!.querySelector<HTMLElement>('[data-testid="prototype-frame-picker"]')!
    expect(picker().dataset.current).toBe(first.id)
    await act(async () => {
      mount!.querySelector<HTMLButtonElement>(`button[data-frame-id="${second.id}"]`)!.click()
    })
    expect(picker().dataset.current).toBe(second.id)
    const player = mount!.querySelector<HTMLElement>('.prototype-player')!
    await act(async () => {
      player.dispatchEvent(new dom!.window.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true }))
    })
    expect(picker().dataset.current).toBe(second.id)
  })

  test('arrow keys follow the RTL Sketch frame order', async () => {
    interfacePreference.set({ uiMode: 'sketch', sketchFrameOrder: 'rtl' })
    const doc = blank('RTL stepping')
    doc.schemaVersion = 39
    const left = node('frame', 0, 0, 320, 480); left.name = 'Left'
    const right = node('frame', 400, 0, 320, 480); right.name = 'Right'
    doc.nodes = { [left.id]: left, [right.id]: right }
    doc.pages[0].children = [left.id, right.id]
    doc.prototype = { startNode: right.id, interactions: {} }
    await act(async () => {
      root!.render(<PrototypePlayer sketch document={doc} pageId={doc.pages[0].id} startNode={right.id} onClose={() => {}} />)
    })
    await flush()
    const picker = () => mount!.querySelector<HTMLElement>('[data-testid="prototype-frame-picker"]')!
    const player = mount!.querySelector<HTMLElement>('.prototype-player')!
    expect(picker().dataset.current).toBe(right.id)
    await act(async () => {
      player.dispatchEvent(new dom!.window.KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(picker().dataset.current).toBe(left.id)
    await act(async () => {
      player.dispatchEvent(new dom!.window.KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(picker().dataset.current).toBe(right.id)
  })

  test('deleting the current Sketch frame restores another frame on the same page', async () => {
    const doc = blank('Delete restore')
    doc.schemaVersion = 39
    const first = node('frame', 0, 0, 320, 480); first.name = 'First'
    const second = node('frame', 400, 0, 320, 480); second.name = 'Second'
    doc.nodes = { [first.id]: first, [second.id]: second }
    doc.pages[0].children = [first.id, second.id]
    doc.prototype = { startNode: first.id, interactions: {} }
    await act(async () => {
      root!.render(<PrototypePlayer sketch document={doc} pageId={doc.pages[0].id} startNode={first.id} onClose={() => {}} />)
    })
    await flush()
    const next = structuredClone(doc)
    delete next.nodes[first.id]
    next.pages[0].children = [second.id]
    next.prototype = { interactions: {} }
    await act(async () => {
      root!.render(<PrototypePlayer sketch document={next} pageId={next.pages[0].id} startNode={first.id} onClose={() => {}} />)
    })
    await flush()
    expect(mount!.querySelector<HTMLElement>('[data-testid="prototype-frame-picker"]')!.dataset.current).toBe(second.id)
  })

  test('Sketch embedded preview flashes hotspot hints on empty stage clicks', async () => {
    const doc = blank('Embedded hints')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 480); home.name = 'Home'
    const button = node('rectangle', 20, 20, 80, 40)
    home.children = [button.id]
    doc.nodes = { [home.id]: home, [button.id]: button }
    doc.pages[0].children = [home.id]
    doc.prototype = { interactions: {} }
    await act(async () => {
      root!.render(<PrototypePlayer sketch document={doc} pageId={doc.pages[0].id} startNode={home.id} onClose={() => {}} />)
    })
    await flush()
    const viewport = mount!.querySelector<HTMLElement>('[data-testid="prototype-viewport"]')!
    expect(viewport.dataset.sketchHints).toBeUndefined()
    await act(async () => { viewport.click() })
    expect(viewport.dataset.sketchHints).toBe('true')
    const css = readFileSync(new URL('./sketch-prototyping.css', import.meta.url), 'utf8')
    expect(css).toContain('.prototype-sketch-backdrop [data-sketch-hints=true]')
  })

  test('R after deleting a page-2 start in PrototypeWindow stays on page 2', async () => {
    const { Preview } = await import('./PrototypeWindow')
    const doc = blank('Page two replay')
    doc.schemaVersion = 39
    const page1 = node('frame', 0, 0, 320, 480); page1.name = 'Page One Frame'
    doc.nodes[page1.id] = page1
    doc.pages[0].children = [page1.id]
    const page2 = { id: uid(), name: 'Page 2', background: '#ffffff', children: [] as string[] }
    doc.pages.push(page2)
    const start = node('frame', 0, 0, 320, 480); start.name = 'Page Two Start'
    const target = node('frame', 400, 0, 320, 480); target.name = 'Page Two Target'
    const go = node('rectangle', 20, 20, 80, 40); go.name = 'Go target'
    start.children = [go.id]
    doc.nodes[start.id] = start; doc.nodes[target.id] = target; doc.nodes[go.id] = go
    page2.children = [start.id, target.id]
    doc.prototype = {
      startNode: start.id,
      interactions: { [go.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }] },
    }
    let state: PrototypeWindowState = {
      revision: 1, snapshot: JSON.stringify(doc), start: start.id, page: page2.id, selection: null,
      locale: 'en', follow: false, floating: false, playbackRequest: 0, frameOrder: 'ltr', reducedMotion: false,
    }
    let listener: (() => void) | undefined
    const host: PrototypeWindowBridge = {
      async close() {},
      async read(last) { return last === state.revision ? { ...state, snapshot: undefined } : { ...state } },
      onChange(callback) { listener = callback; return () => { listener = undefined } },
      follow: async () => {}, floating: async () => {}, flag: async () => {}, reveal: async () => {},
    }
    await act(async () => { root!.render(<Preview host={host} />) })
    await flush(20)
    await vi.waitFor(() => expect(mount!.querySelector('.prototype-player[data-sketch-preview]')).not.toBeNull())
    await act(async () => {
      mount!.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${go.id}"]`)!.click()
    })
    await vi.waitFor(() => expect(document.title).toContain('Page Two Target'))
    const withoutStart = structuredClone(doc)
    delete withoutStart.nodes[start.id]
    delete withoutStart.nodes[go.id]
    withoutStart.pages[1].children = [target.id]
    withoutStart.prototype = { flows: [{ id: 'main', name: 'Main', startNode: target.id }], interactions: {} }
    state = { ...state, revision: 2, snapshot: JSON.stringify(withoutStart), start: target.id, page: page2.id }
    await act(async () => {
      listener?.()
      await flush(20)
    })
    const player = mount!.querySelector<HTMLElement>('.prototype-player')!
    await act(async () => {
      player.dispatchEvent(new dom!.window.KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true }))
    })
    expect(document.title).toContain('Page Two Target')
    expect(document.title).not.toContain('Page One')
  })
})
