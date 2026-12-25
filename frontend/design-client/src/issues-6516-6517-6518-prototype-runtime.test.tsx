// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { animation_plan_sample_json } from './generated/design-kernel/design_kernel'
import { parseDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { kernelLayout } from './kernel/picking'
import { blank, node, paint, type DesignDocument, type VideoPlaybackSettings } from './model'
import {
  initialPrototype,
  prototypeDocument,
  prototypeEvent,
} from './prototype'
import { validateLogicActions } from './prototype-logic'
import { applyHybridDirectionalTransition } from './prototype-motion'
import { PrototypePlayer } from './PrototypePlayer'
import { PrototypeVideoLayer } from './PrototypeVideoLayer'
import {
  canEditSketchOverlayFrame,
  effectiveSketchOverlay,
  hasSketchFlowOverlayOverrides,
  overlayAlignment,
  promoteSketchFlowOverlayOverrides,
  resetSketchFlowOverlayOverrides,
  setSketchOverlay,
  sketchBackdrop,
  sketchFlowOverlay,
  sketchOverlay,
  writeSketchAlignment,
  writeSketchBackdrop,
  writeSketchOverlayInteraction,
} from './sketch-overlay'
import { SketchPrototypePopup } from './SketchPrototypePopup'
import { installTestGlobals } from './test-dom'

const capturedSurfaces: Array<{ document: DesignDocument; pageId: string }> = []

vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument; pageId: string }) => {
    capturedSurfaces.push({ document: props.document, pageId: props.pageId })
    return React.createElement('div', { 'data-testid': 'mock-kernel-surface' })
  },
}))
vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) =>
    React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

const PNG_POSTER =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
const VIDEO_URI = (() => {
  const bytes = new Uint8Array(24)
  bytes[3] = 24
  bytes.set([0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 4)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:video/mp4;base64,${btoa(binary)}`
})()

function videoPaint(settings?: VideoPlaybackSettings) {
  const fill = paint('#000000')
  fill.kind = 'image'
  fill.image = PNG_POSTER
  fill.video = VIDEO_URI
  fill.fit = 'cover'
  if (settings) fill.videoSettings = settings
  return fill
}

function mousePointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  Object.defineProperties(event, { pointerId: { value: 11 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

let root: Root | undefined
let host: HTMLDivElement
const editors: Editor[] = []

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  capturedSurfaces.length = 0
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
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value() {} })
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => false })
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value() {} })
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: vi.fn(() => Promise.resolve()) })
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', { configurable: true, value: vi.fn() })
  Object.defineProperty(HTMLMediaElement.prototype, 'load', { configurable: true, value: vi.fn() })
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
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('#6516 prototype video media runtime initialization and finite time validation', () => {
  test('autoplay video does not self-pause or unmute on first timeupdate', async () => {
    const doc = blank('Autoplay video sync')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 320, 480); screen.name = 'Screen'
    const mutedAuto = node('rectangle', 10, 10, 140, 80); mutedAuto.name = 'Muted Auto'
    mutedAuto.fills = [videoPaint({ autoplay: true, muted: true, trimStart: 2 })]
    const unmutedAuto = node('rectangle', 10, 110, 140, 80); unmutedAuto.name = 'Unmuted Auto'
    unmutedAuto.fills = [videoPaint({ autoplay: true, muted: false })]
    screen.children = [mutedAuto.id, unmutedAuto.id]
    doc.nodes = { [screen.id]: screen, [mutedAuto.id]: mutedAuto, [unmutedAuto.id]: unmutedAuto }
    doc.pages[0].children = [screen.id]

    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause')
    await act(async () => {
      root!.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />)
    })

    const mutedEl = host.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${mutedAuto.id}"]`)!
    const unmutedEl = host.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${unmutedAuto.id}"]`)!
    expect(mutedEl.getAttribute('data-playing')).toBe('true')
    expect(mutedEl.getAttribute('data-muted')).toBe('true')
    expect(mutedEl.getAttribute('data-current-time')).toBe('2')
    expect(unmutedEl.getAttribute('data-playing')).toBe('true')
    expect(unmutedEl.getAttribute('data-muted')).toBe('false')

    pauseSpy.mockClear()
    Object.defineProperty(mutedEl, 'currentTime', { configurable: true, writable: true, value: 2.5 })
    Object.defineProperty(unmutedEl, 'currentTime', { configurable: true, writable: true, value: 0.75 })
    await act(async () => {
      mutedEl.dispatchEvent(new Event('timeupdate'))
      unmutedEl.dispatchEvent(new Event('timeupdate'))
    })

    expect(pauseSpy).not.toHaveBeenCalled()
    expect(mutedEl.getAttribute('data-playing')).toBe('true')
    expect(mutedEl.getAttribute('data-muted')).toBe('true')
    expect(mutedEl.getAttribute('data-current-time')).toBe('2.5')
    expect(unmutedEl.getAttribute('data-playing')).toBe('true')
    expect(unmutedEl.getAttribute('data-muted')).toBe('false')
    expect(unmutedEl.getAttribute('data-current-time')).toBe('0.75')

    Object.defineProperty(mutedEl, 'duration', { configurable: true, value: 12 })
    await act(async () => { mutedEl.dispatchEvent(new Event('ended')) })
    expect(mutedEl.getAttribute('data-playing')).toBe('false')
    expect(mutedEl.getAttribute('data-muted')).toBe('true')
    expect(mutedEl.getAttribute('data-current-time')).toBe('12')
  })

  test('applyPrototypeMediaCommand initializes default playing/muted/currentTime from videoSettings', () => {
    const doc = blank('Media command defaults')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 320, 480)
    const vid = node('rectangle', 10, 10, 160, 90)
    vid.fills = [videoPaint({ autoplay: true, muted: true, trimStart: 10, trimEnd: 30 })]
    const btn = node('rectangle', 10, 120, 80, 30)
    screen.children = [vid.id, btn.id]
    doc.nodes = { [screen.id]: screen, [vid.id]: vid, [btn.id]: btn }
    doc.pages[0].children = [screen.id]

    const base = initialPrototype(doc, screen.id)
    const toggled = prototypeEvent(doc, base, btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'media', target: vid.id, mediaAction: 'toggle' }],
    })
    expect(toggled.mediaRuntime?.[vid.id]).toMatchObject({
      playing: false,
      currentTime: 10,
      muted: true,
      serial: 1,
      seekSerial: 0,
    })

    const unmuted = prototypeEvent(doc, base, btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'media', target: vid.id, mediaAction: 'toggle-mute' }],
    })
    expect(unmuted.mediaRuntime?.[vid.id]).toMatchObject({
      playing: true,
      currentTime: 10,
      muted: false,
    })

    const forwarded = prototypeEvent(doc, base, btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'media', target: vid.id, mediaAction: 'forward', mediaSkipByAmount: 5 }],
    })
    expect(forwarded.mediaRuntime?.[vid.id]).toMatchObject({
      playing: true,
      currentTime: 15,
      muted: true,
      seekSerial: 1,
    })

    const clamped = prototypeEvent(doc, forwarded, btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'media', target: vid.id, mediaAction: 'forward', mediaSkipByAmount: 50 }],
    })
    expect(clamped.mediaRuntime?.[vid.id]?.currentTime).toBe(30)

    const stopped = prototypeEvent(doc, forwarded, btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'media', target: vid.id, mediaAction: 'stop' }],
    })
    expect(stopped.mediaRuntime?.[vid.id]).toMatchObject({
      playing: false,
      currentTime: 10,
      muted: true,
    })
  })

  test('mediaSkipToTime and mediaSkipByAmount reject NaN, Infinity and out-of-range values without poisoning state', async () => {
    const doc = blank('Media finite validation')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 320, 480)
    const vid = node('rectangle', 10, 10, 160, 90)
    vid.fills = [videoPaint({ autoplay: false, muted: false })]
    const btn = node('rectangle', 10, 120, 80, 30)
    screen.children = [vid.id, btn.id]
    doc.nodes = { [screen.id]: screen, [vid.id]: vid, [btn.id]: btn }
    doc.pages[0].children = [screen.id]

    const started = prototypeEvent(doc, initialPrototype(doc, screen.id), btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'media', target: vid.id, mediaAction: 'seek', mediaSkipToTime: 8 }],
    })
    expect(started.mediaRuntime?.[vid.id]?.currentTime).toBe(8)

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.5, 1e6 + 1]) {
      expect(() =>
        validateLogicActions(doc, [{ kind: 'media', target: vid.id, mediaAction: 'seek', mediaSkipToTime: bad }]),
      ).toThrow('Invalid prototype media time')
      expect(() =>
        validateLogicActions(doc, [{ kind: 'media', target: vid.id, mediaAction: 'forward', mediaSkipByAmount: bad }]),
      ).toThrow('Invalid prototype media time')
      expect(() =>
        prototypeEvent(doc, started, btn.id, 'click', {
          trigger: 'click',
          actions: [{ kind: 'media', target: vid.id, mediaAction: 'seek', mediaSkipToTime: bad }],
        }),
      ).toThrow('Invalid prototype media time')
      expect(() =>
        prototypeEvent(doc, started, btn.id, 'click', {
          trigger: 'click',
          actions: [{ kind: 'media', target: vid.id, mediaAction: 'forward', mediaSkipByAmount: bad }],
        }),
      ).toThrow('Invalid prototype media time')
      expect(started.mediaRuntime?.[vid.id]?.currentTime).toBe(8)
    }

    // Valid large forward clamps cleanly to the 1e6 upper bound instead of overflowing.
    const nearTop = prototypeEvent(doc, started, btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'media', target: vid.id, mediaAction: 'seek', mediaSkipToTime: 999990 }],
    })
    const capped = prototypeEvent(doc, nearTop, btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'media', target: vid.id, mediaAction: 'forward', mediaSkipByAmount: 500 }],
    })
    expect(capped.mediaRuntime?.[vid.id]?.currentTime).toBe(1e6)

    // Defense-in-depth: PrototypeVideoLayer refuses to write non-finite currentTime onto HTMLVideoElement.
    let currentTimeValue = 0
    const strictSetter = vi.fn((next: number) => {
      if (!Number.isFinite(next)) throw new TypeError('The provided double value is non-finite.')
      currentTimeValue = next
    })
    const videoElDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get: () => currentTimeValue,
      set: strictSetter,
    })
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { configurable: true, value: 4 })
    try {
      await act(async () => {
        root!.render(
          <PrototypeVideoLayer
            nodeId={vid.id}
            src={VIDEO_URI}
            width={160}
            height={90}
            transform="matrix(1,0,0,1,0,0)"
            radii={[0, 0, 0, 0]}
            runtime={{ playing: true, currentTime: Number.POSITIVE_INFINITY, muted: true, serial: 1, seekSerial: 1 }}
            settings={{ autoplay: true, muted: true, trimStart: 3 }}
          />,
        )
      })
      expect(currentTimeValue).toBe(3)
    } finally {
      if (videoElDesc) Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', videoElDesc)
    }
  })
})

describe('#6517 Sketch overlay viewState sync, locked/instance promotion guards, and instance-root overrides', () => {
  test('PrototypePlayer overlayState uses viewState.overlayPositions during interactive drag preview', async () => {
    const makeDoc = (defaultInteraction: 0 | 2, overrideInteraction: 1 | 2) => {
      const doc = blank('Drag preview Sketch overlay')
      doc.schemaVersion = 39
      const home = node('frame', 0, 0, 320, 480); home.name = 'Home'
      const cset = node('frame', 0, 600, 300, 100); cset.name = 'DragSet'; cset.componentSet = true
      const vA = node('frame', 0, 0, 120, 60); vA.name = 'State=A'; vA.component = { description: '', properties: {}, variants: { State: 'A' } }
      const vB = node('frame', 140, 0, 120, 60); vB.name = 'State=B'; vB.component = { description: '', properties: {}, variants: { State: 'B' } }
      cset.children = [vA.id, vB.id]
      const dragCard = node('frame', 20, 20, 120, 60); dragCard.name = 'Drag Card'
      dragCard.instance = { componentId: vA.id, overrides: {}, propertyValues: {} }
      const underBtn = node('rectangle', 20, 200, 100, 40); underBtn.name = 'Under Button'
      const overlay = node('frame', 400, 0, 200, 120); overlay.name = 'Overlay'
      const dest = node('frame', 700, 0, 320, 480); dest.name = 'Dest'
      home.children = [dragCard.id, underBtn.id]
      doc.nodes = {
        [home.id]: home,
        [cset.id]: cset,
        [vA.id]: vA,
        [vB.id]: vB,
        [dragCard.id]: dragCard,
        [underBtn.id]: underBtn,
        [overlay.id]: overlay,
        [dest.id]: dest,
      }
      doc.pages[0].children = [home.id, overlay.id, dest.id, cset.id]
      setSketchOverlay(doc, overlay.id, defaultInteraction)
      writeSketchOverlayInteraction(doc, overlay, dragCard, overrideInteraction)
      doc.prototype = {
        startNode: home.id,
        interactions: {
          [dragCard.id]: [{
            trigger: 'drag',
            actions: [
              { kind: 'change-to', target: vB.id, durationMs: 300 },
              { kind: 'overlay', target: overlay.id },
            ],
          }],
          [underBtn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id, transitionStyle: 'none' }] }],
        },
      }
      return { doc, home, dragCard, underBtn, overlay }
    }

    // Default Allow All (2), trigger overrides to Close Overlay (1 = blocking):
    // during drag preview, underBtn must be disabled by the preview overlay's trigger override.
    const blockingCase = makeDoc(2, 1)
    await act(async () => {
      root!.render(<PrototypePlayer document={blockingCase.doc} sketch startNode={blockingCase.home.id} onClose={() => {}} />)
    })
    const cardBtn = () => host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${blockingCase.dragCard.id}"]`)!
    const underBtn = () => host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${blockingCase.underBtn.id}"]`)!
    expect(underBtn().disabled).toBe(false)
    await act(async () => { mousePointer(cardBtn(), 'pointerdown', 40, 40) })
    await act(async () => { mousePointer(cardBtn(), 'pointermove', 160, 40) })
    expect(host.querySelector(`[data-prototype-overlay="${blockingCase.overlay.id}"]`)).not.toBeNull()
    expect(underBtn().disabled).toBe(true)

    await act(async () => { root!.unmount() })
    root = createRoot(host)

    // Default None (0 = blocking), trigger overrides to Allow All (2 = non-blocking):
    // during drag preview, underBtn must stay enabled because the preview overlay allows interaction.
    const nonBlockingCase = makeDoc(0, 2)
    await act(async () => {
      root!.render(<PrototypePlayer document={nonBlockingCase.doc} sketch startNode={nonBlockingCase.home.id} onClose={() => {}} />)
    })
    const cardBtn2 = () => host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${nonBlockingCase.dragCard.id}"]`)!
    const underBtn2 = () => host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${nonBlockingCase.underBtn.id}"]`)!
    await act(async () => { mousePointer(cardBtn2(), 'pointerdown', 40, 40) })
    await act(async () => { mousePointer(cardBtn2(), 'pointermove', 160, 40) })
    expect(host.querySelector(`[data-prototype-overlay="${nonBlockingCase.overlay.id}"]`)).not.toBeNull()
    expect(underBtn2().disabled).toBe(false)
  })

  test('Set as Default refuses locked, locked-ancestor, and instanceOrigin overlay frames', async () => {
    const makeOverlayDoc = () => {
      const doc = blank('Overlay promotion guard')
      doc.schemaVersion = 39
      const home = node('frame', 0, 0, 320, 480); home.name = 'Home'
      const trigger = node('rectangle', 20, 20, 100, 40); trigger.name = 'Trigger'
      const ov = node('frame', 360, 0, 200, 120); ov.name = 'Sheet'
      home.children = [trigger.id]
      doc.nodes = { [home.id]: home, [trigger.id]: trigger, [ov.id]: ov }
      doc.pages[0].children = [home.id, ov.id]
      setSketchOverlay(doc, ov.id, 0)
      writeSketchAlignment(doc, ov, trigger, {
        layer: false, source: { x: 0.5, y: 0.5 }, overlay: { x: 0.5, y: 0.5 }, offset: { x: 25, y: 30 },
      })
      doc.prototype = {
        startNode: home.id,
        interactions: {
          [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: ov.id }] }],
        },
      }
      return { doc, home, trigger, ov }
    }

    // 1. Directly locked overlay frame
    const lockedCase = makeOverlayDoc()
    lockedCase.ov.locked = true
    expect(canEditSketchOverlayFrame(lockedCase.doc, lockedCase.ov)).toBe(false)
    expect(promoteSketchFlowOverlayOverrides(lockedCase.doc, lockedCase.ov, lockedCase.trigger)).toBe(false)
    expect(overlayAlignment(sketchOverlay(lockedCase.doc, lockedCase.ov)?.settings).offset).toEqual({ x: 0, y: 0 })
    expect(overlayAlignment(sketchFlowOverlay(lockedCase.doc, lockedCase.trigger)?.settings).offset).toEqual({ x: 25, y: 30 })

    // 2. Overlay frame under a locked ancestor section
    const lockedAnc = makeOverlayDoc()
    const sec = node('section', 340, 0, 260, 200); sec.locked = true
    sec.children = [lockedAnc.ov.id]
    lockedAnc.doc.nodes[sec.id] = sec
    lockedAnc.doc.pages[0].children = [lockedAnc.home.id, sec.id]
    expect(canEditSketchOverlayFrame(lockedAnc.doc, lockedAnc.ov)).toBe(false)
    expect(promoteSketchFlowOverlayOverrides(lockedAnc.doc, lockedAnc.ov, lockedAnc.trigger)).toBe(false)
    expect(overlayAlignment(sketchOverlay(lockedAnc.doc, lockedAnc.ov)?.settings).offset).toEqual({ x: 0, y: 0 })
    expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(lockedAnc.doc, lockedAnc.trigger))).toBe(true)

    // 3. Instance child overlay frame (`instanceOrigin`)
    const instOriginCase = makeOverlayDoc()
    instOriginCase.ov.instanceOrigin = { owner: instOriginCase.home.id, key: 'sheet', source: instOriginCase.ov.id }
    expect(canEditSketchOverlayFrame(instOriginCase.doc, instOriginCase.ov)).toBe(false)
    expect(promoteSketchFlowOverlayOverrides(instOriginCase.doc, instOriginCase.ov, instOriginCase.trigger)).toBe(false)
    expect(overlayAlignment(sketchOverlay(instOriginCase.doc, instOriginCase.ov)?.settings).offset).toEqual({ x: 0, y: 0 })
    expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(instOriginCase.doc, instOriginCase.trigger))).toBe(true)

    // 4. SketchPrototypePopup disables overlay-set-default when target overlay is locked
    interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchAppearance: 'light' })
    const editor = editorFor(lockedCase.doc)
    editor.select([lockedCase.trigger.id])
    await act(async () => {
      root!.render(<SketchPrototypePopup editor={editor} armed={false} english close={() => {}} />)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="overlay-link-options"]')?.click()
    })
    const setDefaultBtn = host.querySelector<HTMLButtonElement>('[data-testid="overlay-set-default"]')!
    expect(setDefaultBtn).not.toBeNull()
    expect(setDefaultBtn.disabled).toBe(true)
    await act(async () => { setDefaultBtn.click() })
    expect(overlayAlignment(sketchOverlay(editor.state.doc, editor.state.doc.nodes[lockedCase.ov.id])?.settings).offset).toEqual({ x: 0, y: 0 })
    expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(editor.state.doc, editor.state.doc.nodes[lockedCase.trigger.id]))).toBe(true)
  })

  test('instance root inheriting master sketchFlowOverlay supports edit, reset, and promote overrides', () => {
    const doc = blank('Instance root sketchFlowOverlay')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 480); home.name = 'Home'
    const overlay = node('frame', 400, 0, 200, 120); overlay.name = 'Overlay'
    const comp = node('frame', 0, 560, 100, 40); comp.name = 'Master Button'
    comp.component = { description: '', properties: {}, variants: {} }
    const instA = node('frame', 20, 20, 100, 40); instA.name = 'Inst A'
    instA.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
    const instB = node('frame', 20, 80, 100, 40); instB.name = 'Inst B'
    instB.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
    home.children = [instA.id, instB.id]
    doc.nodes = { [home.id]: home, [overlay.id]: overlay, [comp.id]: comp, [instA.id]: instA, [instB.id]: instB }
    doc.pages[0].children = [home.id, overlay.id, comp.id]
    setSketchOverlay(doc, overlay.id, 0)
    writeSketchAlignment(doc, overlay, comp, {
      layer: false, source: { x: 0.5, y: 0.5 }, overlay: { x: 0.5, y: 0.5 }, offset: { x: 42, y: 0 },
    })
    writeSketchOverlayInteraction(doc, overlay, comp, 1)
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [comp.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
      },
    }

    // Initially instA inherits {42, 0} and interaction: 1 from master comp.
    expect(overlayAlignment(sketchFlowOverlay(doc, instA)?.settings).offset).toEqual({ x: 42, y: 0 })
    expect(effectiveSketchOverlay(doc, overlay, instA)?.interaction).toBe(1)

    // Editing alignment, backdrop, and interaction on instA writes locally and reads back cleanly without touching comp.
    writeSketchAlignment(doc, overlay, instA, {
      layer: false, source: { x: 0.5, y: 0.5 }, overlay: { x: 0.5, y: 0.5 }, offset: { x: 99, y: -12 },
    })
    expect(overlayAlignment(sketchFlowOverlay(doc, instA)?.settings).offset).toEqual({ x: 99, y: -12 })
    expect(overlayAlignment(sketchFlowOverlay(doc, comp)?.settings).offset).toEqual({ x: 42, y: 0 })

    writeSketchBackdrop(doc, overlay, { enabled: true, color: '#cc3344', opacity: 0.75, blur: false }, instA)
    expect(sketchBackdrop(effectiveSketchOverlay(doc, overlay, instA)?.backdrop, doc)).toMatchObject({
      enabled: true, color: '#cc3344', opacity: 0.75,
    })
    expect(sketchBackdrop(sketchFlowOverlay(doc, comp)?.backdrop, doc).enabled).toBe(false)

    writeSketchOverlayInteraction(doc, overlay, instA, 2)
    expect(effectiveSketchOverlay(doc, overlay, instA)?.interaction).toBe(2)
    expect(effectiveSketchOverlay(doc, overlay, comp)?.interaction).toBe(1)

    // Resetting instA clears overrides so it falls back to overlay defaults, NOT master {42, 0}.
    expect(resetSketchFlowOverlayOverrides(doc, instA)).toBe(true)
    expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(doc, instA))).toBe(false)
    expect(overlayAlignment(effectiveSketchOverlay(doc, overlay, instA)?.settings).offset).toEqual({ x: 0, y: 0 })
    expect(effectiveSketchOverlay(doc, overlay, instA)?.interaction).toBe(0)
    expect(resetSketchFlowOverlayOverrides(doc, instA)).toBe(false)
    expect(overlayAlignment(sketchFlowOverlay(doc, comp)?.settings).offset).toEqual({ x: 42, y: 0 })

    // Directly resetting an untouched instance root (instB) that inherits from comp also succeeds cleanly.
    expect(overlayAlignment(sketchFlowOverlay(doc, instB)?.settings).offset).toEqual({ x: 42, y: 0 })
    expect(resetSketchFlowOverlayOverrides(doc, instB)).toBe(true)
    expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(doc, instB))).toBe(false)
    expect(overlayAlignment(effectiveSketchOverlay(doc, overlay, instB)?.settings).offset).toEqual({ x: 0, y: 0 })
    expect(overlayAlignment(sketchFlowOverlay(doc, comp)?.settings).offset).toEqual({ x: 42, y: 0 })

    // Promoting an instance root's override onto an unlocked overlay clears the instance override cleanly.
    writeSketchAlignment(doc, overlay, instB, {
      layer: false, source: { x: 0.5, y: 0.5 }, overlay: { x: 0.5, y: 0.5 }, offset: { x: 18, y: 6 },
    })
    expect(promoteSketchFlowOverlayOverrides(doc, overlay, instB)).toBe(true)
    expect(overlayAlignment(sketchOverlay(doc, overlay)?.settings).offset).toEqual({ x: 18, y: 6 })
    expect(hasSketchFlowOverlayOverrides(sketchFlowOverlay(doc, instB))).toBe(false)
    expect(overlayAlignment(effectiveSketchOverlay(doc, overlay, instB)?.settings).offset).toEqual({ x: 18, y: 6 })
  })
})

describe('#6518 interactive component change-to, Section visibility memory/Back, and hybrid Smart Animate', () => {
  test('change-to transitionResetVideoPosition resets instance video child instead of master component', () => {
    const doc = blank('change-to video reset')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 400, 400); screen.name = 'Screen'
    const cset = node('frame', 500, 0, 300, 200); cset.name = 'VideoCard'; cset.componentSet = true
    const vA = node('frame', 0, 0, 120, 100); vA.name = 'State=A'; vA.component = { description: '', properties: {}, variants: { State: 'A' } }
    const vB = node('frame', 140, 0, 120, 100); vB.name = 'State=B'; vB.component = { description: '', properties: {}, variants: { State: 'B' } }
    const masterVidA = node('rectangle', 0, 0, 120, 100); masterVidA.name = 'Clip'; masterVidA.componentKey = 'clip'
    masterVidA.fills = [videoPaint({ autoplay: true, muted: true })]
    const masterVidB = node('rectangle', 0, 0, 120, 100); masterVidB.name = 'Clip'; masterVidB.componentKey = 'clip'
    masterVidB.fills = [videoPaint({ autoplay: true, muted: true })]
    vA.children = [masterVidA.id]
    vB.children = [masterVidB.id]
    cset.children = [vA.id, vB.id]

    const inst = node('frame', 20, 20, 120, 100); inst.name = 'Card Instance'
    inst.instance = { componentId: vA.id, overrides: {}, propertyValues: {} }
    screen.children = [inst.id]

    doc.nodes = {
      [screen.id]: screen,
      [cset.id]: cset,
      [vA.id]: vA,
      [vB.id]: vB,
      [masterVidA.id]: masterVidA,
      [masterVidB.id]: masterVidB,
      [inst.id]: inst,
    }
    doc.pages[0].children = [screen.id, cset.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [vA.id]: [{
          trigger: 'click',
          actions: [{ kind: 'change-to', target: vB.id, transitionStyle: 'none', transitionResetVideoPosition: true }],
        }],
      },
    }

    const laidOut = kernelLayout(doc)
    const instVidId = laidOut.nodes[inst.id].children[0]
    expect(instVidId).toBeTruthy()
    expect(instVidId).not.toBe(masterVidA.id)
    expect(instVidId).not.toBe(masterVidB.id)

    const playingState = {
      ...initialPrototype(laidOut, screen.id),
      mediaRuntime: {
        [instVidId]: { playing: true, currentTime: 12.5, muted: true, serial: 3, seekSerial: 0 },
      },
    }
    const switched = prototypeEvent(laidOut, playingState, inst.id, 'click')
    expect(switched.instanceStates?.[inst.id]).toBe(vB.id)
    expect(switched.mediaRuntime?.[instVidId]).toMatchObject({ currentTime: 0, seekSerial: 1 })
    expect(switched.mediaRuntime?.[masterVidA.id]).toBeUndefined()
    expect(switched.mediaRuntime?.[masterVidB.id]).toBeUndefined()

    // An already playing master or another instance of the same component
    // must not be reset by this instance's change-to action.
    const peerDoc = structuredClone(doc)
    const peer = node('frame', 180, 20, 120, 100); peer.instance = { componentId: vA.id, overrides: {}, propertyValues: {} }
    peerDoc.nodes[peer.id] = peer
    peerDoc.nodes[screen.id].children.push(peer.id)
    const peerLayout = kernelLayout(peerDoc)
    const peerVideoId = peerLayout.nodes[peer.id].children[0]
    const ownerVideoId = peerLayout.nodes[inst.id].children[0]
    const unrelated = { playing: true, currentTime: 7, muted: false, serial: 11, seekSerial: 4 }
    const peerState = { ...initialPrototype(peerLayout, screen.id), mediaRuntime: {
      [peerVideoId]: unrelated, [masterVidB.id]: unrelated,
      [ownerVideoId]: { playing: true, currentTime: 3, muted: true, serial: 1, seekSerial: 0 },
    } }
    const peerSwitched = prototypeEvent(peerLayout, peerState, inst.id, 'click')
    expect(peerSwitched.mediaRuntime?.[ownerVideoId]).toMatchObject({currentTime: 0, seekSerial: 1})
    expect(peerSwitched.mediaRuntime?.[peerVideoId]).toEqual(unrelated)
    expect(peerSwitched.mediaRuntime?.[masterVidB.id]).toEqual(unrelated)

    // Distinct componentKey videos across variants: switching back to vB resets newly materialized vB video too.
    const distinctDoc = structuredClone(doc)
    distinctDoc.nodes[masterVidA.id].componentKey = 'clip-a'
    distinctDoc.nodes[masterVidB.id].componentKey = 'clip-b'
    const laidOutDistinctA = kernelLayout(distinctDoc)
    const laidOutDistinctB = kernelLayout(prototypeDocument(laidOutDistinctA, {
      ...initialPrototype(laidOutDistinctA, screen.id),
      instanceStates: { [inst.id]: vB.id },
    }))
    const instVidA = laidOutDistinctA.nodes[inst.id].children[0]
    const instVidB = laidOutDistinctB.nodes[inst.id].children[0]
    expect(instVidB).not.toBe(instVidA)
    const distinctState = {
      ...initialPrototype(laidOutDistinctA, screen.id),
      mediaRuntime: {
        [instVidA]: { playing: true, currentTime: 6, muted: true, serial: 1, seekSerial: 0 },
        [instVidB]: { playing: true, currentTime: 9.5, muted: true, serial: 2, seekSerial: 0 },
      },
    }
    const switchedDistinct = prototypeEvent(laidOutDistinctA, distinctState, inst.id, 'click')
    expect(switchedDistinct.mediaRuntime?.[instVidB]).toMatchObject({ currentTime: 0, seekSerial: 1 })
    expect(switchedDistinct.mediaRuntime?.[masterVidB.id]).toBeUndefined()
  })

  test('second change-to inside an overlay routes transitionTarget to overlay using live beforeDoc', () => {
    const doc = blank('Overlay second change-to')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 400, 400); home.name = 'Home'
    const openBtn = node('rectangle', 20, 20, 80, 32); openBtn.name = 'Open'
    home.children = [openBtn.id]

    const overlay = node('frame', 500, 0, 240, 200); overlay.name = 'Sheet'
    const cset = node('frame', 800, 0, 300, 120); cset.name = 'ToggleSet'; cset.componentSet = true
    const vA = node('frame', 0, 0, 100, 60); vA.name = 'State=A'; vA.component = { description: '', properties: {}, variants: { State: 'A' } }
    const vB = node('frame', 120, 0, 100, 60); vB.name = 'State=B'; vB.component = { description: '', properties: {}, variants: { State: 'B' } }
    const hitA = node('rectangle', 10, 10, 80, 40); hitA.name = 'HitA'; hitA.componentKey = 'hit-a'
    const hitB = node('rectangle', 10, 10, 80, 40); hitB.name = 'HitB'; hitB.componentKey = 'hit-b'
    vA.children = [hitA.id]
    vB.children = [hitB.id]
    cset.children = [vA.id, vB.id]

    const inst = node('frame', 20, 20, 100, 60); inst.name = 'Toggle Inst'
    inst.instance = { componentId: vA.id, overrides: {}, propertyValues: {} }
    overlay.children = [inst.id]

    doc.nodes = {
      [home.id]: home,
      [openBtn.id]: openBtn,
      [overlay.id]: overlay,
      [cset.id]: cset,
      [vA.id]: vA,
      [vB.id]: vB,
      [hitA.id]: hitA,
      [hitB.id]: hitB,
      [inst.id]: inst,
    }
    doc.pages[0].children = [home.id, overlay.id, cset.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [openBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
        [hitA.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: vB.id, durationMs: 200 }] }],
        [hitB.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: vA.id, durationMs: 200 }] }],
      },
    }

    const doc0 = kernelLayout(doc)
    const opened = prototypeEvent(doc0, initialPrototype(doc0, home.id), openBtn.id, 'click')
    expect(opened.overlays).toEqual([overlay.id])

    const instHitA = doc0.nodes[inst.id].children[0]
    const first = prototypeEvent(doc0, opened, instHitA, 'click')
    expect(first.instanceStates?.[inst.id]).toBe(vB.id)
    expect(first.transitionTarget).toBe('overlay')
    expect(first.changeToTransition?.root).toBe(overlay.id)

    const doc1 = kernelLayout(prototypeDocument(doc0, first))
    const instHitB = doc1.nodes[inst.id].children[0]
    expect(doc0.nodes[instHitB]).toBeUndefined()
    const second = prototypeEvent(doc1, first, instHitB, 'click')
    expect(second.instanceStates?.[inst.id]).toBe(vA.id)
    expect(second.transitionTarget).toBe('overlay')
    expect(second.changeToTransition?.root).toBe(overlay.id)
  })

  test('Section state memory, fresh fallback, and Back skip hidden frames', () => {
    const doc = blank('Section visibility')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 480); home.name = 'Home'
    const detail = node('frame', 900, 0, 320, 480); detail.name = 'Detail'
    const sec = node('section', 380, 0, 480, 520); sec.name = 'Sec'
    const sf1 = node('frame', 10, 10, 200, 300); sf1.name = 'SF1'
    const sf2 = node('frame', 240, 10, 200, 300); sf2.name = 'SF2'
    sec.children = [sf1.id, sf2.id]
    doc.nodes = { [home.id]: home, [detail.id]: detail, [sec.id]: sec, [sf1.id]: sf1, [sf2.id]: sf2 }
    doc.pages[0].children = [home.id, sec.id, detail.id]

    const nav = (from: string, to: string, state = initialPrototype(doc, from), d = doc) =>
      prototypeEvent(d, state, from, 'click', { trigger: 'click', actions: [{ kind: 'navigate', target: to, transitionStyle: 'none' }] })

    // 1. Visit sf1 -> sf2 -> home (remembers sf2), then hide sf2: navigating to sec falls back to visible sf1.
    let s = nav(home.id, sf1.id)
    s = nav(sf1.id, sf2.id, s)
    s = nav(sf2.id, home.id, s)
    expect(s.sectionHistory?.[sec.id]).toBe(sf2.id)

    const hiddenSf2Doc = structuredClone(doc)
    hiddenSf2Doc.nodes[sf2.id].visible = false
    const returned = nav(home.id, sec.id, s, hiddenSf2Doc)
    expect(returned.current).toBe(sf1.id)

    // 2. Runtime layerVisibility hiding sf2 also skips sf2.
    const runtimeHidden = { ...s, layerVisibility: { [sf2.id]: false } }
    const returnedRuntime = nav(home.id, sec.id, runtimeHidden, doc)
    expect(returnedRuntime.current).toBe(sf1.id)

    // 3. Fresh entry into sec when sf1 is hidden lands on visible sf2.
    const hiddenSf1Doc = structuredClone(doc)
    hiddenSf1Doc.nodes[sf1.id].visible = false
    const fresh = nav(home.id, sec.id, initialPrototype(hiddenSf1Doc, home.id), hiddenSf1Doc)
    expect(fresh.current).toBe(sf2.id)

    // 4. Back skips hidden frames in history (home -> sf2 -> detail, hide sf2, Back lands on home).
    let hist = nav(home.id, sf2.id)
    hist = nav(sf2.id, detail.id, hist)
    expect(hist.history).toEqual([home.id, sf2.id])
    const backed = prototypeEvent(hiddenSf2Doc, hist, detail.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'back' }],
    })
    expect(backed.current).toBe(home.id)
    expect(backed.history).toEqual([])
  })

  test('directional/dissolve + transitionShouldSmartAnimate uses one unified composite without double previous-layer or whole-screen shift', async () => {
    installTestGlobals({
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    })

    const makePair = (style: 'push-left' | 'slide-left' | 'move-out-left' | 'dissolve', smart: boolean) => {
      const doc = blank(`hybrid-${style}-${smart}`)
      doc.schemaVersion = 39
      const a = node('frame', 0, 0, 200, 200); a.name = 'A'
      const b = node('frame', 300, 0, 200, 200); b.name = 'B'
      const cardA = node('rectangle', 20, 20, 60, 40); cardA.name = 'Card'
      const cardB = node('rectangle', 80, 20, 60, 40); cardB.name = 'Card'
      const oldBanner = node('rectangle', 10, 120, 100, 30); oldBanner.name = 'OldBanner'; oldBanner.opacity = 1
      const newBanner = node('rectangle', 10, 120, 100, 30); newBanner.name = 'NewBanner'; newBanner.opacity = 1
      a.children = [cardA.id, oldBanner.id]
      b.children = [cardB.id, newBanner.id]
      doc.nodes = {
        [a.id]: a, [b.id]: b,
        [cardA.id]: cardA, [cardB.id]: cardB,
        [oldBanner.id]: oldBanner, [newBanner.id]: newBanner,
      }
      doc.pages[0].children = [a.id, b.id]
      doc.prototype = {
        startNode: a.id,
        interactions: {
          [cardA.id]: [{
            trigger: 'click',
            actions: [{
              kind: 'navigate', target: b.id, transitionStyle: style,
              transitionShouldSmartAnimate: smart, durationMs: 300,
            }],
          }],
        },
      }
      return { doc, a, b, cardA, cardB, oldBanner, newBanner }
    }

    // 1. Pure hybrid sampler: push-left separates matched layers (in-place tween) from unmatched layers (directional shift).
    const pushCase = makePair('push-left', true)
    const pushState = prototypeEvent(pushCase.doc, initialPrototype(pushCase.doc, pushCase.a.id), pushCase.cardA.id, 'click')
    expect(pushState.transition).toBeDefined()
    const rawMid = parseDocumentJson(animation_plan_sample_json(JSON.stringify(pushCase.doc), pushCase.a.id, pushCase.b.id, 0.5)) as DesignDocument
    const hybridPush = applyHybridDirectionalTransition(rawMid, pushCase.doc, pushState.transition, 'push-left', 0.5)
    // Matched Card tweens from x=20 to x=80 -> x=50 (NOT pushed off-screen).
    expect(hybridPush.nodes[pushCase.cardB.id].transform[4]).toBeCloseTo(50, 3)
    // Unmatched old pushes left by -0.5 * 200 = -100 -> 10 - 100 = -90 at full opacity.
    expect(hybridPush.nodes[pushCase.oldBanner.id].transform[4]).toBeCloseTo(-90, 3)
    expect(hybridPush.nodes[pushCase.oldBanner.id].opacity).toBeCloseTo(1, 3)
    // Unmatched new pushes in from right by +0.5 * 200 = +100 -> 10 + 100 = 110 at full opacity.
    expect(hybridPush.nodes[pushCase.newBanner.id].transform[4]).toBeCloseTo(110, 3)
    expect(hybridPush.nodes[pushCase.newBanner.id].opacity).toBeCloseTo(1, 3)

    // Slide-left places retired unmatched layer before incoming unmatched layer and slides incoming in from left.
    const slideCase = makePair('slide-left', true)
    const slideState = prototypeEvent(slideCase.doc, initialPrototype(slideCase.doc, slideCase.a.id), slideCase.cardA.id, 'click')
    const rawSlide = parseDocumentJson(animation_plan_sample_json(JSON.stringify(slideCase.doc), slideCase.a.id, slideCase.b.id, 0.5)) as DesignDocument
    const hybridSlide = applyHybridDirectionalTransition(rawSlide, slideCase.doc, slideState.transition, 'slide-left', 0.5)
    expect(hybridSlide.nodes[slideCase.cardB.id].transform[4]).toBeCloseTo(50, 3)
    expect(hybridSlide.nodes[slideCase.newBanner.id].transform[4]).toBeCloseTo(-90, 3)
    expect(hybridSlide.nodes[slideCase.newBanner.id].opacity).toBeCloseTo(1, 3)
    const bChildren = hybridSlide.nodes[slideCase.b.id].children
    expect(bChildren.indexOf(slideCase.oldBanner.id)).toBeLessThan(bChildren.indexOf(slideCase.newBanner.id))

    // Move-out-left moves unmatched old out left while revealing unmatched new at full opacity and keeping matched Card in place.
    const moveOutCase = makePair('move-out-left', true)
    const moveOutState = prototypeEvent(moveOutCase.doc, initialPrototype(moveOutCase.doc, moveOutCase.a.id), moveOutCase.cardA.id, 'click')
    const rawMoveOut = parseDocumentJson(animation_plan_sample_json(JSON.stringify(moveOutCase.doc), moveOutCase.a.id, moveOutCase.b.id, 0.5)) as DesignDocument
    const hybridMoveOut = applyHybridDirectionalTransition(rawMoveOut, moveOutCase.doc, moveOutState.transition, 'move-out-left', 0.5)
    expect(hybridMoveOut.nodes[moveOutCase.cardB.id].transform[4]).toBeCloseTo(50, 3)
    expect(hybridMoveOut.nodes[moveOutCase.oldBanner.id].transform[4]).toBeCloseTo(-90, 3)
    expect(hybridMoveOut.nodes[moveOutCase.oldBanner.id].opacity).toBeCloseTo(1, 3)
    expect(hybridMoveOut.nodes[moveOutCase.newBanner.id].transform[4]).toBeCloseTo(10, 3)
    expect(hybridMoveOut.nodes[moveOutCase.newBanner.id].opacity).toBeCloseTo(1, 3)

    // 2. Mounted PrototypePlayer: push-left + Smart Animate must NOT mount prototype-previous-layer or shift whole screen.
    await act(async () => {
      root!.render(<PrototypePlayer document={pushCase.doc} startNode={pushCase.a.id} onClose={() => {}} />)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${pushCase.cardA.id}"]`)!.click()
    })
    expect(host.querySelector<HTMLElement>('.prototype-player')!.dataset.transitionProgress).toBe('0')
    expect(host.querySelector('[data-testid="prototype-previous-layer"]')).toBeNull()
    const surfaceEl = host.querySelector<HTMLElement>('[data-testid="prototype-frame-surface"]')!
    expect(surfaceEl.style.transform.replace(/\s+/g, '')).toBe('translate(0%,0%)')
    expect(surfaceEl.style.opacity).toBe('1')

    await act(async () => { root!.unmount() })
    root = createRoot(host)

    // 3. Mounted PrototypePlayer: dissolve + Smart Animate must NOT mount prototype-previous-layer or fade whole screen.
    const dissolveCase = makePair('dissolve', true)
    await act(async () => {
      root!.render(<PrototypePlayer document={dissolveCase.doc} startNode={dissolveCase.a.id} onClose={() => {}} />)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${dissolveCase.cardA.id}"]`)!.click()
    })
    expect(host.querySelector<HTMLElement>('.prototype-player')!.dataset.transitionProgress).toBe('0')
    expect(host.querySelector('[data-testid="prototype-previous-layer"]')).toBeNull()
    expect(host.querySelector<HTMLElement>('[data-testid="prototype-frame-surface"]')!.style.opacity).toBe('1')

    await act(async () => { root!.unmount() })
    root = createRoot(host)

    // 4. Negative control: push-left with transitionShouldSmartAnimate: false STILL mounts previous-layer and slides screen.
    const plainPush = makePair('push-left', false)
    await act(async () => {
      root!.render(<PrototypePlayer document={plainPush.doc} startNode={plainPush.a.id} onClose={() => {}} />)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${plainPush.cardA.id}"]`)!.click()
    })
    expect(host.querySelector('[data-testid="prototype-previous-layer"]')).not.toBeNull()
    expect(host.querySelector<HTMLElement>('[data-testid="prototype-frame-surface"]')!.style.transform).not.toBe('translate(0%,0%)')
  })
})
