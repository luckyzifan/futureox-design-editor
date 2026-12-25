// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createClip, recordPropertyKeyframe, type Easing } from './animation'
import { AnimationPanel, AnimationPreview, EasingControls } from './AnimationPanel'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const {
  mockClientInstances,
  mockRender,
  mockSave,
  mockProbe,
  mockEncode,
  mockVideoAvailable,
} = vi.hoisted(() => ({
  mockClientInstances: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
  mockRender: vi.fn(async () => ({
    bytes: Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
      0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
      0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
      0x0d, 0x0a, 0x2d, 0xb4,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]),
    width: 1,
    height: 1,
  })),
  mockSave: vi.fn(async () => 'saved' as const),
  mockProbe: vi.fn(async () => ({
    ok: true as const,
    bridge: {
      status: async () => ({ status: 'ok' as const, available: true }),
      encode: vi.fn(async () => ({ status: 'ok' as const, bytes: new Uint8Array([1, 2, 3]), mime: 'video/mp4' })),
    },
  })),
  mockEncode: vi.fn(async () => ({ status: 'ok' as const, bytes: new Uint8Array([1, 2, 3]), mime: 'video/mp4' })),
  mockVideoAvailable: { value: true },
}))

vi.mock('./kernel/client', () => ({
  KernelClient: class {
    render = mockRender
    dispose = vi.fn()
    constructor() {
      mockClientInstances.push({ dispose: this.dispose })
    }
  },
}))

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => <div data-testid="mock-kernel-surface" />,
}))

vi.mock('./motion-export-delivery', () => ({
  saveMotionExportBlob: mockSave,
  probeDesktopVideoEncode: mockProbe,
}))

vi.mock('./desktop', () => ({
  desktopBridge: () =>
    mockVideoAvailable.value
      ? { version: 1, videoEncode: { status: async () => ({ status: 'ok' as const, available: true }), encode: mockEncode } }
      : undefined,
}))

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function pointer(
  type: string,
  init: { clientX?: number; clientY?: number; button?: number; pointerId?: number; isPrimary?: boolean } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  })
  Object.defineProperty(event, 'pointerId', { configurable: true, value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { configurable: true, value: init.isPrimary ?? true })
  return event
}

async function mount(element: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(element) })
  await act(async () => { await Promise.resolve() })
}

function makeAnimatedEditor() {
  const doc = blank('Issue 6496')
  const rect = node('rectangle', 20, 40, 100, 80)
  rect.name = 'Hero'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const clip = createClip(doc, doc.pages[0].id, [rect.id])
  clip.name = 'MoveClip'
  const basePose = structuredClone(clip.tracks[0].keyframes[0].value)
  clip.tracks[0].keyframes = [
    { timeMs: 0, easing: { kind: 'linear' }, value: basePose },
    { timeMs: 500, easing: { kind: 'linear' }, value: { ...structuredClone(basePose), opacity: 0.5 } },
    { timeMs: 1000, easing: { kind: 'linear' }, value: { ...structuredClone(basePose), opacity: 0.2 } },
  ]
  recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 400, { kind: 'linear' }, false)
  doc.animations = [clip]
  const editor = new Editor(doc)
  editor.select([rect.id])
  editors.push(editor)
  return { editor, rect, clip }
}

async function flushUntil(check: () => boolean, limit = 300) {
  for (let i = 0; i < limit && !check(); i++) {
    await act(async () => { await Promise.resolve() })
  }
  return check()
}

beforeEach(() => {
  mockClientInstances.length = 0
  mockRender.mockClear()
  mockSave.mockClear()
  mockProbe.mockClear()
  mockEncode.mockClear()
  mockVideoAvailable.value = true
  Element.prototype.scrollTo = () => {}
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.releasePointerCapture = () => {}
  SVGElement.prototype.setPointerCapture = () => {}
  SVGElement.prototype.releasePointerCapture = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.innerHTML = ''
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
})

test('#6496 EasingControls ignores right-click drag, cleans up on lostpointercapture/blur/Escape, prevents yMax runaway, and clamps mass<=0', async () => {
  const changes: Easing[] = []
  await mount(
    <EasingControls
      value={{ kind: 'cubic', x1: 0.25, y1: 0.1, x2: 0.5, y2: 1 }}
      onChange={next => changes.push(next)}
    />,
  )

  const svg = document.querySelector<SVGSVGElement>('[data-testid="easing-curve-svg"]')!
  const p2 = document.querySelector<SVGCircleElement>('[data-testid="easing-handle-p2"]')!
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 180, height: 120, right: 180, bottom: 120, x: 0, y: 0, toJSON() {},
  })

  // 1. Right-click & non-primary pointer do NOT start dragging.
  await act(async () => {
    p2.dispatchEvent(pointer('pointerdown', { clientX: 90, clientY: 36, button: 2, pointerId: 1 }))
    svg.dispatchEvent(pointer('pointermove', { clientX: 140, clientY: 10, pointerId: 1 }))
  })
  expect(p2.getAttribute('aria-valuetext')).toBe('0.5, 1')
  expect(changes).toHaveLength(0)

  await act(async () => {
    p2.dispatchEvent(pointer('pointerdown', { clientX: 90, clientY: 36, button: 0, pointerId: 2, isPrimary: false }))
    svg.dispatchEvent(pointer('pointermove', { clientX: 140, clientY: 10, pointerId: 2 }))
  })
  expect(p2.getAttribute('aria-valuetext')).toBe('0.5, 1')

  // 2. Dynamic yMax runaway check: jittering near top grid line stays bounded, NEVER spiraling to 3.0.
  await act(async () => {
    p2.dispatchEvent(pointer('pointerdown', { clientX: 90, clientY: 36, button: 0, pointerId: 3 }))
  })
  for (let i = 0; i < 20; i++) {
    const clientY = i % 2 === 0 ? 20 : 19
    await act(async () => {
      p2.dispatchEvent(pointer('pointermove', { clientX: 90, clientY, pointerId: 3 }))
    })
  }
  const [, yStr] = (p2.getAttribute('aria-valuetext') ?? '').split(',').map(s => s.trim())
  const yAfterJitter = Number(yStr)
  expect(yAfterJitter).toBeGreaterThan(1.2)
  expect(yAfterJitter).toBeLessThan(1.4)

  // Mismatched pointerId is ignored.
  await act(async () => {
    p2.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 110, pointerId: 88 }))
  })
  expect(Number((p2.getAttribute('aria-valuetext') ?? '').split(',')[1])).toBeCloseTo(yAfterJitter, 2)

  // Escape cancels drag cleanly and stops hover-sticking.
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(changes).toHaveLength(0)
  expect(p2.getAttribute('aria-valuetext')).toBe('0.5, 1')
  await act(async () => {
    svg.dispatchEvent(pointer('pointermove', { clientX: 150, clientY: 10, pointerId: 3 }))
  })
  expect(p2.getAttribute('aria-valuetext')).toBe('0.5, 1')

  // lostpointercapture & window.blur cancel drag cleanly with zero hover-sticking.
  for (const cleanup of ['lostpointercapture', 'blur'] as const) {
    await act(async () => {
      p2.dispatchEvent(pointer('pointerdown', { clientX: 90, clientY: 36, button: 0, pointerId: 4 }))
      p2.dispatchEvent(pointer('pointermove', { clientX: 130, clientY: 50, pointerId: 4 }))
    })
    expect(p2.getAttribute('aria-valuetext')).not.toBe('0.5, 1')
    await act(async () => {
      if (cleanup === 'lostpointercapture') p2.dispatchEvent(pointer('lostpointercapture', { pointerId: 4 }))
      else window.dispatchEvent(new Event('blur'))
    })
    expect(p2.getAttribute('aria-valuetext')).toBe('0.5, 1')
    await act(async () => {
      svg.dispatchEvent(pointer('pointermove', { clientX: 150, clientY: 80, pointerId: 4 }))
    })
    expect(p2.getAttribute('aria-valuetext')).toBe('0.5, 1')
    expect(changes).toHaveLength(0)
  }

  // 3. Cubic input buffers keystrokes (no per-character undo spam) and clamps out-of-range x1=5 -> 1.
  const x1Input = document.querySelector<HTMLInputElement>('input[aria-label="Control point X1"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(x1Input, '5')
    x1Input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(changes).toHaveLength(0)
  expect(x1Input.getAttribute('aria-invalid')).toBe('true')
  await act(async () => {
    x1Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({ kind: 'cubic', x1: 1 })

  // 4. Spring inputs validate/clamp mass <= 0 and stiffness <= 0.
  await act(async () => {
    root!.render(
      <EasingControls
        value={{ kind: 'spring', mass: 1, stiffness: 200, damping: 20, velocity: 0 }}
        onChange={next => changes.push(next)}
      />,
    )
  })
  const massInput = document.querySelector<HTMLInputElement>('input[aria-label="Mass"]')!
  const stiffInput = document.querySelector<HTMLInputElement>('input[aria-label="Stiffness"]')!
  const beforeSpring = changes.length
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(massInput, '0')
    massInput.dispatchEvent(new Event('input', { bubbles: true }))
    massInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  const massResult = changes[beforeSpring]
  expect(massResult.kind).toBe('spring')
  if (massResult.kind === 'spring') expect(massResult.mass).toBeGreaterThan(0)

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(massInput, '-1')
    massInput.dispatchEvent(new Event('input', { bubbles: true }))
    massInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  const negMassResult = changes.at(-1)!
  if (negMassResult.kind === 'spring') expect(negMassResult.mass).toBeGreaterThan(0)

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(stiffInput, '-100')
    stiffInput.dispatchEvent(new Event('input', { bubbles: true }))
    stiffInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  const stiffResult = changes.at(-1)!
  if (stiffResult.kind === 'spring') expect(stiffResult.stiffness).toBeGreaterThan(0)
})

test('#6496 Timeline ruler scrub, track keyframe drag, and property keyframe drag clean up on lostpointercapture/blur/Escape and filter pointerId', async () => {
  const { editor, rect } = makeAnimatedEditor()
  const samples: Array<{ clipId: string; timeMs: number } | null> = []
  await mount(<AnimationPanel editor={editor} onPreviewSample={s => samples.push(s)} onClose={() => {}} />)

  const laneRect = { left: 0, top: 0, width: 200, height: 22, right: 200, bottom: 22, x: 0, y: 0, toJSON() {} }
  const ruler = document.querySelector<HTMLElement>('[data-testid="timeline-ruler-lane"]')!
  const trackLane = document.querySelector<HTMLElement>(`[data-testid="lane-${rect.id}"]`)!
  const propLane = document.querySelector<HTMLElement>(`[data-testid="lane-${rect.id}-opacity"]`)!
  vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(laneRect)
  vi.spyOn(trackLane, 'getBoundingClientRect').mockReturnValue(laneRect)
  vi.spyOn(propLane, 'getBoundingClientRect').mockReturnValue(laneRect)

  // Ruler: right-click ignored.
  await act(async () => {
    ruler.dispatchEvent(pointer('pointerdown', { clientX: 100, button: 2, pointerId: 1 }))
  })
  expect(samples.filter(Boolean)).toHaveLength(0)

  // Ruler: mismatched pointerId ignored, lostpointercapture stops hover-scrubbing.
  await act(async () => {
    ruler.dispatchEvent(pointer('pointerdown', { clientX: 60, button: 0, pointerId: 5 }))
  })
  expect(samples.filter(Boolean).at(-1)?.timeMs).toBe(300)
  await act(async () => {
    ruler.dispatchEvent(pointer('pointermove', { clientX: 180, pointerId: 99 }))
  })
  expect(samples.filter(Boolean).at(-1)?.timeMs).toBe(300)
  await act(async () => {
    ruler.dispatchEvent(pointer('lostpointercapture', { pointerId: 5 }))
    ruler.dispatchEvent(pointer('pointermove', { clientX: 160, pointerId: 5 }))
  })
  expect(samples.filter(Boolean).at(-1)?.timeMs).toBe(300)

  // Ruler: Escape cancels scrub and restores initial time.
  await act(async () => {
    ruler.dispatchEvent(pointer('pointerdown', { clientX: 140, button: 0, pointerId: 6 }))
  })
  expect(samples.filter(Boolean).at(-1)?.timeMs).toBe(700)
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(samples.filter(Boolean).at(-1)?.timeMs).toBe(300)
  await act(async () => {
    ruler.dispatchEvent(pointer('pointermove', { clientX: 180, pointerId: 6 }))
  })
  expect(samples.filter(Boolean).at(-1)?.timeMs).toBe(300)

  // Track keyframe drag: lostpointercapture, blur, and Escape cancel without committing.
  const beforeVersion = editor.state.version
  const kf500 = () => document.querySelector<HTMLButtonElement>('button[aria-label="Hero 500ms"]')!
  for (const mode of ['lostpointercapture', 'blur', 'escape'] as const) {
    await act(async () => {
      kf500().dispatchEvent(pointer('pointerdown', { clientX: 100, button: 0, pointerId: 10 }))
      kf500().dispatchEvent(pointer('pointermove', { clientX: 140, pointerId: 10 }))
    })
    expect(document.querySelector('button[aria-label="Hero 700ms"]')).not.toBeNull()
    await act(async () => {
      if (mode === 'lostpointercapture') {
        document.querySelector<HTMLButtonElement>('button[aria-label="Hero 700ms"]')!
          .dispatchEvent(pointer('lostpointercapture', { pointerId: 10 }))
      } else if (mode === 'blur') {
        window.dispatchEvent(new Event('blur'))
      } else {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      }
    })
    expect(kf500()).not.toBeNull()
    // Subsequent pointermove does not stick.
    await act(async () => {
      kf500().dispatchEvent(pointer('pointermove', { clientX: 160, pointerId: 10 }))
    })
    expect(kf500()).not.toBeNull()
    expect(editor.state.version).toBe(beforeVersion)
  }

  // Property channel keyframe drag: lostpointercapture & Escape cancel cleanly.
  const propKf = () => document.querySelector<HTMLButtonElement>('button[aria-label="Hero opacity 400ms"]')!
  await act(async () => {
    propKf().dispatchEvent(pointer('pointerdown', { clientX: 80, button: 0, pointerId: 12 }))
    propKf().dispatchEvent(pointer('pointermove', { clientX: 120, pointerId: 12 }))
  })
  expect(document.querySelector('button[aria-label="Hero opacity 600ms"]')).not.toBeNull()
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label="Hero opacity 600ms"]')!
      .dispatchEvent(pointer('lostpointercapture', { pointerId: 12 }))
  })
  expect(propKf()).not.toBeNull()
  await act(async () => {
    propKf().dispatchEvent(pointer('pointermove', { clientX: 160, pointerId: 12 }))
  })
  expect(propKf()).not.toBeNull()
  expect(editor.state.version).toBe(beforeVersion)

  // Switching clip mid-drag resets active drag state cleanly.
  const secondClip = createClip(editor.state.doc, editor.state.page, [rect.id])
  secondClip.name = 'SecondClip'
  await act(async () => {
    editor.change('add second clip', draft => {
      draft.animations = [...(draft.animations ?? []), secondClip]
    })
  })
  await act(async () => {
    kf500().dispatchEvent(pointer('pointerdown', { clientX: 100, button: 0, pointerId: 15 }))
    kf500().dispatchEvent(pointer('pointermove', { clientX: 150, pointerId: 15 }))
  })
  expect(document.querySelector('button[aria-label="Hero 750ms"]')).not.toBeNull()
  const clipTrigger = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Current animation"]')!
  await act(async () => { clipTrigger.click() })
  const secondOption = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${secondClip.id}"]`)!
  await act(async () => { secondOption.click() })
  const afterSwitchVersion = editor.state.version
  // Moving/releasing old pointerId after switching clips must not commit a stale move.
  const newClipKf = document.querySelector<HTMLButtonElement>('button[aria-label="Hero 1000ms"]')!
  await act(async () => {
    newClipKf.dispatchEvent(pointer('pointermove', { clientX: 60, pointerId: 15 }))
    newClipKf.dispatchEvent(pointer('pointerup', { clientX: 60, pointerId: 15 }))
  })
  expect(editor.state.version).toBe(afterSwitchVersion)
})

test('#6496 AnimationPreview slider ignores right-click and cleans up on blur; exportOfflineRaster & exportPanelBinary guard against re-entrancy worker leaks', async () => {
  const { editor, clip } = makeAnimatedEditor()

  // 1. Preview slider right-click does not pause playback or hang global listeners.
  const addSpy = vi.spyOn(window, 'addEventListener')
  const removeSpy = vi.spyOn(window, 'removeEventListener')
  await mount(<AnimationPreview document={editor.state.doc} clip={clip} onClose={() => {}} />)

  const playButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Play')!
  await act(async () => { playButton.click() })
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].some(b => b.textContent === 'Pause')).toBe(true)

  const slider = document.querySelector<HTMLInputElement>('input[type="range"][aria-label="Preview time"]')!
  const beforeAdds = addSpy.mock.calls.filter(c => c[0] === 'pointerup').length
  await act(async () => {
    slider.dispatchEvent(pointer('pointerdown', { button: 2, pointerId: 1 }))
  })
  // Still playing and no global pointerup listener added.
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].some(b => b.textContent === 'Pause')).toBe(true)
  expect(addSpy.mock.calls.filter(c => c[0] === 'pointerup').length).toBe(beforeAdds)

  // Left-click pauses for scrub, and window.blur finishes scrub and removes listeners.
  await act(async () => {
    slider.dispatchEvent(pointer('pointerdown', { button: 0, pointerId: 2 }))
  })
  expect(addSpy.mock.calls.filter(c => c[0] === 'blur').length).toBeGreaterThan(0)
  await act(async () => { window.dispatchEvent(new Event('blur')) })
  expect(removeSpy.mock.calls.filter(c => c[0] === 'blur').length).toBeGreaterThan(0)

  // 2. Rapid double-click on AnimationPreview exportOfflineRaster creates only ONE KernelClient and disposes it.
  let releaseSave: (() => void) | undefined
  mockSave.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { releaseSave = resolve })
    return 'saved'
  })
  const gifBtn = document.querySelector<HTMLButtonElement>('[data-testid="preview-export-gif"]')!
  await act(async () => {
    gifBtn.click()
    gifBtn.click()
  })
  expect(await flushUntil(() => mockSave.mock.calls.length === 1)).toBe(true)
  expect(mockClientInstances).toHaveLength(1)
  releaseSave?.()
  expect(await flushUntil(() => mockClientInstances[0].dispose.mock.calls.length === 1)).toBe(true)

  // 3. Rapid double-click on AnimationPanel exportPanelBinary (MP4 across async probe) creates only ONE KernelClient and disposes it.
  await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  mockClientInstances.length = 0
  mockSave.mockClear()
  mockProbe.mockClear()

  let releaseProbe: (() => void) | undefined
  mockProbe.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { releaseProbe = resolve })
    return {
      ok: true as const,
      bridge: {
        status: async () => ({ status: 'ok' as const, available: true }),
        encode: mockEncode,
      },
    }
  })

  await mount(<AnimationPanel editor={editor} onClose={() => {}} />)
  const mp4Btn = document.querySelector<HTMLButtonElement>('[data-testid="export-animation-mp4"]')!
  expect(mp4Btn).not.toBeNull()
  await act(async () => {
    mp4Btn.click()
    mp4Btn.click()
  })
  expect(mockProbe).toHaveBeenCalledTimes(1)
  releaseProbe?.()
  expect(await flushUntil(() => mockClientInstances.length === 1 && mockClientInstances[0].dispose.mock.calls.length === 1)).toBe(true)
  expect(mockClientInstances).toHaveLength(1)
})

test('#6496 animation.css reserves safe horizontal lane inset for 0s/1s keyframes and full vertical scrolling for curve presets', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/animation.css'), 'utf8')
  const parsed = postcss.parse(css)
  const declValue = (selector: string, prop: string) => {
    let found: string | undefined
    const target = selector.replace(/\s+/g, ' ').trim()
    parsed.walkRules(rule => {
      if (rule.selector.replace(/\s+/g, ' ').trim() !== target) return
      rule.walkDecls(decl => { if (decl.prop === prop) found = decl.value })
    })
    return found
  }

  // Timeline lane reserves >= 8px horizontal margin so 0%/100% rotated 10px diamonds never clip.
  const laneMargin = declValue('.animation-track-lane', 'margin-inline')
  expect(laneMargin).toBeDefined()
  expect(Number.parseFloat(laneMargin!)).toBeGreaterThanOrEqual(8)

  // Side curve panel scrolls cleanly with bottom padding, non-shrinking children, and unconstrained preset width.
  expect(declValue('.animation-dock-side', 'overflow-y')).toBe('auto')
  expect(declValue('.animation-dock-side', 'padding')).toContain('12px')
  expect(declValue('.animation-dock-side > *', 'flex')).toBe('0 0 auto')
  expect(declValue('.animation-dock-side .animation-curve-presets', 'max-width')).toBe('none')
})
