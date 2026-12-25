// Regression tests for #5056, #5057, #5058, #5059, and #5066.
// Scope: Vitest + jsdom DOM/CSS/state contracts and real Editor/WASM document logic
// (not real-GPU Electron window rendering).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'

const bootstrap = await vi.hoisted(async () => {
  const { installDom: bootDom } = await import('./test-dom')
  return bootDom(['window', 'document', 'navigator'])
})
bootstrap.window.close()
import { interfacePreference } from './interface-preference'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, stroke, uid } from './model'
import {
  endPrototypeMaintainedTrigger,
  initialPrototype,
  prototypeEvent,
} from './prototype'
import { PrototypePlayer } from './PrototypePlayer'
import { writePrototypeDevicePreset } from './prototype-presentation'
import { DesignTools } from './DesignTools'
import {
  createClip,
  recordKeyframe,
  recordPropertyKeyframe,
  removeTrackKeyframeAt,
  semanticTrackKeyframes,
  type AnimationSample,
} from './animation'
import {
  AnimationPanel,
  Timeline,
  clampTimelineContextMenuPosition,
} from './AnimationPanel'
import {
  CommentDraftComposer,
  ReviewsPanel,
  formatPinnedPropertyValue,
} from './ReviewsPanel'
import { DevInspector } from './DevInspector'
import { hasPendingEdits } from './pending-edits'
import { CanvasTextEditor } from './TextEditor'
import { closeCanvasActions } from './canvas-action-diagnostics'
import { translateProfessional } from './professional-dialog-messages'

const capturedAnimationSamples: Array<AnimationSample | null | undefined> = []

vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { width: number; height: number; transparent?: boolean; animation?: AnimationSample | null }) => {
    capturedAnimationSamples.push(props.animation)
    return React.createElement('div', {
      'data-testid': 'mock-kernel-surface',
      'data-width': props.width,
      'data-height': props.height,
      'data-transparent': String(!!props.transparent),
      'data-anim-clip': props.animation?.clipId ?? '',
      'data-anim-time': props.animation ? String(Math.round(props.animation.timeMs)) : '',
    })
  },
}))

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) => React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDetailsElement', 'HTMLCanvasElement',
  'SVGElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent',
  'FocusEvent', 'InputEvent', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame',
  'localStorage', 'sessionStorage', 'crypto', 'DOMRect', 'getComputedStyle',
] as const

let dom: ReturnType<typeof installDom> | null = null
let mount: HTMLDivElement | null = null
let root: Root | null = null
const editors: Editor[] = []

function makeEditor(doc: ReturnType<typeof blank>) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function setFormValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(element: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

async function chooseAppSelect(trigger: HTMLButtonElement, value: string) {
  await act(async () => { trigger.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === value)
  if (!option) throw new Error(`Missing option ${value}`)
  await act(async () => { option.click() })
}

async function appSelectOptions(trigger: HTMLButtonElement) {
  await act(async () => { trigger.click() })
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .map(item => ({ value: item.dataset.value ?? '', label: item.textContent ?? '' }))
  await act(async () => { trigger.click() })
  return options
}

async function flush(times = 6) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve()
  })
}

beforeEach(() => {
  capturedAnimationSamples.length = 0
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
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: matchMedia })
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    matchMedia,
  })
  mount = document.getElementById('root') as HTMLDivElement
  root = createRoot(mount)
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma', figmaComments: true, figmaAnnotations: true })
})

afterEach(async () => {
  vi.useRealTimers()
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  while (editors.length) {
    const ed = editors.pop()
    if (ed) {
      closeCanvasActions(ed)
      ed.dispose()
    }
  }
  mount = null
  interfacePreference.reset()
  dom?.window.close()
  dom = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#5056 Prototype Player Critical Bugs', () => {
  test('switching from Present mode to inline Mini Preview immediately removes all inert="" attributes', async () => {
    const doc = blank('PresentToInline')
    doc.schemaVersion = 39
    const frame = node('frame', 0, 0, 393, 852)
    frame.name = 'Home'
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const Shell = ({ inline }: { inline: boolean }) => (
      <div className="app-shell">
        <header className="editor-header" data-testid="editor-header">Header</header>
        <main className="editor-workspace" data-testid="editor-workspace">Workspace</main>
        <footer data-testid="editor-footer">Footer</footer>
        <PrototypePlayer
          document={doc}
          pageId={doc.pages[0].id}
          startNode={frame.id}
          inline={inline}
          presentation={!inline}
          onClose={() => {}}
        />
      </div>
    )

    await act(async () => { root?.render(<Shell inline={false} />) })
    await flush()
    expect(document.querySelector('[data-testid="editor-header"]')?.hasAttribute('inert')).toBe(true)
    expect(document.querySelector('[data-testid="editor-workspace"]')?.hasAttribute('inert')).toBe(true)
    expect(document.querySelector('[data-testid="editor-footer"]')?.hasAttribute('inert')).toBe(true)
    expect(document.body.style.overflow).toBe('hidden')

    // Switch same mounted PrototypePlayer instance from Present -> Inline.
    await act(async () => { root?.render(<Shell inline={true} />) })
    await flush()
    expect(document.querySelectorAll('[inert]')).toHaveLength(0)
    expect(document.querySelector('[data-testid="editor-header"]')?.hasAttribute('inert')).toBe(false)
    expect(document.querySelector('[data-testid="editor-workspace"]')?.hasAttribute('inert')).toBe(false)
    expect(document.querySelector('[data-testid="editor-footer"]')?.hasAttribute('inert')).toBe(false)
    expect(document.body.style.overflow).toBe('')

    // Switching back to Present re-applies modal isolation cleanly.
    await act(async () => { root?.render(<Shell inline={false} />) })
    await flush()
    expect(document.querySelector('[data-testid="editor-workspace"]')?.hasAttribute('inert')).toBe(true)
  })

  test('after-delay fires once per frame visit and does not re-arm on visibility changes into the 1024-event budget crash', async () => {
    vi.useFakeTimers()
    const doc = blank('AfterDelayOnce')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 320, 480)
    screen.name = 'AfterDelayScreen'
    const badge = node('rectangle', 20, 20, 80, 40)
    badge.name = 'Badge'
    const btn = node('rectangle', 20, 80, 80, 40)
    btn.name = 'OtherToggle'
    const extra = node('rectangle', 120, 80, 40, 40)
    extra.name = 'Extra'
    screen.children = [badge.id, btn.id, extra.id]
    doc.nodes = { [screen.id]: screen, [badge.id]: badge, [btn.id]: btn, [extra.id]: extra }
    doc.pages[0].children = [screen.id]
    doc.prototype = {
      interactions: {
        // delayMs: 0 previously looped 1024 times in <600ms and threw event budget exceeded.
        [screen.id]: [{ trigger: 'after-delay', delayMs: 0, actions: [{ kind: 'set-visibility', target: badge.id, value: 'toggle' }] }],
        [btn.id]: [{ trigger: 'click', actions: [{ kind: 'set-visibility', target: extra.id, value: 'toggle' }] }],
      },
    }

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} presentation pageId={doc.pages[0].id} startNode={screen.id} onClose={() => {}} />)
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })

    // No event-budget error banner.
    expect(document.body.textContent).not.toContain('event budget exceeded')
    // Triggering another state change on the same screen must NOT re-arm after-delay.
    const otherHotspot = document.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${btn.id}"]`)
    expect(otherHotspot).not.toBeNull()
    await act(async () => { otherHotspot?.click() })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(document.body.textContent).not.toContain('event budget exceeded')

    // Restarting preview resets the visit epoch so after-delay fires cleanly once again.
    const restartBtn = document.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')
    expect(restartBtn).not.toBeNull()
    await act(async () => { restartBtn?.click() })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(document.body.textContent).not.toContain('event budget exceeded')
  })

  test('pause-animation preserves live elapsed timeMs instead of snapping back to 0ms', async () => {
    vi.useFakeTimers()
    const doc = blank('PauseAnim')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 400, 300)
    screen.name = 'Screen'
    const box = node('rectangle', 20, 20, 80, 80)
    box.name = 'AnimBox'
    const playBtn = node('rectangle', 20, 140, 80, 32)
    playBtn.name = 'PlayAnimBtn'
    const pauseBtn = node('rectangle', 120, 140, 80, 32)
    pauseBtn.name = 'PauseAnimBtn'
    screen.children = [box.id, playBtn.id, pauseBtn.id]
    doc.nodes = { [screen.id]: screen, [box.id]: box, [playBtn.id]: playBtn, [pauseBtn.id]: pauseBtn }
    doc.pages[0].children = [screen.id]

    const clip = createClip(doc, doc.pages[0].id, [box.id])
    clip.durationMs = 2000
    doc.animations = [clip]
    doc.prototype = {
      interactions: {
        [playBtn.id]: [{ trigger: 'click', actions: [{ kind: 'play-animation', clipId: clip.id }] }],
        [pauseBtn.id]: [{ trigger: 'click', actions: [{ kind: 'pause-animation', clipId: clip.id }] }],
      },
    }

    // 1. Pure state reducer preserves supplied live elapsed time and resumes from it.
    let st = initialPrototype(doc, screen.id, doc.pages[0].id, false)
    st = prototypeEvent(doc, st, playBtn.id, 'click')
    expect(st.animationRuntime?.[clip.id]).toMatchObject({ status: 'playing', timeMs: 0 })
    st = prototypeEvent(doc, st, pauseBtn.id, 'click', undefined, { animationTimeMs: { [clip.id]: 900 } })
    expect(st.animationRuntime?.[clip.id]).toMatchObject({ status: 'paused', timeMs: 900 })
    st = prototypeEvent(doc, st, playBtn.id, 'click')
    expect(st.animationRuntime?.[clip.id]).toMatchObject({ status: 'playing', timeMs: 900 })

    // 2. Mounted PrototypePlayer freezes at current clock progress (~900ms), not 0ms.
    await act(async () => {
      root?.render(<PrototypePlayer document={doc} presentation pageId={doc.pages[0].id} startNode={screen.id} onClose={() => {}} />)
    })
    const playHotspot = document.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${playBtn.id}"]`)
    const pauseHotspot = document.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${pauseBtn.id}"]`)
    await act(async () => { playHotspot?.click() })
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    await act(async () => { pauseHotspot?.click() })
    await flush()

    const surface = document.querySelector<HTMLElement>('[data-testid="mock-kernel-surface"]')
    const pausedTime = Number(surface?.dataset.animTime ?? '0')
    expect(pausedTime).toBeGreaterThanOrEqual(850)
    expect(pausedTime).toBeLessThanOrEqual(950)
    const player = document.querySelector<HTMLElement>('.prototype-player')
    expect(player?.dataset.activeAnimationStatus).toBe('paused')

    // Advancing more time while paused keeps it frozen at pausedTime.
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(Number(document.querySelector<HTMLElement>('[data-testid="mock-kernel-surface"]')?.dataset.animTime ?? '0')).toBe(pausedTime)
  })
})

describe('#5057 Prototype Device Frames, Hotspots & Overlays', () => {
  test('deviceFrameCrop keeps inner spacer overflow:hidden to stop runaway scrollHeight AND allows scrolling at 100% scale', async () => {
    const doc = blank('TallDeviceScroll')
    doc.schemaVersion = 39
    const tall = node('frame', 0, 0, 393, 1400)
    tall.name = 'TallScreen'
    tall.prototypeOverflow = 'vertical'
    const bottom = node('rectangle', 20, 1300, 353, 80)
    tall.children = [bottom.id]
    doc.nodes = { [tall.id]: tall, [bottom.id]: bottom }
    doc.pages[0].children = [tall.id]
    writePrototypeDevicePreset(doc, tall, 'iphone-16')

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} presentation pageId={doc.pages[0].id} startNode={tall.id} onClose={() => {}} />)
    })
    await flush()

    const scrollEl = document.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
    expect(scrollEl?.style.overflowY).toBe('auto')
    const innerSpacer = scrollEl?.firstElementChild as HTMLElement | null
    expect(innerSpacer?.style.overflow).toBe('hidden')
    const viewportHeight = Number.parseFloat(scrollEl?.style.height ?? '0')
    const surface = document.querySelector<HTMLElement>('[data-testid="mock-kernel-surface"]')
    expect(Number(surface?.dataset.height ?? '0')).toBeLessThanOrEqual(viewportHeight)

    // Now test prototypeOverflow='none' in 100% actual size mode with iPhone 16 device frame.
    const docNonScroll = blank('TallNonScroll')
    docNonScroll.schemaVersion = 39
    const tallNone = node('frame', 0, 0, 393, 1400)
    tallNone.name = 'TallNone'
    tallNone.prototypeOverflow = 'none'
    docNonScroll.nodes = { [tallNone.id]: tallNone }
    docNonScroll.pages[0].children = [tallNone.id]
    writePrototypeDevicePreset(docNonScroll, tallNone, 'iphone-16')

    await act(async () => {
      root?.render(<PrototypePlayer document={docNonScroll} presentation pageId={docNonScroll.pages[0].id} startNode={tallNone.id} onClose={() => {}} />)
    })
    await flush()
    // Shift+1 switches Figma scale mode to 100% (actual).
    const backdrop = document.querySelector<HTMLElement>('.prototype-present-stage')
    await act(async () => {
      backdrop?.dispatchEvent(new KeyboardEvent('keydown', { key: '!', code: 'Digit1', shiftKey: true, bubbles: true, cancelable: true }))
    })
    await flush()
    const scrollNonScroll = document.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
    expect(scrollNonScroll?.dataset.zoomPercent).toBe('100')
    expect(scrollNonScroll?.style.overflowY).toBe('auto')
  })

  test('hotspots are invisible when idle, flash on non-hotspot click without hover erasing them, and device shell colors show through CSS', async () => {
    const doc = blank('HintsAndShell')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 393, 852)
    const btn = node('rectangle', 40, 40, 120, 44)
    screen.children = [btn.id]
    doc.nodes = { [screen.id]: screen, [btn.id]: btn }
    doc.pages[0].children = [screen.id]
    doc.prototype = {
      interactions: {
        [btn.id]: [{ trigger: 'click', actions: [{ kind: 'set-visibility', target: btn.id, value: 'show' }] }],
      },
    }
    writePrototypeDevicePreset(doc, screen, 'iphone-16')

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} presentation pageId={doc.pages[0].id} startNode={screen.id} onClose={() => {}} />)
    })
    await flush()

    const player = document.querySelector<HTMLElement>('.prototype-player')
    expect(player?.getAttribute('data-hotspot-hints')).toBeNull()
    expect(player?.getAttribute('data-figma-hints')).toBeNull()

    // Clicking empty stage flashes both hint attributes.
    await act(async () => {
      document.querySelector<HTMLElement>('[data-testid="prototype-viewport"]')?.click()
    })
    expect(player?.getAttribute('data-hotspot-hints')).toBe('true')
    expect(player?.getAttribute('data-figma-hints')).toBe('true')

    // CSS contracts: hover does not hide active hints, and device shell allows backgroundColor + visible border.
    const polishCss = readFileSync(resolve(__dirname, './chrome-polish.css'), 'utf8')
    const stylesCss = readFileSync(resolve(__dirname, './styles.css'), 'utf8')
    expect(polishCss).toContain('.prototype-player[data-hotspot-hints="true"] button.prototype-hotspot:hover:not(:disabled)')
    expect(polishCss).toContain('.prototype-player[data-figma-hints="true"] button.prototype-hotspot:hover:not(:disabled)')
    expect(stylesCss).toContain('.prototype-player:not([data-figma-hints="true"]):not([data-hotspot-hints="true"]) button.prototype-hotspot:hover:not(:disabled)')
    expect(polishCss).not.toContain('linear-gradient(145deg, #272a32, #111318)')
    expect(polishCss).toMatch(/\.prototype-device-shell\s*\{[^}]*border:\s*1\.5px solid/)
  })

  test('corner overlays default to 0px editable margin, swap-overlay inherits position & backdrop, and while-hovering closes only its own overlay', async () => {
    const doc = blank('OverlayStack')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 400, 600); home.name = 'Home'
    const btn = node('rectangle', 20, 20, 120, 40); btn.name = 'TriggerBtn'
    home.children = [btn.id]
    const ovA = node('frame', 500, 0, 180, 100); ovA.name = 'OverlayA'
    const swapBtn = node('rectangle', 10, 10, 80, 30); swapBtn.name = 'SwapBtn'
    ovA.children = [swapBtn.id]
    const ovB = node('frame', 750, 0, 240, 180); ovB.name = 'OverlayB'
    doc.nodes = { [home.id]: home, [btn.id]: btn, [ovA.id]: ovA, [swapBtn.id]: swapBtn, [ovB.id]: ovB }
    doc.pages[0].children = [home.id, ovA.id, ovB.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [btn.id]: [
          {
            trigger: 'while-hovering',
            actions: [{ kind: 'overlay', target: ovA.id, overlayPosition: { origin: 'top-right', padding: 0, background: false } }],
          },
          {
            trigger: 'click',
            actions: [{ kind: 'overlay', target: ovB.id, overlayPosition: { origin: 'center', padding: 0, background: true } }],
          },
        ],
        [swapBtn.id]: [
          { trigger: 'click', actions: [{ kind: 'swap-overlay', target: ovB.id }] },
        ],
      },
    }

    // 1. DesignTools: overlay corner defaults to padding 0 with editable margin input, and swap-overlay does NOT inject overlayPosition.
    const ed = makeEditor(doc)
    ed.select([swapBtn.id])
    await act(async () => {
      root?.render(<DesignTools editor={ed} initialTab="prototype" embedded onClose={() => {}} />)
    })
    await flush()
    const actionSelect = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互动作"]')
    expect(actionSelect?.dataset.value).toBe('swap-overlay')
    const posSelect = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="浮层位置"]')
    expect(posSelect?.dataset.value).toBe('')
    // Switching to overlay -> top-left must default padding to 0 (not 24) and render editable margin input.
    await chooseAppSelect(actionSelect!, 'overlay')
    const overlayPosSelect = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="浮层位置"]')
    await chooseAppSelect(overlayPosSelect!, 'top-left')
    expect(ed.state.doc.prototype?.interactions[swapBtn.id][0].actions[0].overlayPosition?.padding).toBe(0)
    const padInput = document.querySelector<HTMLInputElement>('[data-testid="overlay-padding-input"]')
    expect(padInput).not.toBeNull()
    expect(padInput?.value).toBe('0')
    await act(async () => {
      setFormValue(padInput as HTMLInputElement, '12')
      padInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(ed.state.doc.prototype?.interactions[swapBtn.id][0].actions[0].overlayPosition?.padding).toBe(12)

    // Switching back to swap-overlay leaves overlayPosition undefined (inherits active overlay).
    await chooseAppSelect(actionSelect!, 'swap-overlay')
    expect(ed.state.doc.prototype?.interactions[swapBtn.id][0].actions[0].overlayPosition).toBeUndefined()

    // 2. swap-overlay preserves active overlay's top-left + background:false settings.
    let swapState = initialPrototype(doc, home.id, doc.pages[0].id, false)
    swapState = prototypeEvent(doc, swapState, btn.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'overlay', target: ovA.id, overlayPosition: { origin: 'top-left', padding: 0, background: false } }],
    })
    swapState = prototypeEvent(doc, swapState, swapBtn.id, 'click')
    expect(swapState.overlays).toEqual([ovB.id])
    expect(swapState.overlayPositions?.[0]).toMatchObject({ origin: 'top-left', padding: 0, background: false })

    // 3. Stacked while-hovering (ovA) + click modal (ovB): pointer leave closes ONLY ovA, leaving ovB open!
    let stackState = initialPrototype(doc, home.id, doc.pages[0].id, false)
    stackState = prototypeEvent(doc, stackState, btn.id, 'while-hovering')
    expect(stackState.overlays).toEqual([ovA.id])
    stackState = prototypeEvent(doc, stackState, btn.id, 'click')
    expect(stackState.overlays).toEqual([ovA.id, ovB.id])
    stackState = endPrototypeMaintainedTrigger(doc, stackState, btn.id, 'while-hovering')
    expect(stackState.overlays).toEqual([ovB.id])
    expect(stackState.overlayPositions?.[0]).toMatchObject({ origin: 'center', background: true })
  })
})

describe('#5058 Animation Timeline & Preview', () => {
  test('closing Preview Animation modal clears live preview sample (onPreviewSample(null))', async () => {
    const doc = blank('AnimPreviewClose')
    doc.schemaVersion = 39
    const rect = node('rectangle', 100, 100, 100, 100)
    rect.name = 'AnimBox'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    doc.animations = [clip]
    const ed = makeEditor(doc)
    ed.select([rect.id])

    const published: Array<AnimationSample | null> = []
    await act(async () => {
      root?.render(<AnimationPanel editor={ed} onClose={() => {}} onPreviewSample={(sample) => { published.push(sample) }} />)
    })
    await flush()

    const previewBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('预览动画'))
    expect(previewBtn).not.toBeUndefined()
    await act(async () => { previewBtn?.click() })
    await flush()
    expect(published.some(s => s?.clipId === clip.id)).toBe(true)

    // Close preview modal with Escape.
    const modal = document.querySelector<HTMLElement>('.animation-modal')
    expect(modal).not.toBeNull()
    await act(async () => {
      modal?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await flush()
    expect(document.querySelector('.animation-modal')).toBeNull()
    expect(published.at(-1)).toBeNull()
  })

  test('timeline context menu flips inside viewport, Esc stops propagation, zoom-out CSS works, and ruler intercepts Arrows + Backspace', async () => {
    // 1. Pure clamping helper flips above bottom edge.
    const flipped = clampTimelineContextMenuPosition(500, 859, 200, 313, 1440, 900)
    expect(flipped.top).toBe(546)
    expect(flipped.top + 313).toBeLessThanOrEqual(892)

    // 2. CSS removes min-width: 100% blocker.
    const animCss = readFileSync(resolve(__dirname, './animation.css'), 'utf8')
    expect(animCss).not.toMatch(/\.animation-timeline-canvas\s*\{[^}]*min-width:\s*100%/)

    // 3. Mounted Timeline: context menu clamping + Esc propagation stop + zoom-out + ruler keyboard.
    const doc = blank('TimelineUX')
    doc.schemaVersion = 39
    const rect = node('rectangle', 400, 100, 100, 100)
    rect.name = 'AnimBox'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    doc.animations = [clip]
    const ed = makeEditor(doc)
    ed.select([rect.id])

    const onTime = vi.fn()
    const onScrub = vi.fn()
    await act(async () => {
      root?.render(
        <Timeline clip={clip} editor={ed} easing={{ kind: 'linear' }} time={0} onTime={onTime} onScrub={onScrub} playheadMs={null} />,
      )
    })

    // Right-click keyframe near bottom of 900px window.
    const kfBtn = document.querySelector<HTMLButtonElement>(`button[aria-label="AnimBox 0ms"]`)
    expect(kfBtn).not.toBeNull()
    await act(async () => {
      kfBtn?.dispatchEvent(new MouseEvent('contextmenu', { clientX: 500, clientY: 859, bubbles: true, cancelable: true }))
    })
    const menu = document.querySelector<HTMLElement>('[data-testid="timeline-context-menu"]')
    expect(menu).not.toBeNull()
    expect(Number.parseFloat(menu?.style.top ?? '999')).toBeLessThanOrEqual(580)

    // Pressing Escape closes the menu WITHOUT letting window bubble listener (Canvas.tsx) fire.
    const bubbleEscapeSpy = vi.fn()
    window.addEventListener('keydown', bubbleEscapeSpy)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    window.removeEventListener('keydown', bubbleEscapeSpy)
    expect(document.querySelector('[data-testid="timeline-context-menu"]')).toBeNull()
    expect(bubbleEscapeSpy).not.toHaveBeenCalled()

    // Zoom out 3x -> 25% width on timeline canvas.
    const zoomOut = document.querySelector<HTMLButtonElement>('[data-testid="timeline-zoom-out"]')
    for (let i = 0; i < 3; i += 1) {
      await act(async () => { zoomOut?.click() })
    }
    expect(document.querySelector<HTMLElement>('[data-testid="timeline-canvas"]')?.style.width).toBe('25%')

    // Ruler slider intercepts ArrowRight (scrubs time) and Backspace/Delete (no canvas node deletion).
    const ruler = document.querySelector<HTMLElement>('[data-testid="timeline-ruler-lane"]')
    expect(ruler).not.toBeNull()
    const bubbleKeySpy = vi.fn()
    window.addEventListener('keydown', bubbleKeySpy)
    await act(async () => {
      ruler?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(onTime).toHaveBeenCalledWith(10)
    expect(onScrub).toHaveBeenCalledWith(10)
    await act(async () => {
      ruler?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
      ruler?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    })
    window.removeEventListener('keydown', bubbleKeySpy)
    expect(bubbleKeySpy).not.toHaveBeenCalled()
    expect(ed.state.doc.nodes[rect.id]).toBeDefined()
  })

  test('deleting the last main keyframe on a track with an opacity property subtrack does not resurrect it', () => {
    const doc = blank('NoZombieKeyframe')
    doc.schemaVersion = 39
    const rect = node('rectangle', 0, 0, 100, 100)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    recordKeyframe(doc, clip, [rect.id], 1000, { kind: 'linear' })
    rect.opacity = 0.4
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 500, { kind: 'linear' })

    const track = clip.tracks[0]
    expect(semanticTrackKeyframes(track).map(k => k.timeMs)).toEqual([0, 1000])
    expect(removeTrackKeyframeAt(track, 0, clip.durationMs)).toBe(true)
    expect(semanticTrackKeyframes(track).map(k => k.timeMs)).toEqual([1000])
    expect(removeTrackKeyframeAt(track, 0, clip.durationMs)).toBe(true)
    expect(track.authoredKeyframes).toEqual([])
    expect(semanticTrackKeyframes(track)).toEqual([])
    expect(track.keyframes).toEqual([])
  })
})

describe('#5059 Comments & Annotations', () => {
  test('off-viewport CommentDraftComposer shows docked cancel bar and never soft-locks page switching or Escape', async () => {
    const doc = blank('OffscreenComment')
    doc.schemaVersion = 39
    const page2 = { id: uid(), name: 'Page 2', children: [], background: '#eeeff3' }
    doc.pages.push(page2)
    const ed = makeEditor(doc)
    const draft = { position: { x: 100, y: 100 }, kind: 'comment' as const, pageId: doc.pages[0].id }
    ed.set({ tool: 'comments', commentDraft: draft })

    await act(async () => {
      root?.render(
        <CommentDraftComposer editor={ed} draft={draft} view={{ x: 0, y: 0, zoom: 1 }} viewport={{ width: 800, height: 600 }} />,
      )
    })
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea).not.toBeNull()
    await act(async () => { setFormValue(textarea as HTMLTextAreaElement, 'unsaved offscreen draft') })
    expect(hasPendingEdits(ed)).toBe(true)

    // Pan draft far outside viewport.
    await act(async () => {
      root?.render(
        <CommentDraftComposer editor={ed} draft={draft} view={{ x: -2000, y: 0, zoom: 1 }} viewport={{ width: 800, height: 600 }} />,
      )
    })
    expect(document.querySelector('[data-testid="comment-draft-popover"]')).toBeNull()
    expect(document.querySelector('[data-testid="comment-draft-offscreen-bar"]')).not.toBeNull()

    // Page switch must succeed without soft-locking.
    let switched = false
    await act(async () => { switched = ed.switchPage(page2.id) })
    expect(switched).toBe(true)
    expect(ed.state.page).toBe(page2.id)
    expect(ed.state.commentDraft).toBeUndefined()

    // Also verify global Escape cancels an off-viewport dirty draft cleanly.
    await act(async () => { ed.switchPage(doc.pages[0].id) })
    const draft2 = { position: { x: 100, y: 100 }, kind: 'comment' as const, pageId: doc.pages[0].id }
    ed.set({ tool: 'comments', commentDraft: draft2 })
    await act(async () => {
      root?.render(
        <CommentDraftComposer editor={ed} draft={draft2} view={{ x: 0, y: 0, zoom: 1 }} viewport={{ width: 800, height: 600 }} />,
      )
    })
    await act(async () => { setFormValue(document.querySelector('textarea') as HTMLTextAreaElement, 'draft to escape') })
    await act(async () => {
      root?.render(
        <CommentDraftComposer editor={ed} draft={draft2} view={{ x: -2000, y: 0, zoom: 1 }} viewport={{ width: 800, height: 600 }} />,
      )
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(ed.state.commentDraft).toBeUndefined()
    expect(hasPendingEdits(ed)).toBe(false)
  })

  test('annotations unify properties/pinnedProperties across Design & Dev modes, support strokes unpin/value, localize ZH categories, and keep colored badge after General -> Development', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma', figmaAnnotations: true })
    const doc = blank('AnnotationsUnified')
    doc.schemaVersion = 39
    const rect = node('rectangle', 20, 20, 180, 60)
    rect.name = 'Card'
    rect.radii = [12, 12, 12, 12]
    rect.opacity = 0.8
    rect.strokes = [stroke('#112233', 2)]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    const draft = { position: { x: 40, y: 40 }, nodeId: rect.id, kind: 'annotation' as const, pageId: doc.pages[0].id }
    ed.set({ tool: 'annotate', commentDraft: draft })

    // 1. Draft composer localizes ZH categories and saves unified properties + pinnedProperties.
    await act(async () => {
      root?.render(
        <CommentDraftComposer editor={ed} draft={draft} view={{ x: 0, y: 0, zoom: 1 }} viewport={{ width: 800, height: 600 }} />,
      )
    })
    const catSelect = document.querySelector<HTMLButtonElement>('[data-testid="annotation-draft-category"]')
    expect(document.querySelector('select[data-testid="annotation-draft-category"]')).toBeNull()
    const optionTexts = (await appSelectOptions(catSelect!)).map(option => option.label)
    expect(optionTexts).toEqual(['无分类', '开发', '交互', '无障碍', '文案'])

    await chooseAppSelect(catSelect!, 'development')
    await act(async () => {
      document.querySelector<HTMLInputElement>('[data-testid="annotation-draft-pin-width"]')?.click()
      document.querySelector<HTMLInputElement>('[data-testid="annotation-draft-pin-strokes"]')?.click()
      setFormValue(document.querySelector('textarea') as HTMLTextAreaElement, 'Check stroke & radius')
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
    })

    const saved = ed.state.doc.reviews?.[0]
    expect(saved?.properties).toEqual(['width', 'strokes'])
    expect(saved?.pinnedProperties).toEqual(['width', 'strokes'])
    expect(formatPinnedPropertyValue(rect, 'strokes')).toBe('2px #112233')

    // 2. ReviewsPanel: strokes has checkbox + formatted value; unpinning width & pinning cornerRadius/opacity syncs BOTH fields;
    // switching General -> Development preserves structured category object & colored dot badge.
    await act(async () => { root?.render(<ReviewsPanel editor={ed} />) })
    expect(document.querySelector('[data-testid="annotation-pin-strokes"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="annotation-chip-strokes"]')?.textContent).toBe('描边: 2px #112233')

    await act(async () => {
      document.querySelector<HTMLInputElement>('[data-testid="annotation-pin-width"]')?.click()
      document.querySelector<HTMLInputElement>('[data-testid="annotation-pin-cornerRadius"]')?.click()
      document.querySelector<HTMLInputElement>('[data-testid="annotation-pin-opacity"]')?.click()
    })
    const updated = ed.state.doc.reviews?.[0]
    expect(updated?.pinnedProperties).toEqual(['strokes', 'cornerRadius', 'opacity'])
    expect(updated?.properties).toEqual(['strokes', 'cornerRadius', 'opacity'])

    const panelCatSelect = document.querySelector<HTMLButtonElement>('[data-testid="annotation-category-select"]')
    expect(document.querySelector('select[data-testid="annotation-category-select"]')).toBeNull()
    await chooseAppSelect(panelCatSelect!, 'general')
    await chooseAppSelect(panelCatSelect!, 'development')
    expect(typeof ed.state.doc.reviews?.[0].category).toBe('object')
    const badge = document.querySelector('[data-testid="annotation-category-badge"]')
    expect(badge?.textContent).toContain('开发')
    expect(badge?.querySelector('i')).not.toBeNull()

    // 3. DevInspector reads updated pinned properties (no stale width) and displays localized category + colored dot.
    ed.select([rect.id])
    await act(async () => {
      root?.render(<DevInspector editor={ed} document={ed.state.doc} page={ed.state.page} selection={ed.state.selection} locale="zh-CN" />)
    })
    const devBadge = document.querySelector('[data-testid="annotation-category-badge"]')
    expect(devBadge?.textContent).toContain('开发')
    expect(devBadge?.textContent).not.toContain('development')
    expect(devBadge?.querySelector('i')).not.toBeNull()
    const devPinned = document.querySelector('[data-testid="annotation-pinned-properties"]')?.textContent ?? ''
    expect(devPinned).toContain('strokes: 2px')
    expect(devPinned).toContain('cornerRadius: 12px')
    expect(devPinned).toContain('opacity: 80%')
    expect(devPinned).not.toContain('width:')
  })
})

describe('#5066 English i18n', () => {
  test('translates floating text toolbar Mixed placeholders and prototype action delete aria-label in EN', async () => {
    expect(translateProfessional('混合', 'en')).toBe('Mixed')
    expect(translateProfessional('删除动作', 'en')).toBe('Delete action')

    interfacePreference.set({ locale: 'en', uiMode: 'figma' })

    // 1. DesignTools prototype-action-delete aria-label in English.
    const protoDoc = blank('ProtoI18n')
    protoDoc.schemaVersion = 39
    const f1 = node('frame', 0, 0, 200, 200)
    const f2 = node('frame', 300, 0, 200, 200)
    protoDoc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    protoDoc.pages[0].children = [f1.id, f2.id]
    protoDoc.prototype = {
      interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id }] }] },
    }
    const protoEd = makeEditor(protoDoc)
    protoEd.select([f1.id])
    await act(async () => {
      root?.render(<DesignTools editor={protoEd} initialTab="prototype" embedded onClose={() => {}} />)
    })
    expect(document.querySelector('[data-testid="prototype-action-delete"]')?.getAttribute('aria-label')).toBe('Delete action')

    // 2. CanvasTextEditor floating toolbar font-size & font-weight placeholders show "Mixed" in EN.
    const textDoc = blank('MixedTextEN')
    textDoc.schemaVersion = 39
    const layer = node('text', 0, 0, 240, 48)
    layer.text = 'Hello text'
    layer.fontSize = 16
    layer.textStyle = defaultTextStyle()
    layer.textRuns = [
      { start: 0, end: 5, fontSize: 20, weight: 700 },
      { start: 5, end: 10, fontSize: 12, weight: 400 },
    ]
    textDoc.nodes[layer.id] = layer
    textDoc.pages[0].children = [layer.id]
    const textEd = makeEditor(textDoc)
    textEd.select([layer.id])

    await act(async () => {
      root?.render(
        <CanvasTextEditor
          node={layer}
          document={textEd.state.doc}
          editor={textEd}
          matrix={[1, 0, 0, 1, 0, 0]}
          onClose={() => {}}
          onPreview={() => {}}
        />,
      )
    })
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea).not.toBeNull()
    await act(async () => {
      textarea?.setSelectionRange(0, 10)
      textarea?.dispatchEvent(new Event('select', { bubbles: true }))
    })
    await flush()

    const sizeInput = document.querySelector<HTMLInputElement>('input[aria-label="Selected text size"]')
    const weightInput = document.querySelector<HTMLInputElement>('input[aria-label="Selected text weight"]')
    expect(sizeInput?.value).toBe('')
    expect(sizeInput?.placeholder).toBe('Mixed')
    expect(weightInput?.value).toBe('')
    expect(weightInput?.placeholder).toBe('Mixed')
  })
})
