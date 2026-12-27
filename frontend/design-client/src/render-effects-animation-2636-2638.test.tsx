// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { clampKeyframeTime, createClip, recordKeyframe, type Keyframe } from './animation'
import { AnimationPlayback } from './animation-orchestrator'
import { AnimationPreview } from './AnimationPanel'
import { setProgressiveRadius } from './blur-settings'
import { Editor } from './engine'
import { ExportPanel } from './ExportPanel'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { MeshGradientEditor } from './MeshGradientEditor'
import {
  blank,
  defaultImageAdjust,
  defaultPatternTile,
  effect,
  node,
  paint,
  validateDocument,
  type Paint,
} from './model'
import { PaintEditor, preparePaintForKind } from './PaintEditor'
import { PendingEditContext } from './pending-edit-context'
import { defaultMeshGradient } from './mesh-gradient'
import { kernelNoiseFillPreset } from './kernel/picking'
import { validate_document_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { motionClipExportDurationMs, motionPreviewTimes } from './motion-video'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./kernel/Surface', () => ({
  KernelSurface: ({ width, height, animation }: { width: number; height: number; animation?: { timeMs: number } }) => (
    <div
      data-testid="mock-kernel-surface"
      data-width={width}
      data-height={height}
      data-time={animation?.timeMs ?? 0}
    />
  ),
}))

const mockRender = vi.fn(async () => ({
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
  width: 640,
  height: 360,
}))

vi.mock('./kernel/client', () => ({
  KernelClient: class {
    render = mockRender
    dispose = vi.fn()
  },
}))

const { mockEncode, mockVideo } = vi.hoisted(() => ({
  mockEncode: vi.fn(async (_req: { format: 'mp4' | 'webm'; fps: number; frames: Uint8Array[] }) => ({
    status: 'ok' as const,
    mime: 'video/mp4',
    bytes: new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]),
  })),
  // interface-preference reads desktopBridge during module initialization.
  mockVideo: { available: false },
}))

vi.mock('./desktop', () => ({
  desktopBridge: () =>
    mockVideo.available
      ? {
          version: 1,
          videoEncode: {
            status: async () => ({ status: 'ok' as const, available: true }),
            encode: mockEncode,
          },
        }
      : undefined,
}))

function makePointerEvent(
  type: string,
  init: MouseEventInit & { pointerId?: number } = {},
): Event {
  const { pointerId = 1, ...mouseInit } = init
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...mouseInit })
  Object.defineProperty(event, 'pointerId', { value: pointerId })
  return event
}

const cleanupCallbacks: (() => void)[] = []

afterEach(() => {
  while (cleanupCallbacks.length) cleanupCallbacks.pop()?.()
  mockRender.mockClear()
  mockEncode.mockClear()
  mockVideo.available = false
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

function mountElement(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  const unmount = () => {
    act(() => {
      root.unmount()
    })
    host.remove()
  }
  cleanupCallbacks.push(unmount)
  return { host, root, unmount }
}

describe('#2636 Animation timeline, scrubber, and video export regressions', () => {
  test('clampKeyframeTime stays non-negative and strictly ordered even when neighbors are <20ms apart', () => {
    const kf = (timeMs: number) => ({ timeMs, value: {}, easing: { kind: 'linear' } }) as Keyframe
    expect(clampKeyframeTime([kf(0), kf(5), kf(8)], 1, 6, 1000)).toBe(6)
    expect(clampKeyframeTime([kf(0), kf(5), kf(8)], 1, -50, 1000)).toBeGreaterThan(0)
    expect(clampKeyframeTime([kf(0), kf(5), kf(8)], 1, 999, 1000)).toBeLessThan(8)
    const mid = clampKeyframeTime([kf(100), kf(102), kf(104)], 1, 103, 1000)
    expect(mid).toBeGreaterThan(100)
    expect(mid).toBeLessThan(104)
    expect(clampKeyframeTime([kf(0), kf(5)], 0, 100, 1000)).toBeGreaterThanOrEqual(0)
  })

  test('AnimationPlayback.endScrub stays at scrubbed time without snapping to 0 or 100%', () => {
    const p = new AnimationPlayback({ durationMs: 1000, repeat: 'loop' })
    p.start(0)
    expect(p.tick(300)).toMatchObject({ state: 'PLAYING', timeMs: 300 })
    expect(p.beginScrub()).toBe(true)
    expect(p.setScrubProgress(0.42)).toMatchObject({ state: 'SCRUB', timeMs: 420 })
    expect(p.endScrub(420, true)).toBe(true)
    expect(p.state).toBe('PLAYING')
    expect(p.timeMs).toBe(420)
    // Continues playing smoothly forward instead of settling to 0/1000.
    expect(p.tick(520)).toMatchObject({ state: 'PLAYING', timeMs: 520, ended: null })
  })

  test('AnimationPreview scrubber holds released time, releases on window pointerup, wraps loop readout, and snaps odd dimensions to even', async () => {
    const origRO = globalThis.ResizeObserver
    let roCallback: ResizeObserverCallback | null = null
    class StubRO {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb
      }
      observe() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = StubRO as unknown as typeof ResizeObserver
    cleanupCallbacks.push(() => {
      globalThis.ResizeObserver = origRO
    })

    const doc = blank('scrub-test')
    const rect = node('rectangle', 0, 0, 80, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    clip.repeat = 'loop'
    clip.durationMs = 1000
    recordKeyframe(doc, clip, [rect.id], 1000, { kind: 'linear' })
    doc.animations = [clip]

    mockVideo.available = true

    const { host } = mountElement(
      <AnimationPreview document={doc} clip={clip} onClose={() => {}} />,
    )
    await act(async () => {
      await Promise.resolve()
    })

    // Odd ResizeObserver contentRect snaps down to even pixels.
    act(() => {
      roCallback?.(
        [{ contentRect: { width: 801, height: 451 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      )
    })
    const surface = host.querySelector('[data-testid="mock-kernel-surface"]')!
    expect(surface.getAttribute('data-width')).toBe('800')
    expect(surface.getAttribute('data-height')).toBe('450')

    // Start playing, then scrub to 400ms and release pointer OUTSIDE slider (on window).
    const playBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === '播放')!
    act(() => {
      playBtn.click()
    })
    const slider = host.querySelector<HTMLInputElement>('input[aria-label="预览时间"]')!
    const readout = host.querySelector<HTMLOutputElement>('output[aria-label="当前动画时间"]')!

    act(() => {
      slider.dispatchEvent(makePointerEvent('pointerdown'))
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(slider, '400')
      slider.dispatchEvent(new Event('input', { bubbles: true }))
      slider.dispatchEvent(new Event('change', { bubbles: true }))
      window.dispatchEvent(makePointerEvent('pointerup'))
    })

    // Slider stays at 400ms (never snaps back to 0 or 1000) and loop stays playing.
    expect(Number(slider.value)).toBe(400)
    expect(readout.textContent).toBe('400 ms')
    const pauseBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === '暂停')
    expect(pauseBtn).toBeTruthy()

    // FPS selector is available and exports with chosen FPS.
    expect(host.querySelector('select[aria-label="视频帧率"]')).toBeNull()
    const fpsSelect = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="视频帧率"]')!
    await act(async () => { fpsSelect.click() })
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
      .map((option) => Number(option.dataset.value))).toEqual([12, 24, 30, 60])
    await act(async () => { fpsSelect.click() })
  })

  test('ExportPanel lets the user pick among multiple page clips, choose FPS, and exports full alternate cycles', async () => {
    const doc = blank('multi-clip-export')
    const rect = node('rectangle', 0, 0, 80, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clipA = createClip(doc, doc.pages[0].id, [rect.id])
    clipA.name = 'Clip A'
    clipA.durationMs = 1000
    const clipB = createClip(doc, doc.pages[0].id, [rect.id])
    clipB.name = 'Clip B Alternate'
    clipB.durationMs = 1000
    clipB.repeat = 'alternate'
    doc.animations = [clipA, clipB]

    mockVideo.available = true
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:mock-motion')
    URL.revokeObjectURL = vi.fn()
    cleanupCallbacks.push(() => {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    })

    const editor = new Editor(doc)
    cleanupCallbacks.push(() => editor.dispose())

    const { host } = mountElement(<ExportPanel editor={editor} onClose={() => {}} />)
    await act(async () => {
      await Promise.resolve()
    })

    const clipTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="导出动画片段"]')!
    expect(clipTrigger).toBeTruthy()
    await act(async () => { clipTrigger.click() })
    const clipOptions = [...host.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="导出动画片段"] [role="option"]')]
    expect(clipOptions.map(o => o.textContent)).toEqual(['Clip A', 'Clip B Alternate'])
    await act(async () => { clipOptions.find(o => o.getAttribute('data-value') === clipB.id)!.click() })
    const fpsTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="视频帧率"]')!
    await act(async () => { fpsTrigger.click() })
    await act(async () => { host.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="视频帧率"] [role="option"][data-value="30"]')!.click() })

    const mp4Btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'MP4')!
    await act(async () => {
      mp4Btn.click()
      for (let i = 0; i < 65; i++) await Promise.resolve()
    })

    expect(mockEncode).toHaveBeenCalledTimes(1)
    const callArg = mockEncode.mock.calls[0][0]
    expect(callArg.fps).toBe(30)
    // Alternate clip (duration 1000ms) exports full 2000ms round-trip @ 30fps = 60 frames.
    expect(callArg.frames.length).toBe(motionPreviewTimes(motionClipExportDurationMs(clipB), 30).length)
    expect(callArg.frames.length).toBe(60)
  })
})

describe('#2637 Inspector Figma drop shadow showShadowBehindNode wiring', () => {
  test('imported .fig showShadowBehindNode: false renders unchecked and toggles showShadowBehindNode cleanly', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('figma-shadow-behind')
    const box = node('rectangle', 10, 10, 100, 100)
    const sh = effect('shadow')
    sh.showShadowBehindNode = false
    box.effects = [sh]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = new Editor(doc)
    editor.select([box.id])
    cleanupCallbacks.push(() => editor.dispose())

    const { host } = mountElement(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )

    const shadowTrigger = host.querySelector<HTMLButtonElement>('[data-testid="figma-effect-settings-trigger"]')!
    expect(shadowTrigger).toBeTruthy()
    act(() => { shadowTrigger.click() })

    const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="透明区域后显示"]')!
    expect(checkbox).toBeTruthy()
    expect(checkbox.checked).toBe(false)

    act(() => {
      checkbox.click()
    })
    expect(editor.state.doc.nodes[box.id].effects[0].showShadowBehindNode).toBe(true)
    expect(editor.state.doc.nodes[box.id].effects[0].shadowKnockout).toBeUndefined()

    act(() => {
      checkbox.click()
    })
    expect(editor.state.doc.nodes[box.id].effects[0].showShadowBehindNode).toBe(false)
    expect(editor.state.doc.nodes[box.id].effects[0].shadowKnockout).toBeUndefined()

    // Newly added Figma drop shadow defaults to showShadowBehindNode: false (Figma 126.13.5).
    const addTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="添加效果"]')!
    act(() => { addTrigger.click() })
    const shadowItem = document.querySelector<HTMLButtonElement>('.figma-effects-menu [data-effect-kind="shadow"]')!
    act(() => { shadowItem.click() })
    expect(editor.state.doc.nodes[box.id].effects[1].showShadowBehindNode).toBe(false)
  })
})

describe('#2638 Paint kind cleanup, progressive blur lowering, and mesh drag undo coalescing', () => {
  test('switching tiled, noise-preset, or color-adjusted image fills to solid/gradient/mesh strips incompatible fields and passes kernel validation', () => {
    const cases: Paint[] = [
      {
        ...paint('#ffffff', 'image'),
        image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        tile: defaultPatternTile(),
        adjust: { ...defaultImageAdjust(), exposure: 0.4 },
      },
      kernelNoiseFillPreset(),
    ]

    for (const source of cases) {
      for (const nextKind of ['solid', 'linear', 'radial', 'angular', 'diamond', 'mesh'] as const) {
        const cleaned = preparePaintForKind(source, nextKind)
        expect(cleaned.kind).toBe(nextKind)
        expect(cleaned.tile).toBeUndefined()
        expect(cleaned.adjust).toBeUndefined()
        expect(cleaned.video).toBeUndefined()
        expect(cleaned.image).toBeUndefined()
        if (nextKind === 'mesh') expect(cleaned.mesh).toBeDefined()
        else expect(cleaned.mesh).toBeUndefined()

        const doc = blank('paint-switch-2638')
        doc.schemaVersion = 38
        const rect = node('rectangle', 0, 0, 80, 80)
        rect.fills = [cleaned]
        doc.nodes[rect.id] = rect
        doc.pages[0].children = [rect.id]
        expect(() => validateDocument(doc)).not.toThrow()
        expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
      }
    }

    // Also test through PaintEditor UI dropdown from noise-preset -> solid.
    const doc = blank('paint-ui-2638')
    doc.schemaVersion = 25
    const rect = node('rectangle', 0, 0, 80, 80)
    rect.fills = [kernelNoiseFillPreset()]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    let latest: Paint = rect.fills[0]
    const { host } = mountElement(
      <PaintEditor value={latest} maxImagePixels={4096} onChange={(next) => { latest = next }} />,
    )
    const kindTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="填充类型"]')!
    act(() => { kindTrigger.click() })
    const solidOption = host.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="填充类型"] [role="option"][data-value="solid"]')!
    expect(solidOption).toBeTruthy()
    act(() => { solidOption.click() })
    expect(latest.kind).toBe('solid')
    expect(latest.tile).toBeUndefined()
    expect(latest.adjust).toBeUndefined()
    rect.fills = [latest]
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  test('setProgressiveRadius lowering from 1000px to 15px keeps non-zero blur in WASM renderer', () => {
    const blur = effect('blur')
    blur.radius = 4
    blur.gradientBlur = {
      start: [0, 0],
      end: [0, 100],
      startCount: 0,
      endCount: 4,
      smooth: true,
    }
    setProgressiveRadius(blur, 'endCount', 1000)
    expect(blur.radius * blur.gradientBlur.endCount).toBeCloseTo(1000, 3)

    // Lower back to 15px: previously left radius=15.625, endCount=0.96 (<1 => 0% blur!).
    setProgressiveRadius(blur, 'endCount', 15)
    expect(blur.radius).toBe(1)
    expect(blur.gradientBlur.endCount).toBe(15)
    expect(blur.gradientBlur.endCount).toBeGreaterThanOrEqual(1)

    // Verify in WASM VectorEngine that a sharp red square is actually blurred near its edge.
    const doc = blank('prog-blur-2638')
    doc.schemaVersion = 25
    const rect = node('rectangle', 20, 20, 60, 60)
    rect.fills = [paint('#ff0000', 'solid')]
    rect.effects = [blur]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(doc))
      const rgba = engine.render_rgba(
        JSON.stringify({
          pageId: doc.pages[0].id,
          width: 100,
          height: 100,
          view: { x: 0, y: 0, zoom: 1 },
          transparent: false,
          grid: false,
          rasterProfile: 'analytic',
        }),
      )
      // Sample just below the bottom edge (x=50, y=82): must show red blur bleed, not pure white!
      const idx = (82 * 100 + 50) * 4
      expect(rgba[idx + 1]).toBeLessThan(250)
      expect(rgba[idx + 2]).toBeLessThan(250)
    } finally {
      engine.free()
    }
  })

  test('MeshGradientEditor coalesces 50 pointermove drag steps into 1 atomic undo entry and aligns handles outside [0, 1]', () => {
    const doc = blank('mesh-undo-2638')
    doc.schemaVersion = 38
    const card = node('rectangle', 0, 0, 100, 100)
    card.fills = [{ ...paint('#4f46e5', 'mesh'), mesh: defaultMeshGradient() }]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]

    const editor = new Editor(doc)
    cleanupCallbacks.push(() => editor.dispose())
    const commitSpy = vi.fn()

    function Harness() {
      const mesh = editor.state.doc.nodes[card.id].fills[0].mesh!
      return (
        <MeshGradientEditor
          mesh={mesh}
          onChange={(next) => {
            commitSpy(next)
            editor.change('编辑网格渐变', (d) => {
              d.nodes[card.id].fills[0].mesh = next
            })
          }}
        />
      )
    }

    const { host, root } = mountElement(<Harness />)
    const pad = host.querySelector<HTMLDivElement>('[data-testid="mesh-gradient-pad"]')!
    vi.spyOn(pad, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 100,
      width: 200,
      height: 100,
      toJSON: () => ({}),
    } as DOMRect)

    const handle0 = host.querySelector<HTMLButtonElement>('[data-mesh-point="0"]')!
    act(() => {
      handle0.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 0, clientY: 0 }))
      for (let step = 1; step <= 50; step++) {
        const cx = -40 * (step / 50) // -> -0.2 (-20%)
        const cy = 120 * (step / 50) // -> 1.2 (120%)
        pad.dispatchEvent(makePointerEvent('pointermove', { pointerId: 1, clientX: cx, clientY: cy }))
      }
    })

    // Zero commits during the 50 pointermove frames!
    expect(commitSpy).toHaveBeenCalledTimes(0)
    // Live handle button reflects exact wireframe coordinates (-20%, 120%) without [0, 100] clamping!
    expect(handle0.style.left).toBe('-20%')
    expect(handle0.style.top).toBe('120%')
    const firstLine = pad.querySelector('svg line')!
    expect(firstLine.getAttribute('x1')).toBe('-20')
    expect(firstLine.getAttribute('y1')).toBe('120')

    // Single atomic commit on pointerup.
    act(() => {
      pad.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: -40, clientY: 120 }))
    })
    expect(commitSpy).toHaveBeenCalledTimes(1)
    expect(editor.state.doc.nodes[card.id].fills[0].mesh!.points[0].x).toBeCloseTo(-0.2, 3)
    expect(editor.state.doc.nodes[card.id].fills[0].mesh!.points[0].y).toBeCloseTo(1.2, 3)

    // Single undo restores the pre-drag position (0, 0).
    act(() => {
      editor.undo()
      root.render(<Harness />)
    })
    expect(editor.state.doc.nodes[card.id].fills[0].mesh!.points[0].x).toBeCloseTo(0, 3)
    expect(editor.state.doc.nodes[card.id].fills[0].mesh!.points[0].y).toBeCloseTo(0, 3)
  })
})
