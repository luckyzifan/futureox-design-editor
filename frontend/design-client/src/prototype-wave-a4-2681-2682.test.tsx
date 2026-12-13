// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { initializePicking, prepareDocumentJsonForEditing } from './kernel/picking'
import { animation_plan_sample_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { isLocalVideoData } from './local-video-fill'
import { blank, node, paint, validateDocument, type DesignDocument, type Sizing } from './model'
import {
  endPrototypeMaintainedTrigger,
  initialPrototype,
  isSafePrototypeUrl,
  normalizeSafePrototypeUrl,
  prototypeDocument,
  prototypeEvent,
  type PrototypeState,
} from './prototype'
import { nestedPrototypeView } from './prototype-nested-scroll'
import { PrototypePlayer } from './PrototypePlayer'
import { Preview } from './PrototypeWindow'
import type { PrototypeWindowBridge, PrototypeWindowState } from './prototype-window-contract'

const renderTracker = vi.hoisted(() => ({
  renderedDocs: [] as DesignDocument[],
  surfaceDocs: [] as DesignDocument[],
}))

vi.mock('./kernel/client', async importOriginal => ({
  ...(await importOriginal<typeof import('./kernel/client')>()),
  KernelClient: class {
    async render(doc: DesignDocument) {
      renderTracker.renderedDocs.push(doc)
      return { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }
    }
    dispose() {}
  },
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      renderTracker.surfaceDocs.push(props.document)
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="mock-kernel-surface" />
    },
  }
})

let root: Root
let mount: HTMLDivElement

beforeEach(() => {
  renderTracker.renderedDocs = []
  renderTracker.surfaceDocs = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 })
  interfacePreference.set({ locale: 'en' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  interfacePreference.reset()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const PNG_POSTER = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

const VALID_MP4_DATA_URI = (() => {
  const bytes = new Uint8Array(24)
  bytes[3] = 24
  bytes.set([0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 4) // ftypisom
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:video/mp4;base64,${btoa(binary)}`
})()

function hugSizing(): Sizing {
  return {
    width: 'hug',
    height: 'hug',
    minWidth: 1,
    minHeight: 1,
    maxWidth: 10000,
    maxHeight: 10000,
    absolute: false,
    alignSelf: null,
    columnSpan: 1,
    rowSpan: 1,
  }
}

function makeVideoPaint(fit: 'cover' | 'contain' | 'stretch' = 'cover') {
  const fill = paint('#000000')
  fill.kind = 'image'
  fill.image = PNG_POSTER
  fill.video = VALID_MP4_DATA_URI
  fill.fit = fit
  return fill
}

describe('#2681 — Smart Animate Hug, Nested Scroll Hug & Video CSP/Playback', () => {
  test('Smart Animate succeeds when another page contains a Hug Auto Layout frame', async () => {
    await initializePicking()
    const doc = blank('Smart Animate Hug')
    doc.schemaVersion = 34
    const home = node('frame', 0, 0, 320, 240)
    home.name = 'Home'
    const boxA = node('rectangle', 20, 20, 80, 40)
    boxA.name = 'Card'
    home.children = [boxA.id]

    const details = node('frame', 400, 0, 320, 240)
    details.name = 'Details'
    const boxB = node('rectangle', 100, 60, 140, 80)
    boxB.name = 'Card'
    details.children = [boxB.id]

    // Second page contains a Hug Auto Layout frame — previously crashed output.validate()!
    const hugFrame = node('frame', 0, 0, 120, 60)
    hugFrame.name = 'Hug Banner'
    hugFrame.layout = {
      mode: 'horizontal',
      gap: 8,
      lineGap: 0,
      wrap: false,
      columns: 1,
      fillRows: false,
      padding: [8, 8, 8, 8],
      align: 'center',
      justify: 'start',
    }
    hugFrame.sizing = hugSizing()
    const hugChild = node('rectangle', 0, 0, 40, 20)
    hugFrame.children = [hugChild.id]

    for (const item of [home, boxA, details, boxB, hugFrame, hugChild]) doc.nodes[item.id] = item
    doc.pages[0].children = [home.id, details.id]
    doc.pages.push({ id: crypto.randomUUID(), name: 'Components', children: [hugFrame.id], background: '#ffffff', guides: [] })

    const sampledJson = animation_plan_sample_json(
      JSON.stringify(doc),
      home.id,
      details.id,
      0.5,
    )
    const sampled = prepareDocumentJsonForEditing(sampledJson)
    expect(() => validateDocument(sampled)).not.toThrow()
    expect(sampled.nodes[hugFrame.id]?.layout).toBeUndefined()
    expect(sampled.nodes[hugFrame.id]?.sizing?.width).toBe('fixed')
    expect(sampled.nodes[hugFrame.id]?.sizing?.height).toBe('fixed')
  })

  test('nestedPrototypeView normalizes Hug sizing when stripping layout on scrolled nested frames', () => {
    const doc = blank('Nested Hug Scroll')
    doc.schemaVersion = 34
    const screen = node('frame', 0, 0, 360, 640)
    const scroller = node('frame', 16, 16, 300, 200)
    scroller.clip = true
    scroller.prototypeOverflow = 'vertical'
    scroller.layout = {
      mode: 'vertical',
      gap: 12,
      lineGap: 0,
      wrap: false,
      columns: 1,
      fillRows: false,
      padding: [10, 10, 10, 10],
      align: 'start',
      justify: 'start',
    }
    scroller.sizing = hugSizing()
    const tallChild = node('rectangle', 10, 10, 240, 600)
    scroller.children = [tallChild.id]
    screen.children = [scroller.id]
    for (const item of [screen, scroller, tallChild]) doc.nodes[item.id] = item
    doc.pages[0].children = [screen.id]

    const view = nestedPrototypeView(doc, screen.id, { [scroller.id]: { x: 0, y: 120 } }, true)
    expect(() => validateDocument(view.doc)).not.toThrow()
    expect(view.doc.nodes[scroller.id]?.layout).toBeUndefined()
    expect(view.doc.nodes[scroller.id]?.sizing?.width).toBe('fixed')
    expect(view.doc.nodes[scroller.id]?.sizing?.height).toBe('fixed')
  })

  test('isLocalVideoData validates the full Base64 payload and rejects malformed tails & non-canonical padding', () => {
    expect(isLocalVideoData(VALID_MP4_DATA_URI)).toBe(true)
    // Valid MP4 header in first 12 base64 chars, corrupted tail
    expect(isLocalVideoData('data:video/mp4;base64,AAAAGGZ0eXBp!!!!')).toBe(false)
    // Non-canonical trailing padding bits (0x01 in discarded low bits before ==)
    const badPad = VALID_MP4_DATA_URI.slice(0, -4) + 'AB=='
    expect(isLocalVideoData(badPad)).toBe(false)
    // Truncated / non-quad length
    expect(isLocalVideoData('data:video/mp4;base64,AAAAGGZ0eXBpA')).toBe(false)
    // Unrelated MIME
    expect(isLocalVideoData('data:text/html;base64,PHNjcmlwdD4=')).toBe(false)
  })

  test('PrototypeVideoLayer uses blob URLs across main/sticky/fixed/overlay surfaces, preserves transforms/opacity/clip, and syncs live timeupdate/ended', async () => {
    const createdUrls: string[] = []
    const revokedUrls: string[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const next = `blob:design-app://app/v-${createdUrls.length + 1}`
      createdUrls.push(next)
      return next
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revokedUrls.push(url) })
    const playSpy = vi.fn(() => Promise.resolve())
    const pauseSpy = vi.fn()
    const loadSpy = vi.fn()
    Object.defineProperty(window.HTMLMediaElement.prototype, 'play', { configurable: true, value: playSpy })
    Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', { configurable: true, value: pauseSpy })
    Object.defineProperty(window.HTMLMediaElement.prototype, 'load', { configurable: true, value: loadSpy })

    const doc = blank('Video Surfaces')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 400, 800)
    screen.clip = true
    screen.prototypeOverflow = 'vertical'

    const clipBox = node('frame', 10, 10, 180, 120)
    clipBox.clip = true
    clipBox.opacity = 0.5
    const mainVid = node('rectangle', 20, 15, 100, 80)
    const rad = (15 * Math.PI) / 180
    mainVid.transform = [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 20, 15]
    mainVid.opacity = 0.8
    mainVid.fills = [makeVideoPaint('cover')]
    clipBox.children = [mainVid.id]

    const fixedVid = node('rectangle', 220, 10, 90, 60)
    fixedVid.fixedToViewport = true
    fixedVid.fills = [makeVideoPaint()]

    const stickyVid = node('rectangle', 10, 150, 90, 60)
    stickyVid.stickyScroll = true
    stickyVid.fills = [makeVideoPaint()]

    const overlayFrame = node('frame', 500, 0, 220, 160)
    const overlayVid = node('rectangle', 10, 10, 120, 80)
    overlayVid.fills = [makeVideoPaint()]
    overlayFrame.children = [overlayVid.id]

    const openOverlayBtn = node('rectangle', 20, 260, 80, 32)
    openOverlayBtn.name = 'Open Video Overlay'
    const skipBtn = node('rectangle', 120, 260, 80, 32)
    skipBtn.name = 'Skip +5s'
    const playBtn = node('rectangle', 220, 260, 80, 32)
    playBtn.name = 'Play Main'

    screen.children = [clipBox.id, fixedVid.id, stickyVid.id, openOverlayBtn.id, skipBtn.id, playBtn.id]
    for (const item of [screen, clipBox, mainVid, fixedVid, stickyVid, overlayFrame, overlayVid, openOverlayBtn, skipBtn, playBtn]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [screen.id, overlayFrame.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [openOverlayBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlayFrame.id }] }],
        [playBtn.id]: [{ trigger: 'click', actions: [{ kind: 'media', target: mainVid.id, mediaAction: 'play' }] }],
        [skipBtn.id]: [{ trigger: 'click', actions: [{ kind: 'media', target: mainVid.id, mediaAction: 'forward', mediaSkipByAmount: 5 }] }],
      },
    }

    await act(async () => { root.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />) })

    const mainEl = document.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${mainVid.id}"]`)!
    const fixedEl = document.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${fixedVid.id}"]`)!
    const stickyEl = document.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${stickyVid.id}"]`)!
    expect(mainEl).toBeTruthy()
    expect(fixedEl).toBeTruthy()
    expect(stickyEl).toBeTruthy()
    expect(mainEl.getAttribute('src')?.startsWith('blob:')).toBe(true)
    expect(mainEl.style.transform).toContain('matrix(')
    expect(Number(mainEl.style.opacity)).toBeCloseTo(0.4, 2)
    expect(mainEl.style.clipPath).toContain('polygon(')

    // Start playback, fire timeupdate at t=10s, then click +5s -> must advance to 15s (not 5s)!
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Play Main"]')!.click()
    })
    expect(mainEl.getAttribute('data-playing')).toBe('true')
    Object.defineProperty(mainEl, 'currentTime', { configurable: true, writable: true, value: 10 })
    await act(async () => { mainEl.dispatchEvent(new Event('timeupdate')) })
    expect(mainEl.getAttribute('data-current-time')).toBe('10')

    const skipHotspot = document.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${skipBtn.id}"]`)
    if (!skipHotspot) {
      throw new Error(`Missing skip hotspot; buttons=${JSON.stringify([...document.querySelectorAll('button')].map(b => ({ label: b.getAttribute('aria-label'), owner: b.getAttribute('data-prototype-owner') })))} alert=${document.querySelector('[role="alert"]')?.textContent}`)
    }
    await act(async () => {
      skipHotspot.click()
    })
    expect(mainEl.getAttribute('data-current-time')).toBe('15')

    // Ended event syncs playing -> false
    Object.defineProperty(mainEl, 'duration', { configurable: true, value: 30 })
    await act(async () => { mainEl.dispatchEvent(new Event('ended')) })
    expect(mainEl.getAttribute('data-playing')).toBe('false')
    expect(mainEl.getAttribute('data-current-time')).toBe('30')

    // Open overlay and verify overlay video mounts with blob URL too
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Open Video Overlay"]')!.click()
    })
    const overlayEl = document.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${overlayVid.id}"]`)!
    expect(overlayEl).toBeTruthy()
    expect(overlayEl.getAttribute('src')?.startsWith('blob:')).toBe(true)

    // Unmount revokes every created blob URL
    await act(async () => { root.render(null) })
    expect(new Set(revokedUrls)).toEqual(new Set(createdUrls))
  })
})

describe('#2682 — open-link Security, Interactive Components, swap-overlay/Back & Preview Recovery', () => {
  test('normalizeSafePrototypeUrl / isSafePrototypeUrl reject malformed hosts, userinfo, oversized ports & BiDi spoofing', () => {
    for (const valid of [
      'https://example.com/docs',
      'http://localhost:3000/path?a=1#h',
      'https://[::1]:8443/api',
      'mailto:team@example.com',
    ]) {
      expect(isSafePrototypeUrl(valid)).toBe(true)
      expect(normalizeSafePrototypeUrl(valid)).toBeTruthy()
    }
    for (const bad of [
      'https://@@@@/evil',
      'https://user@evil.com/phish',
      'https://user:pass@evil.com/',
      'https://evil.com:999999/phish',
      'https://evil.com:65536/',
      'https://evil.com:/',
      'https://example.com/\u202Efdp.exe',
      'https://example.com/\u202Dspoof',
      'https://example.com/\u2066isolate',
      'https://example.com/\u200Emark',
      'https://example.com/\u061Calm',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
    ]) {
      expect(isSafePrototypeUrl(bad), bad).toBe(false)
      expect(normalizeSafePrototypeUrl(bad), bad).toBeUndefined()
    }
  })

  test('PrototypePlayer routes confirmed open-link through desktopBridge().openExternalLink on desktop', async () => {
    const openExternalLink = vi.fn(async () => ({ status: 'ok' as const, opened: true as const }))
    const winOpen = vi.spyOn(window, 'open').mockImplementation(() => null)
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: { version: 1, openExternalLink },
    })

    const doc = blank('Desktop Link')
    doc.schemaVersion = 34
    const home = node('frame', 0, 0, 320, 200)
    const linkBtn = node('rectangle', 20, 20, 100, 40)
    linkBtn.name = 'Visit Docs'
    home.children = [linkBtn.id]
    for (const item of [home, linkBtn]) doc.nodes[item.id] = item
    doc.pages[0].children = [home.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [linkBtn.id]: [{ trigger: 'click', actions: [{ kind: 'open-link', url: 'https://example.com/docs', openInNewTab: true }] }],
      },
    }

    await act(async () => { root.render(<PrototypePlayer document={doc} startNode={home.id} onClose={() => {}} />) })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Visit Docs"]')!.click()
    })
    const prompt = document.querySelector('[data-testid="prototype-open-link-prompt"]')!
    expect(prompt).toBeTruthy()
    const confirmBtn = prompt.querySelectorAll('button')[0]
    await act(async () => { confirmBtn.click() })

    expect(openExternalLink).toHaveBeenCalledWith({ url: 'https://example.com/docs' })
    expect(winOpen).not.toHaveBeenCalled()
  })

  test('Interactive Components hold triggers: click toggle survives leave, drag-out avoids Hover deadlock, navigation unwinds holds', () => {
    const doc = blank('Interactive Components')
    doc.schemaVersion = 34
    const compSet = node('frame', 600, 0, 440, 120)
    compSet.componentSet = true
    const vDefault = node('frame', 0, 0, 100, 40)
    vDefault.name = 'State=Default'
    vDefault.component = { variants: { State: 'Default' }, properties: {} }
    const vHover = node('frame', 110, 0, 100, 40)
    vHover.name = 'State=Hover'
    vHover.component = { variants: { State: 'Hover' }, properties: {} }
    const vPressed = node('frame', 220, 0, 100, 40)
    vPressed.name = 'State=Pressed'
    vPressed.component = { variants: { State: 'Pressed' }, properties: {} }
    const vActive = node('frame', 330, 0, 100, 40)
    vActive.name = 'State=Active'
    vActive.component = { variants: { State: 'Active' }, properties: {} }
    compSet.children = [vDefault.id, vHover.id, vPressed.id, vActive.id]

    const screenA = node('frame', 0, 0, 320, 240); screenA.name = 'Screen A'
    const screenB = node('frame', 0, 300, 320, 240); screenB.name = 'Screen B'
    const inst = node('frame', 20, 20, 100, 40)
    inst.children = []
    inst.instance = { componentId: vDefault.id, overrides: {}, propertyValues: {} }
    const navBtn = node('rectangle', 20, 100, 100, 40); navBtn.name = 'Go B'
    screenA.children = [inst.id, navBtn.id]

    for (const item of [compSet, vDefault, vHover, vPressed, vActive, screenA, screenB, inst, navBtn]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [screenA.id, screenB.id, compSet.id]
    doc.prototype = {
      startNode: screenA.id,
      interactions: {
        [vDefault.id]: [
          { trigger: 'while-hovering', actions: [{ kind: 'change-to', target: vHover.id }] },
          { trigger: 'while-pressing', actions: [{ kind: 'change-to', target: vPressed.id }] },
          { trigger: 'click', actions: [{ kind: 'change-to', target: vActive.id }] },
        ],
        [vHover.id]: [
          { trigger: 'while-pressing', actions: [{ kind: 'change-to', target: vPressed.id }] },
          { trigger: 'click', actions: [{ kind: 'change-to', target: vActive.id }] },
        ],
        [vPressed.id]: [
          { trigger: 'click', actions: [{ kind: 'change-to', target: vActive.id }] },
        ],
        [navBtn.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: screenB.id }] },
        ],
      },
    }

    // 1. Hover -> Press -> Click (Active) -> Release Press -> Leave Hover: MUST stay Active!
    let state: PrototypeState = initialPrototype(doc, screenA.id)
    state = prototypeEvent(doc, state, inst.id, 'while-hovering')
    expect(state.instanceStates?.[inst.id]).toBe(vHover.id)
    state = prototypeEvent(doc, state, inst.id, 'while-pressing')
    expect(state.instanceStates?.[inst.id]).toBe(vPressed.id)
    state = prototypeEvent(doc, state, inst.id, 'click')
    expect(state.instanceStates?.[inst.id]).toBe(vActive.id)
    state = endPrototypeMaintainedTrigger(doc, state, inst.id, 'while-pressing')
    expect(state.instanceStates?.[inst.id]).toBe(vActive.id)
    state = endPrototypeMaintainedTrigger(doc, state, inst.id, 'while-hovering')
    expect(state.instanceStates?.[inst.id]).toBe(vActive.id)

    // 2. Drag-out while pressing: Hover -> Press -> Leave (while-hovering ends FIRST) -> Release (while-pressing ends):
    // MUST return to Default, NEVER deadlock on Hover!
    state = initialPrototype(doc, screenA.id)
    state = prototypeEvent(doc, state, inst.id, 'while-hovering')
    expect(state.instanceStates?.[inst.id]).toBe(vHover.id)
    state = prototypeEvent(doc, state, inst.id, 'while-pressing')
    expect(state.instanceStates?.[inst.id]).toBe(vPressed.id)
    state = endPrototypeMaintainedTrigger(doc, state, inst.id, 'while-hovering')
    expect(state.instanceStates?.[inst.id]).toBe(vPressed.id)
    state = endPrototypeMaintainedTrigger(doc, state, inst.id, 'while-pressing')
    expect(state.instanceStates?.[inst.id]).toBe(vDefault.id)
    expect(state.instanceStates?.[inst.id]).not.toBe(vHover.id)

    // 3. Navigate away while hovering, then go back: Hover hold must be unwound to Default!
    state = initialPrototype(doc, screenA.id)
    state = prototypeEvent(doc, state, inst.id, 'while-hovering')
    expect(state.instanceStates?.[inst.id]).toBe(vHover.id)
    state = prototypeEvent(doc, state, navBtn.id, 'click')
    expect(state.current).toBe(screenB.id)
    expect(state.maintainedInteractions).toBeUndefined()
    expect(state.instanceStates?.[inst.id]).toBe(vDefault.id)
    state = prototypeEvent(doc, state, screenB.id, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })
    expect(state.current).toBe(screenA.id)
    expect(state.instanceStates?.[inst.id]).toBe(vDefault.id)
  })

  test('swap-overlay animates the overlay surface (not the base screen) and toolbar Back preserves recorded reverse duration', async () => {
    vi.useFakeTimers()
    const doc = blank('Swap Overlay & Back')
    doc.schemaVersion = 34
    const screenA = node('frame', 0, 0, 320, 240); screenA.name = 'Screen A'
    const screenB = node('frame', 0, 300, 320, 240); screenB.name = 'Screen B'
    const ov1 = node('frame', 400, 0, 200, 140); ov1.name = 'Overlay 1'
    const ov2 = node('frame', 400, 200, 200, 140); ov2.name = 'Overlay 2'

    const goB = node('rectangle', 10, 10, 80, 30); goB.name = 'Go B'
    const openOv1 = node('rectangle', 10, 50, 80, 30); openOv1.name = 'Open Ov1'
    const swapToOv2 = node('rectangle', 10, 10, 80, 30); swapToOv2.name = 'Swap Ov2'
    screenA.children = [goB.id, openOv1.id]
    ov1.children = [swapToOv2.id]

    for (const item of [screenA, screenB, ov1, ov2, goB, openOv1, swapToOv2]) doc.nodes[item.id] = item
    doc.pages[0].children = [screenA.id, screenB.id, ov1.id, ov2.id]
    doc.prototype = {
      startNode: screenA.id,
      interactions: {
        [goB.id]: [{
          trigger: 'click',
          actions: [{ kind: 'navigate', target: screenB.id, transitionStyle: 'slide-left', durationMs: 420 }],
        }],
        [openOv1.id]: [{
          trigger: 'click',
          actions: [{ kind: 'overlay', target: ov1.id }],
        }],
        [swapToOv2.id]: [{
          trigger: 'click',
          actions: [{ kind: 'swap-overlay', target: ov2.id, transitionStyle: 'slide-right', durationMs: 360 }],
        }],
      },
    }

    // State-level verification for swap-overlay
    let state = initialPrototype(doc, screenA.id)
    state = prototypeEvent(doc, state, openOv1.id, 'click')
    expect(state.overlays).toEqual([ov1.id])
    state = prototypeEvent(doc, state, swapToOv2.id, 'click')
    expect(state.overlays).toEqual([ov2.id])
    expect(state.transitionTarget).toBe('overlay')
    expect(state.overlayPositions?.[0]?.motion).toMatchObject({ style: 'slide-right', duration: 360 })

    // UI verification: Overlay element carries data-overlay-motion-style/duration
    await act(async () => { root.render(<PrototypePlayer document={doc} startNode={screenA.id} onClose={() => {}} />) })
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Open Ov1"]')!.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Swap Ov2"]')!.click() })
    const overlayEl = document.querySelector<HTMLElement>('[data-overlay-motion-style="slide-right"]')
    expect(overlayEl).toBeTruthy()
    expect(overlayEl?.getAttribute('data-overlay-motion-duration')).toBe('360')

    // Back button duration preservation: navigate A -> B (420ms), settle transitionMs to 0, then back preserves 420ms
    let backState = initialPrototype(doc, screenA.id)
    backState = prototypeEvent(doc, backState, goB.id, 'click')
    expect(backState.transitionMs).toBe(420)
    backState = { ...backState, transitionMs: 0 }
    const reversed = prototypeEvent(doc, backState, screenB.id, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })
    expect(reversed.current).toBe(screenA.id)
    expect(reversed.transitionMs).toBe(420)
  })

  test('hidden layers (visible: false or inside hidden parent) never trigger key or after-delay interactions', async () => {
    vi.useFakeTimers()
    const doc = blank('Hidden Triggers')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 240); home.name = 'Home'
    const targetKey = node('frame', 400, 0, 320, 240); targetKey.name = 'Key Target'
    const targetDelay = node('frame', 800, 0, 320, 240); targetDelay.name = 'Delay Target'

    const hiddenGroup = node('frame', 10, 10, 100, 100)
    hiddenGroup.visible = false
    const childKeyHotspot = node('rectangle', 0, 0, 40, 40)
    hiddenGroup.children = [childKeyHotspot.id]

    const hiddenDelayNode = node('rectangle', 10, 120, 40, 40)
    hiddenDelayNode.visible = false

    home.children = [hiddenGroup.id, hiddenDelayNode.id]
    for (const item of [home, targetKey, targetDelay, hiddenGroup, childKeyHotspot, hiddenDelayNode]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [home.id, targetKey.id, targetDelay.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [childKeyHotspot.id]: [{ trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: targetKey.id }] }],
        [hiddenDelayNode.id]: [{ trigger: 'after-delay', delayMs: 50, actions: [{ kind: 'navigate', target: targetDelay.id }] }],
      },
    }

    const observedCurrent: string[] = []
    await act(async () => {
      root.render(
        <PrototypePlayer
          document={doc}
          startNode={home.id}
          onClose={() => {}}
          nativePreview={{
            follow: false,
            floating: false,
            page: doc.pages[0].id,
            onCurrent: id => observedCurrent.push(id),
            onFollow: () => {},
            onFloating: () => {},
            onFlag: () => {},
            onReveal: () => {},
          }}
        />,
      )
    })

    // Fire key 'k' and advance delay timer past 50ms -> must stay on Home!
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k' })) })
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(observedCurrent.every(id => id === home.id)).toBe(true)
  })

  test('scroll-to scrolls nested scrollable containers and exportTransition bakes live change-to screen', async () => {
    const doc = blank('Nested Scroll-To & Change-To Export')
    doc.schemaVersion = 39
    const compSet = node('frame', 600, 0, 300, 120); compSet.componentSet = true
    const vOff = node('frame', 0, 0, 100, 40)
    vOff.name = 'State=Off'
    vOff.component = { variants: { State: 'Off' }, properties: {} }
    const vOn = node('frame', 120, 0, 100, 40)
    vOn.name = 'State=On'
    vOn.component = { variants: { State: 'On' }, properties: {} }
    compSet.children = [vOff.id, vOn.id]

    const screen = node('frame', 0, 0, 360, 400); screen.name = 'Screen'
    const scroller = node('frame', 10, 10, 300, 150)
    scroller.clip = true
    scroller.prototypeOverflow = 'vertical'
    const farTarget = node('rectangle', 20, 320, 80, 40)
    scroller.children = [farTarget.id]

    const inst = node('frame', 10, 180, 100, 40)
    inst.children = []
    inst.instance = { componentId: vOff.id, overrides: {}, propertyValues: {} }
    inst.name = 'Toggle Switch'
    const scrollBtn = node('rectangle', 10, 240, 80, 32); scrollBtn.name = 'Jump Nested'

    screen.children = [scroller.id, inst.id, scrollBtn.id]
    for (const item of [compSet, vOff, vOn, screen, scroller, farTarget, inst, scrollBtn]) doc.nodes[item.id] = item
    doc.pages[0].children = [screen.id, compSet.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [scrollBtn.id]: [{ trigger: 'click', actions: [{ kind: 'scroll-to', target: farTarget.id, durationMs: 0 }] }],
        [inst.id]: [{
          trigger: 'click',
          actions: [{ kind: 'change-to', target: vOn.id, transitionShouldSmartAnimate: true, durationMs: 240 }],
        }],
      },
    }

    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:change-to-export')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: {
        version: 1,
        videoEncode: {
          status: async () => ({ status: 'ok', available: true, source: 'bundled' }),
          encode: async () => ({ status: 'ok', bytes: new Uint8Array([1, 2, 3]), mime: 'video/mp4', container: 'mp4' }),
        },
      },
    })
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})

    await act(async () => { root.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />) })

    // 1. scroll-to scrolls nested container (shifting farTarget upward in the projected surface document)
    const beforeY = renderTracker.surfaceDocs.at(-1)?.nodes[farTarget.id]?.transform[5]
    expect(beforeY).toBe(320)
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Jump Nested"]')!.click()
    })
    const afterY = renderTracker.surfaceDocs.at(-1)?.nodes[farTarget.id]?.transform[5]
    expect(afterY).toBeLessThan(320)

    // 2. exportTransition after change-to renders baked live screen (not master component vOff/vOn)
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${inst.id}"]`)!.click()
    })
    const mp4Btn = await vi.waitFor(() => {
      const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('button.prototype-chip-btn')).find(b => b.textContent === 'MP4')
      expect(btn && !btn.disabled).toBe(true)
      return btn!
    })
    await act(async () => { mp4Btn.click() })
    await vi.waitFor(() => expect(renderTracker.renderedDocs.length).toBeGreaterThan(0))
    // Baked transition documents must contain the live screen root (width 360), never the standalone 100px master variant!
    const baked = renderTracker.renderedDocs[0]
    expect(baked.nodes[screen.id]?.width).toBe(360)
    expect(prototypeDocument(doc, prototypeEvent(doc, initialPrototype(doc, screen.id), inst.id, 'click')).nodes[inst.id]?.instance?.componentId).toBe(vOn.id)
  })

  test('Standalone PrototypeWindow Preview recovers cleanly from error state on next valid host update', async () => {
    await initializePicking()
    const validDoc = blank('Valid Preview')
    validDoc.schemaVersion = 34
    const startFrame = node('frame', 0, 0, 320, 240); startFrame.name = 'Start Frame'
    validDoc.nodes[startFrame.id] = startFrame
    validDoc.pages[0].children = [startFrame.id]
    validDoc.prototype = { startNode: startFrame.id, interactions: {} }

    let failFirst = true
    let onChangeListener: (() => void) | undefined
    const host: PrototypeWindowBridge = {
      read: vi.fn(async (): Promise<PrototypeWindowState> => {
        if (failFirst) {
          throw new Error('Temporary snapshot missing')
        }
        return {
          revision: 2,
          snapshot: JSON.stringify(validDoc),
          start: startFrame.id,
          page: validDoc.pages[0].id,
          selection: null,
          locale: 'en',
          follow: false,
          floating: false,
          playbackRequest: 1,
        }
      }),
      onChange: listener => {
        onChangeListener = listener
        return () => { onChangeListener = undefined }
      },
      follow: vi.fn(async () => {}),
      floating: vi.fn(async () => {}),
      flag: vi.fn(async () => {}),
      reveal: vi.fn(async () => {}),
      openExternalLink: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    }

    await act(async () => { root.render(<Preview host={host} />) })
    await vi.waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('Temporary snapshot missing')
    })

    // Host recovers and notifies onChange -> alert clears and PrototypePlayer mounts!
    failFirst = false
    await act(async () => { onChangeListener?.() })
    await vi.waitFor(() => {
      expect(document.querySelector('[role="alert"]')).toBeNull()
      expect(document.querySelector('[data-testid="mock-kernel-surface"]')).toBeTruthy()
    })
  })
})
