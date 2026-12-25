// Mounted Canvas + real Editor/WASM regressions for #6564 (Defects 2 & 3).
// Only the KernelSurface render boundary is doubled; no physical GPU or Electron claims.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignNode } from './model'
import { shortcutPreference } from './shortcut-preference'
import { installTestGlobals } from './test-dom'

const boundary = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  hold: false,
  backend: 'webgpu' as 'cpu' | 'webgpu',
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      boundary.props = props
      useLayoutEffect(() => {
        if (!boundary.hold) {
          props.onPresentation?.({
            ...props,
            epoch: props.presentationEpoch ?? 0,
            pixelRatio: 1,
            managed: false,
            computeBackend: boundary.backend,
            preview: false,
            gpuOverlay: boundary.backend === 'webgpu',
          })
        }
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return (
        <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
          <canvas width={1000} height={800} style={{ width: '1000px', height: '800px' }} />
        </div>
      )
    },
  }
})

function makeFake2dContext(): CanvasRenderingContext2D {
  return {
    scale() {},
    drawImage() {},
    clearRect() {},
    setTransform() {},
    fillRect() {},
    putImageData() {},
    getImageData: (_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4).fill(255),
      width,
      height,
      colorSpace: 'srgb' as const,
    }),
  } as unknown as CanvasRenderingContext2D
}

describe('#6564 mounted Canvas WebGPU edgeAutoScroll & mouse-drag + touch-pinch regressions', () => {
  let domEnv: ReturnType<typeof installCanvasGestureDom>
  let root: Root
  let mount: HTMLDivElement
  let editor: Editor
  let errors: unknown[][]

  beforeEach(() => {
    boundary.props = null
    boundary.hold = false
    boundary.backend = 'webgpu'
    domEnv = installCanvasGestureDom()
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    installTestGlobals({
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1', zIndex: '0' }),
    })
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(
      ((kind: string) => (kind === '2d' ? makeFake2dContext() : null)) as unknown as HTMLCanvasElement['getContext'],
    )
    errors = []
    const origError = console.error.bind(console)
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      errors.push(args)
      origError(...args)
    })
    localStorage.clear()
    interfacePreference.reset()
    shortcutPreference.reset()
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma', reducedMotion: true })
    shortcutPreference.set('figma-like')
    editor = new Editor(blank('Issue 6564'))
    mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    editor.dispose()
    interfacePreference.reset()
    shortcutPreference.reset()
    mount.remove()
    domEnv.dom.window.close()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    expect(errors).toEqual([])
  })

  const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

  const pointer = (
    type: string,
    x: number,
    y: number,
    opts: { pointerId?: number; pointerType?: string; isPrimary?: boolean; button?: number; buttons?: number } = {},
  ) => {
    const pointerType = opts.pointerType ?? 'mouse'
    const buttons = opts.buttons ?? (type === 'pointerup' || type === 'pointercancel' ? 0 : 1)
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: opts.button ?? 0,
      buttons,
    })
    Object.defineProperties(event, {
      pointerId: { value: opts.pointerId ?? 1 },
      pointerType: { value: pointerType },
      isPrimary: { value: opts.isPrimary ?? true },
    })
    host().dispatchEvent(event)
  }

  const flushFrame = async () => {
    await act(async () => {
      const batch = [...domEnv.frames.values()]
      domEnv.frames.clear()
      for (const fn of batch) fn(performance.now())
      for (let i = 0; i < 4; i += 1) await Promise.resolve()
    })
  }

  async function mountScene(nodes: DesignNode[]) {
    const doc = blank('Issue 6564 Scene')
    for (const item of nodes) doc.nodes[item.id] = item
    doc.pages[0].children = nodes.map(item => item.id)
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
    })
    await flushFrame()
  }

  test('#6564 Defect 2: edgeAutoScroll accumulates across frames during marquee and layer drag even when WebGPU presented.view lags', async () => {
    const rect = node('rectangle', 100, 100, 80, 60)
    rect.fills = [paint('#3b82f6')]
    await mountScene([rect])

    // Freeze WebGPU presented.view at { x: 0, y: 0, zoom: 1 } to reproduce frame lag.
    boundary.hold = true

    // 1. Marquee drag into the right edge auto-scroll zone (viewport width = 1000).
    await act(async () => pointer('pointerdown', 400, 300))
    await act(async () => pointer('pointermove', 420, 300))
    await flushFrame()
    await act(async () => pointer('pointermove', 995, 300))
    // Flush queued pointermove to arm edgeAutoScroll.
    await flushFrame()

    const marqueeXs: number[] = []
    for (let tick = 0; tick < 5; tick += 1) {
      await flushFrame()
      marqueeXs.push(editor.effectiveView().x)
    }
    expect(marqueeXs[0]).toBeLessThan(0)
    for (let i = 1; i < marqueeXs.length; i += 1) {
      expect(marqueeXs[i]).toBeLessThan(marqueeXs[i - 1])
    }
    expect(marqueeXs[4]).toBeLessThanOrEqual(marqueeXs[0] * 4)

    await act(async () => pointer('pointerup', 995, 300))
    await flushFrame()

    // 2. Reset camera and test layer move drag under lagging WebGPU presented.view.
    boundary.hold = false
    await act(async () => {
      editor.set({ view: { x: 0, y: 0, zoom: 1 } })
      editor.select([rect.id])
    })
    await flushFrame()
    boundary.hold = true

    await act(async () => pointer('pointerdown', 140, 130))
    await act(async () => pointer('pointermove', 170, 130))
    await flushFrame()
    await act(async () => pointer('pointermove', 995, 130))
    // Flush queued pointermove to arm edgeAutoScroll.
    await flushFrame()

    const moveXs: number[] = []
    for (let tick = 0; tick < 5; tick += 1) {
      await flushFrame()
      moveXs.push(editor.effectiveView().x)
    }
    expect(moveXs[0]).toBeLessThan(0)
    for (let i = 1; i < moveXs.length; i += 1) {
      expect(moveXs[i]).toBeLessThan(moveXs[i - 1])
    }
    expect(moveXs[4]).toBeLessThanOrEqual(moveXs[0] * 4)

    await act(async () => pointer('pointerup', 995, 130))
    await flushFrame()
  })

  test('#6564 Defect 3: mouse drag stays locked to cursor during concurrent two-finger touch pinch zoom', async () => {
    const rect = node('rectangle', 100, 100, 80, 60)
    rect.fills = [paint('#3b82f6')]
    await mountScene([rect])
    await act(async () => editor.select([rect.id]))
    await flushFrame()

    // Start mouse drag at (140, 130) (center of rect at x=100, y=100) and drag right +50px -> x=150
    await act(async () => pointer('pointerdown', 140, 130, { pointerId: 1, pointerType: 'mouse', isPrimary: true }))
    await act(async () => pointer('pointermove', 190, 130, { pointerId: 1, pointerType: 'mouse', isPrimary: true }))
    await flushFrame()
    const xBeforePinch = editor.state.doc.nodes[rect.id].transform[4]
    expect(xBeforePinch).toBeCloseTo(150, 2)

    // Two-finger touch pinch centered at the mouse cursor (190, 130), spreading 2x -> zoom = 2
    await act(async () => {
      pointer('pointerdown', 140, 130, { pointerId: 10, pointerType: 'touch', isPrimary: false })
      pointer('pointerdown', 240, 130, { pointerId: 11, pointerType: 'touch', isPrimary: false })
    })
    await act(async () => {
      pointer('pointermove', 90, 130, { pointerId: 10, pointerType: 'touch', isPrimary: false })
      pointer('pointermove', 290, 130, { pointerId: 11, pointerType: 'touch', isPrimary: false })
    })
    await flushFrame()
    expect(editor.effectiveView().zoom).toBeCloseTo(2, 2)

    // Release touch pinch while mouse drag continues
    await act(async () => {
      pointer('pointerup', 90, 130, { pointerId: 10, pointerType: 'touch', isPrimary: false })
      pointer('pointerup', 290, 130, { pointerId: 11, pointerType: 'touch', isPrimary: false })
    })
    await flushFrame()

    // Move mouse +100 screen px right at zoom=2 -> must advance +50 world px (NOT +100!)
    await act(async () => pointer('pointermove', 290, 130, { pointerId: 1, pointerType: 'mouse', isPrimary: true }))
    await flushFrame()
    const xAfterMove = editor.state.doc.nodes[rect.id].transform[4]
    expect(xAfterMove - xBeforePinch).toBeCloseTo(50, 2)

    // Commit on mouse release and verify final persisted position matches
    await act(async () => pointer('pointerup', 290, 130, { pointerId: 1, pointerType: 'mouse', isPrimary: true }))
    await flushFrame()
    expect(editor.state.doc.nodes[rect.id].transform[4]).toBeCloseTo(200, 2)
  })
})
