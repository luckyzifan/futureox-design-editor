// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { PrototypePlayer } from './PrototypePlayer'
import { PrototypeOpenLinkEditor } from './PrototypeOpenLinkEditor'
import { isSafePrototypeUrl, normalizeSafePrototypeUrl } from './prototype'
import { nestedPrototypeView } from './prototype-nested-scroll'
import { installTestGlobals } from './test-dom'
import { scene } from './geometry'

function viewEntriesY(doc: DesignDocument, pageId: string, nodeId: string) {
  return scene(doc, pageId).find(entry => entry.id === nodeId)!.bounds.y
}

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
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
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: () => Promise.resolve() })
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', { configurable: true, value: () => {} })
  Object.defineProperty(HTMLMediaElement.prototype, 'load', { configurable: true, value: () => {} })
  if (typeof URL.createObjectURL !== 'function') {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:test-video' })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
  interfacePreference.reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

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

const PNG_POSTER = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
const GIF_FILL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const VIDEO_URI = (() => {
  const bytes = new Uint8Array(24)
  bytes[3] = 24
  bytes.set([0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 4)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:video/mp4;base64,${btoa(binary)}`
})()

function videoPaint(settings: { autoplay?: boolean; loop?: boolean; muted?: boolean; trimStart?: number; trimEnd?: number }) {
  const fill = paint('#000000')
  fill.kind = 'image'
  fill.image = PNG_POSTER
  fill.video = VIDEO_URI
  fill.fit = 'cover'
  fill.videoSettings = settings
  return fill
}

function gifPaint() {
  const fill = paint('#000000')
  fill.kind = 'image'
  fill.image = GIF_FILL
  fill.fit = 'cover'
  return fill
}

function mousePointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

describe('#6268 URL normalization and host admission', () => {
  test('normalize/validate reject numeric hosts that Rust strict IPv4 rejects and accept whitespace after normalization', () => {
    expect(normalizeSafePrototypeUrl('  https://example.com/my page  ')).toBe('https://example.com/my%20page')
    expect(normalizeSafePrototypeUrl('https://127.0.0.1/path')).toBe('https://127.0.0.1/path')
    for (const rejected of ['https://123', 'https://example.123', 'https://127.0.0.999', 'https://01.2.3.4']) {
      expect(normalizeSafePrototypeUrl(rejected), rejected).toBeUndefined()
      expect(isSafePrototypeUrl(rejected), rejected).toBe(false)
    }
    expect(isSafePrototypeUrl('https://example.com')).toBe(true)
  })

  test('PrototypeOpenLinkEditor normalizes before validating and commits the normalized URL', async () => {
    const onCommit = vi.fn(() => undefined)
    const onOpenInNewTabChange = vi.fn()
    await act(async () => {
      root!.render(<PrototypeOpenLinkEditor url="https://example.com" openInNewTab urlLabel="URL"
        newTabLabel="New tab" tr={value => value} onCommit={onCommit} onOpenInNewTabChange={onOpenInNewTabChange} />)
    })
    const input = host.querySelector<HTMLInputElement>('[data-testid="prototype-open-link-url"]')!
    const setValue = async (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      await act(async () => {
        setter?.call(input, value)
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
    }
    await setValue(' https://example.com/my page ')
    await act(async () => { input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(onCommit).toHaveBeenCalledWith('https://example.com/my%20page')
    expect(input.value).toBe('https://example.com/my%20page')
    expect(host.querySelector('[role="alert"]')).toBeNull()

    onCommit.mockClear()
    await setValue('https://123')
    await act(async () => { input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(onCommit).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Invalid external prototype URL or target')
  })
})

describe('#6268 video settings and sticky/fixed GIF layers', () => {
  test('fixed, sticky and overlay video layers forward videoSettings and fixed/sticky GIFs mount in their pinned layers', async () => {
    const doc = blank('Media layers')
    doc.schemaVersion = 39
    const screen = frame('Screen', 0, 0, 320, 500)
    screen.prototypeOverflow = 'vertical'
    screen.clip = true
    const fixedVid = rect('Fixed video', 0, 0, 120, 60)
    fixedVid.fixedToViewport = true
    fixedVid.fills = [videoPaint({ autoplay: true, loop: true, muted: false, trimStart: 2 })]
    const fixedGif = rect('Fixed gif', 140, 10, 60, 40)
    fixedGif.fixedToViewport = true
    fixedGif.fills = [gifPaint()]
    const stickyVid = rect('Sticky video', 0, 120, 120, 60)
    stickyVid.stickyScroll = true
    stickyVid.fills = [videoPaint({ autoplay: true, loop: false, muted: true, trimStart: 1 })]
    const stickyGif = rect('Sticky gif', 140, 120, 60, 40)
    stickyGif.stickyScroll = true
    stickyGif.fills = [gifPaint()]
    const body = rect('Body', 0, 0, 320, 900)
    const open = rect('Open overlay', 20, 300, 80, 30)
    const overlay = frame('Overlay', 400, 0, 220, 160)
    const overlayVid = rect('Overlay video', 10, 10, 100, 60)
    overlayVid.fills = [videoPaint({ autoplay: true, loop: true, muted: false, trimStart: 3 })]
    overlay.children = [overlayVid.id]
    screen.children = [fixedVid.id, fixedGif.id, stickyVid.id, stickyGif.id, body.id, open.id]
    doc.nodes = Object.fromEntries([screen, fixedVid, fixedGif, stickyVid, stickyGif, body, open, overlay, overlayVid].map(item => [item.id, item]))
    doc.pages[0].children = [screen.id, overlay.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
      },
    }
    await act(async () => {
      root!.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />)
    })
    const videoAttrs = (id: string) => {
      const el = host.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${id}"]`)!
      expect(el).not.toBeNull()
      return { playing: el.getAttribute('data-playing'), loop: el.getAttribute('data-loop'), muted: el.getAttribute('data-muted'), time: el.getAttribute('data-current-time') }
    }
    expect(videoAttrs(fixedVid.id)).toEqual({ playing: 'true', loop: 'true', muted: 'false', time: '2' })
    expect(videoAttrs(stickyVid.id)).toEqual({ playing: 'true', loop: 'false', muted: 'true', time: '1' })

    const fixedGifEl = host.querySelector(`[data-testid="prototype-fixed-layer"] [data-testid="prototype-gif-${fixedGif.id}"]`)
    const stickyGifEl = host.querySelector(`[data-testid="prototype-sticky-layer"] [data-testid="prototype-gif-${stickyGif.id}"]`)
    expect(fixedGifEl).not.toBeNull()
    expect(stickyGifEl).not.toBeNull()
    expect(host.querySelectorAll(`[data-testid="prototype-gif-${fixedGif.id}"]`)).toHaveLength(1)
    expect(host.querySelectorAll(`[data-testid="prototype-gif-${stickyGif.id}"]`)).toHaveLength(1)

    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open overlay"]')?.click() })
    expect(videoAttrs(overlayVid.id)).toEqual({ playing: 'true', loop: 'true', muted: 'false', time: '3' })
  })
})

describe('#6268 nested scrolling sticky layers', () => {
  test('sticky layers inside a nested scrolling container pin to that container and release within its parent', () => {
    const doc = blank('Nested sticky')
    doc.schemaVersion = 39
    const rootFrame = frame('Root', 0, 0, 400, 600)
    const nested = frame('Nested', 20, 100, 200, 150)
    nested.prototypeOverflow = 'vertical'
    nested.clip = true
    const sticky = rect('Nested sticky', 0, 60, 200, 30)
    sticky.stickyScroll = true
    const body = rect('Body', 0, 0, 200, 500)
    nested.children = [sticky.id, body.id]
    rootFrame.children = [nested.id]
    doc.nodes = Object.fromEntries([rootFrame, nested, sticky, body].map(item => [item.id, item]))
    doc.pages[0].children = [rootFrame.id]

    const partial = nestedPrototypeView(doc, rootFrame.id, { [nested.id]: { x: 0, y: 30 } }, true)
    expect(partial.doc.nodes[sticky.id].transform[5]).toBe(30)
    expect(partial.doc.nodes[body.id].transform[5]).toBe(-30)

    const pinned = nestedPrototypeView(doc, rootFrame.id, { [nested.id]: { x: 0, y: 100 } }, true)
    expect(pinned.doc.nodes[sticky.id].transform[5]).toBe(0)
    expect(pinned.doc.nodes[body.id].transform[5]).toBe(-100)
    expect(pinned.doc.nodes[nested.id].clip).toBe(true)

    const wrappedDoc = structuredClone(doc)
    const wrapped = frame('Wrapper', 0, 40, 200, 160)
    const innerSticky = wrappedDoc.nodes[sticky.id]
    wrapped.children = [innerSticky.id]
    wrappedDoc.nodes[wrapped.id] = wrapped
    wrappedDoc.nodes[nested.id].children = [wrapped.id, body.id]
    const stickyScreenY = (offsets: Record<string, { x: number; y: number }>) => {
      const view = nestedPrototypeView(wrappedDoc, rootFrame.id, offsets, true)
      const nestedY = viewEntriesY(view.doc, wrappedDoc.pages[0].id, nested.id)
      return viewEntriesY(view.doc, wrappedDoc.pages[0].id, sticky.id) - nestedY
    }
    // Parent bottom (40 + 160 = 200) minus sticky height 30 => max 170; at scroll
    // 140 the sticky is pinned at 0, then scroll 200 releases it at -30.
    expect(stickyScreenY({ [nested.id]: { x: 0, y: 140 } })).toBe(0)
    expect(stickyScreenY({ [nested.id]: { x: 0, y: 200 } })).toBe(-30)
  })
})

describe('#6268 drag scrub state side effects', () => {
  function dragFixture() {
    const doc = blank('Drag side effects')
    doc.schemaVersion = 39
    const a = frame('Screen A', 0, 0, 400, 300)
    a.prototypeOverflow = 'vertical'
    a.clip = true
    const card = rect('Drag Card', 20, 20, 120, 60)
    const marker = rect('Marker', 200, 20, 20, 20)
    marker.visible = true
    const spacer = rect('Spacer', 0, 0, 400, 900)
    a.children = [card.id, marker.id, spacer.id]
    const b = frame('Screen B', 500, 0, 400, 300)
    const bBody = rect('B Body', 0, 0, 400, 300)
    b.children = [bBody.id]
    const c = frame('Screen C', 1000, 0, 400, 300)
    doc.nodes = Object.fromEntries([a, card, marker, spacer, b, bBody, c].map(item => [item.id, item]))
    doc.pages[0].children = [a.id, b.id, c.id]
    doc.prototype = {
      startNode: a.id,
      interactions: {
        [card.id]: [
          { trigger: 'drag', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'slide-left', durationMs: 300 }] },
          { trigger: 'while-pressing', actions: [{ kind: 'set-visibility', target: marker.id, value: false }], endActions: [{ kind: 'set-visibility', target: marker.id, value: true }] },
        ],
        [b.id]: [{ trigger: 'after-delay', delayMs: 120, actions: [{ kind: 'navigate', target: c.id, transitionStyle: 'none' }] }],
        [marker.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] }],
      },
    }
    return { doc, a, b, c, card, marker }
  }

  function installManualFrames() {
    const frames = new Map<number, FrameRequestCallback>()
    let nextId = 1
    installTestGlobals({
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        const id = nextId++
        frames.set(id, callback)
        return id
      },
      cancelAnimationFrame: (id: number) => { frames.delete(id) },
    })
    const flush = async () => {
      for (let guard = 0; guard < 12 && frames.size > 0; guard += 1) {
        const pending = [...frames.entries()]
        frames.clear()
        await act(async () => {
          for (const [, callback] of pending) callback(performance.now() + 5000)
        })
      }
    }
    return { frames, flush }
  }

  test('drag preview defers scroll-history and after-delay pollution until release and pointercancel forces revert', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { frames, flush } = installManualFrames()
    const { doc, a, b, c, card } = dragFixture()
    let fakeNow = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    await act(async () => { root!.render(<PrototypePlayer document={doc} startNode={a.id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')!
    const scrollEl = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    scrollEl.scrollTop = 120
    await act(async () => { scrollEl.dispatchEvent(new window.Event('scroll', { bubbles: true })) })
    const hotspot = () => host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${card.id}"]`)!

    // Cross threshold but stay on preview; target after-delay must not run yet
    // and the source scroll/history must stay untouched.
    await act(async () => { mousePointer(hotspot(), 'pointerdown', 40, 40) })
    fakeNow += 300
    await act(async () => { mousePointer(hotspot(), 'pointermove', 220, 40) })
    expect(player().getAttribute('data-drag-scrubbing')).toBe('true')
    expect(player().getAttribute('data-transition-progress')).not.toBe('1')
    expect(scrollEl.scrollTop).toBe(120)
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(player().getAttribute('data-presented-frame')).toBe(b.id)
    // pointercancel must force revert even above the 0.35 commit threshold.
    await act(async () => {
      window.dispatchEvent(new window.MouseEvent('pointercancel', { bubbles: true, clientX: 220, clientY: 40 }))
    })
    await flush()
    expect(player().getAttribute('data-presented-frame')).toBe(a.id)
    expect(player().getAttribute('data-transition-progress')).toBe('1')
    expect(scrollEl.scrollTop).toBe(120)
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(player().getAttribute('data-presented-frame')).toBe(a.id)

    // Commit at release: only now may target after-delay and history update.
    await act(async () => { mousePointer(hotspot(), 'pointerdown', 40, 40) })
    fakeNow += 300
    await act(async () => { mousePointer(hotspot(), 'pointermove', 220, 40) })
    expect(player().getAttribute('data-drag-scrubbing')).toBe('true')
    expect(scrollEl.scrollTop).toBe(120)
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(player().getAttribute('data-presented-frame')).toBe(b.id)
    await act(async () => {
      window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 220, clientY: 40 }))
    })
    await flush()
    expect(player().getAttribute('data-presented-frame')).toBe(b.id)
    expect(player().getAttribute('data-transition-progress')).toBe('1')
    expect(scrollEl.scrollTop).toBe(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(player().getAttribute('data-presented-frame')).toBe(c.id)
    expect(frames.size).toBe(0)
    // Committed history records the departing scroll for both forward steps.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-back"]')?.click() })
    await flush()
    expect(player().getAttribute('data-presented-frame')).toBe(b.id)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-back"]')?.click() })
    await flush()
    expect(player().getAttribute('data-presented-frame')).toBe(a.id)
    expect(scrollEl.scrollTop).toBe(120)
  })

  test('drag release with while-pressing completes its transition clock instead of freezing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { flush } = installManualFrames()
    const { doc, a, b, card, marker } = dragFixture()
    let fakeNow = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    await act(async () => { root!.render(<PrototypePlayer document={doc} startNode={a.id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')!
    const hotspot = () => host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${card.id}"]`)!

    // Revert path: low progress release should rebound to A and restore marker.
    await act(async () => { mousePointer(hotspot(), 'pointerdown', 40, 40) })
    expect(host.querySelector<HTMLElement>(`[data-prototype-owner="${marker.id}"]`)).toBeNull()
    fakeNow += 400
    await act(async () => { mousePointer(hotspot(), 'pointermove', 55, 40) })
    expect(player().getAttribute('data-drag-scrubbing')).toBe('true')
    fakeNow += 300
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 55, clientY: 40 })) })
    await flush()
    expect(player().getAttribute('data-presented-frame')).toBe(a.id)
    expect(player().getAttribute('data-transition-progress')).toBe('1')
    expect(host.querySelector<HTMLElement>(`[data-prototype-owner="${marker.id}"]`)?.getAttribute('data-visible')).toBe('true')

    // Commit path: release above threshold must complete to B, not freeze mid-way.
    await act(async () => { mousePointer(hotspot(), 'pointerdown', 40, 40) })
    fakeNow += 300
    await act(async () => { mousePointer(hotspot(), 'pointermove', 240, 40) })
    expect(Number(player().getAttribute('data-drag-scrub-progress'))).toBeGreaterThan(0.35)
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 240, clientY: 40 })) })
    expect(player().getAttribute('data-transition-ms')).toBe('300')
    expect(player().getAttribute('data-transition-kind')).toBe('slide')
    await flush()
    expect(player().getAttribute('data-presented-frame')).toBe(b.id)
    expect(player().getAttribute('data-transition-progress')).toBe('1')
  })

  test('reverting a drag to a screen entered via animation does not replay its entrance transition', async () => {
    const { flush } = installManualFrames()
    const doc = blank('Drag replay')
    doc.schemaVersion = 39
    const home = frame('Home', 0, 0, 400, 300)
    const go = rect('Go Next', 20, 20, 100, 40)
    home.children = [go.id]
    const a = frame('Screen A', 500, 0, 400, 300)
    const card = rect('Drag Card', 20, 20, 120, 60)
    a.children = [card.id]
    const b = frame('Screen B', 1000, 0, 400, 300)
    doc.nodes = Object.fromEntries([home, go, a, card, b].map(item => [item.id, item]))
    doc.pages[0].children = [home.id, a.id, b.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [go.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: a.id, transitionStyle: 'dissolve', durationMs: 300 }] }],
        [card.id]: [{ trigger: 'drag', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'slide-left', durationMs: 300 }] }],
      },
    }
    let fakeNow = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    await act(async () => { root!.render(<PrototypePlayer document={doc} startNode={home.id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')!
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Go Next"]')?.click() })
    await flush()
    expect(player().getAttribute('data-presented-frame')).toBe(a.id)
    expect(player().getAttribute('data-transition-progress')).toBe('1')
    const hotspot = () => host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${card.id}"]`)!
    await act(async () => { mousePointer(hotspot(), 'pointerdown', 40, 40) })
    fakeNow += 400
    await act(async () => { mousePointer(hotspot(), 'pointermove', 55, 40) })
    fakeNow += 300
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 55, clientY: 40 })) })
    await flush()
    expect(player().getAttribute('data-presented-frame')).toBe(a.id)
    expect(player().getAttribute('data-transition-progress')).toBe('1')
    expect(player().getAttribute('data-transition-ms')).toBe('0')
    expect(host.querySelector('[data-testid="prototype-previous-layer"]')).toBeNull()
  })
})
