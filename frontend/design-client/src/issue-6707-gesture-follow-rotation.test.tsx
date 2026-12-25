// Mounted Canvas + real Editor/WASM + DOM preview regressions for #6707 (Defects 2 & 3) and #6521 (Defect 1).
// Only the KernelSurface render boundary is doubled; no physical GPU or Electron timing claims.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { around, boxPoints, rotate, scene, translate } from './geometry'
import { mountGestureFollow } from './gesture-follow'
import { mountGroupDragPreview } from './group-drag-preview'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, paint, uid, type DesignDocument, type DesignNode } from './model'
import {
  mountRotationComposite,
  mountRotationSource,
  rotationCompositeFits,
  rotationCompositePlan,
  rotationSourcePlan,
} from './rotation-source-preview'
import { shortcutPreference } from './shortcut-preference'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { installTestGlobals } from './test-dom'

const boundary = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  hold: false,
  withReadyCanvas: true,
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
            computeBackend: 'cpu',
            preview: false,
            gpuOverlay: false,
          })
        }
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return (
        <div className="kernel-presentation" data-presentation-ready="true" data-testid="surface-boundary">
          {boundary.withReadyCanvas && <canvas width={1000} height={800} style={{ width: '1000px', height: '800px' }} />}
        </div>
      )
    },
  }
})

function fakeRect(width: number, height: number): DOMRect {
  return { left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0, toJSON() {} } as DOMRect
}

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

function turn(point: { x: number; y: number }, center: { x: number; y: number }, degrees: number) {
  const rad = (degrees * Math.PI) / 180
  const cos = Math.cos(rad), sin = Math.sin(rad)
  return {
    x: center.x + (point.x - center.x) * cos - (point.y - center.y) * sin,
    y: center.y + (point.x - center.x) * sin + (point.y - center.y) * cos,
  }
}

describe('#6707 & #6521 preview-layer contracts (DOM + real WASM)', () => {
  let domEnv: ReturnType<typeof installCanvasGestureDom>

  beforeEach(() => {
    domEnv = installCanvasGestureDom()
    installTestGlobals({
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1', zIndex: '0' }),
    })
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(
      ((kind: string) => (kind === '2d' ? makeFake2dContext() : null)) as unknown as HTMLCanvasElement['getContext'],
    )
  })

  afterEach(() => {
    domEnv.dom.window.close()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test('#6521 Defect 1: mountGestureFollow.reclaim() resets holding=false, restores polygon and reconceals SVG feedback', () => {
    const host = document.createElement('div')
    host.innerHTML =
      '<div class="kernel-presentation" data-presentation-ready="true"><canvas width="200" height="200"></canvas></div>' +
      '<svg><polygon data-testid="canvas-selection-outline"></polygon><rect data-testid="rotate-corner-1"></rect></svg>'
    document.body.append(host)
    const boundsSpy = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(fakeRect(200, 200))
    try {
      const layer = mountGestureFollow(host, {
        box: { x: 20, y: 20, width: 60, height: 40 },
        view: { x: 0, y: 0, zoom: 1 },
        corners: boxPoints({ x: 20, y: 20, width: 60, height: 40 }),
        ids: ['n1'],
        hole: '#ffffff',
        drawSelection: true,
      })
      expect(layer).not.toBeNull()
      const outline = host.querySelector<SVGElement>('[data-testid="canvas-selection-outline"]')!
      const handle = host.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
      const followPoly = host.querySelector<SVGPolygonElement>('[data-testid="gesture-follow"] polygon')!

      expect(outline.style.visibility).toBe('hidden')
      expect(handle.style.visibility).toBe('hidden')

      layer!.place(around({ x: 50, y: 40 }, rotate(25)), { x: 80, y: 20 }, 25)
      layer!.holdForCommit()
      expect(layer!.holding).toBe(true)
      expect(followPoly.style.display).toBe('none')
      expect(outline.style.visibility).toBe('')
      expect(handle.style.visibility).toBe('')

      // Reclaiming for an immediate 2nd rotation must clear holding, show polygon, and hide document chrome again.
      layer!.reclaim?.()
      expect(layer!.holding).toBe(false)
      expect(followPoly.style.display).toBe('')
      expect(outline.style.visibility).toBe('hidden')
      expect(handle.style.visibility).toBe('hidden')

      layer!.destroy()
      expect(outline.style.visibility).toBe('')
      expect(handle.style.visibility).toBe('')
    } finally {
      boundsSpy.mockRestore()
      host.remove()
    }
  })

  test('#6707 Defect 2.1: mountRotationSource, mountRotationComposite and mountGroupDragPreview restore SVG handles on hold and skip reconceal while holding', () => {
    const doc = blank('Hold handles')
    doc.pages[0].background = '#ffffff'
    const rect = node('rectangle', 20, 20, 60, 40)
    rect.fills = [paint('#3366ff')]
    const ell = node('ellipse', 20, 20, 60, 40)
    ell.fills = [paint('#ff3366')]
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]

    const makeHost = () => {
      const host = document.createElement('div')
      host.innerHTML =
        '<div class="kernel-presentation" data-presentation-ready="true"><canvas width="200" height="200"></canvas></div>' +
        '<svg><polygon data-testid="canvas-selection-outline"></polygon><rect data-testid="resize-0"></rect><rect data-testid="rotate-corner-1"></rect></svg>'
      document.body.append(host)
      vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(fakeRect(200, 200))
      return host
    }

    // 1. mountRotationSource
    {
      const host = makeHost()
      const plan = rotationSourcePlan({
        node: rect, world: rect.transform, others: [], center: { x: 50, y: 40 }, degrees: 20,
        pageBackground: '#ffffff', documentSpace: 'srgb', parent: null,
        grid: false, checkerboard: false, pixelPreview: false,
      })!
      const layer = mountRotationSource(host, {
        plan, view: { x: 0, y: 0, zoom: 1 }, viewport: { width: 200, height: 200 },
        corners: boxPoints({ x: 20, y: 20, width: 60, height: 40 }),
        drawSelection: true, sizeLabel: '60 × 40', ids: [rect.id],
      })!
      const handle = host.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
      expect(handle.style.visibility).toBe('hidden')
      layer.place(around({ x: 50, y: 40 }, rotate(20)), { x: 80, y: 20 }, 20)
      layer.holdForCommit()
      expect(handle.style.visibility).toBe('')
      expect(host.querySelector<SVGElement>('[data-testid="rotation-source-size"]')?.style.display).toBe('none')
      layer.reconceal(host)
      expect(handle.style.visibility).toBe('')
      layer.waitFor(doc)
      expect(handle.style.visibility).toBe('')
      layer.reconceal(host)
      expect(handle.style.visibility).toBe('')
      layer.reclaim?.()
      expect(handle.style.visibility).toBe('hidden')
      expect(host.querySelector<SVGElement>('[data-testid="rotation-source-size"]')?.style.display).toBe('')
      layer.destroy()
      host.remove()
    }

    // 2. mountRotationComposite
    {
      const host = makeHost()
      const doc2 = blank('Composite hold')
      doc2.pages[0].background = '#ffffff'
      doc2.nodes = { [ell.id]: ell }
      doc2.pages[0].children = [ell.id]
      const plan = rotationCompositePlan({
        document: doc2, pageId: doc2.pages[0].id, ids: [ell.id], entries: scene(doc2, doc2.pages[0].id),
      })!
      const layer = mountRotationComposite(host, {
        plan, view: { x: 0, y: 0, zoom: 1 }, viewport: { width: 200, height: 200 },
        corners: boxPoints({ x: 20, y: 20, width: 60, height: 40 }),
        drawSelection: true, sizeLabel: '60 × 40', ids: [ell.id],
      })!
      const handle = host.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
      expect(handle.style.visibility).toBe('hidden')
      layer.holdForCommit()
      expect(handle.style.visibility).toBe('')
      expect(host.querySelector<SVGElement>('[data-testid="rotation-composite-outline"]')?.style.display).toBe('none')
      layer.reconceal(host)
      expect(handle.style.visibility).toBe('')
      layer.reclaim?.()
      expect(handle.style.visibility).toBe('hidden')
      expect(host.querySelector<SVGElement>('[data-testid="rotation-composite-outline"]')?.style.display).toBe('')
      layer.destroy()
      host.remove()
    }

    // 3. mountGroupDragPreview
    {
      const host = makeHost()
      const layer = mountGroupDragPreview(host, {
        plan: { sprites: [{ box: { x: 20, y: 20, width: 40, height: 20 }, clip: null }], stationary: [] },
        view: { x: 0, y: 0, zoom: 1 },
        corners: boxPoints({ x: 20, y: 20, width: 40, height: 20 }),
        ids: ['g1'], drawSelection: true,
      })!
      const handle = host.querySelector<SVGElement>('[data-testid="resize-0"]')!
      expect(handle.style.visibility).toBe('hidden')
      layer.place(translate(100, 0), { x: 0, y: 0 })
      layer.holdForCommit()
      expect(handle.style.visibility).toBe('')
      layer.reconceal(host)
      expect(handle.style.visibility).toBe('')
      layer.reclaim?.()
      expect(handle.style.visibility).toBe('hidden')
      layer.place(translate(20, 0), { x: 0, y: 0 })
      const sprite = host.querySelector<HTMLCanvasElement>('[data-testid="group-drag-preview"] canvas')!
      expect(sprite.style.transform).toBe('translate(120px, 0px)')
      layer.destroy()
      host.remove()
    }
  })

  test('#6707 Defect 3: rotationCompositePlan & rotationCompositeFits reject lower ellipse sweeping into upper sibling 5px away', () => {
    const doc = blank('Swept collision')
    doc.pages[0].background = '#ffffff'
    const lower = node('ellipse', 0, 0, 100, 100)
    const upper = node('rectangle', 105, 0, 100, 100)
    doc.nodes = { [lower.id]: lower, [upper.id]: upper }
    doc.pages[0].children = [lower.id, upper.id]
    const entries = scene(doc, doc.pages[0].id)
    const center = { x: 50, y: 50 }

    // Safe at 0° and 5° (max right edge at 5° is 50 + 50*(cos5+sin5) ≈ 104.17 < 105).
    const plan0 = rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [lower.id], entries, center, degrees: 0 })
    expect(plan0).not.toBeNull()
    expect(rotationCompositeFits(plan0!, around(center, rotate(5)))).toBe(true)

    // At 45° (max right edge 50 + 70.71 = 120.71 > 105): MUST fail closed just like Rust rotationSourcePlan!
    expect(rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [lower.id], entries, center, degrees: 45 })).toBeNull()
    expect(rotationCompositePlan({
      document: doc, pageId: doc.pages[0].id, ids: [lower.id], entries, center, matrix: around(center, rotate(45)),
    })).toBeNull()
    expect(rotationCompositeFits(plan0!, around(center, rotate(45)))).toBe(false)

    // Mounted composite layer rejects colliding 2nd angle via canPlace (including after reclaim).
    const host = document.createElement('div')
    host.innerHTML = '<div class="kernel-presentation" data-presentation-ready="true"><canvas width="300" height="300"></canvas></div>'
    document.body.append(host)
    const boundsSpy = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(fakeRect(300, 300))
    try {
      const layer = mountRotationComposite(host, {
        plan: plan0!,
        view: { x: 50, y: 50, zoom: 1 },
        viewport: { width: 300, height: 300 },
        corners: boxPoints({ x: 0, y: 0, width: 100, height: 100 }),
        drawSelection: true,
        ids: [lower.id],
      })!
      expect(layer.canPlace?.(around(center, rotate(5)))).toBe(true)
      expect(layer.canPlace?.(around(center, rotate(45)))).toBe(false)
      layer.place(around(center, rotate(5)), { x: 100, y: 50 }, 5)
      layer.holdForCommit()
      layer.reclaim?.()
      // Cumulative 5° + 40° = 45° hits upper sibling -> must reject!
      expect(layer.canPlace?.(around(center, rotate(40)))).toBe(false)
      layer.destroy()
    } finally {
      boundsSpy.mockRestore()
      host.remove()
    }
  })
})

describe('#6707 mounted Canvas continuous-gesture & lifecycle regressions', () => {
  let domEnv: ReturnType<typeof installCanvasGestureDom>
  let root: Root
  let mount: HTMLDivElement
  let editor: Editor
  let errors: unknown[][]

  beforeEach(() => {
    boundary.props = null
    boundary.hold = false
    boundary.withReadyCanvas = true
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
    editor = new Editor(blank())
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

  function pointer(type: string, x: number, y: number, target: Element = host(), options: MouseEventInit = {}) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0,
      buttons: type === 'pointerup' ? 0 : 1, ...options,
    })
    Object.defineProperties(event, {
      pointerId: { value: 21 }, isPrimary: { value: true }, pointerType: { value: 'mouse' },
    })
    target.dispatchEvent(event)
    return event
  }

  async function flushFrames() {
    await act(async () => {
      for (let pass = 0; pass < 4 && domEnv.frames.size > 0; pass++) {
        const batch = [...domEnv.frames.values()]
        domEnv.frames.clear()
        for (const fn of batch) fn(performance.now())
        for (let i = 0; i < 6; i++) await Promise.resolve()
      }
    })
  }

  async function mountScene(nodes: DesignNode[], opts: { roots?: string[]; extraPage?: boolean } = {}) {
    const doc = blank('Canvas 6707')
    doc.pages[0].background = '#ffffff'
    doc.rasterProfile = 'figma'
    doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
    doc.pages[0].children = opts.roots ?? nodes.map(n => n.id)
    if (opts.extraPage) doc.pages.push({ ...structuredClone(doc.pages[0]), id: uid(), name: 'Page 2', children: [] })
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, pixelGrid: false, grid: false, snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await flushFrames()
    host().focus()
    return editor.state.doc
  }

  test('#6707 Defect 2.1 & 2.2: held rotation keeps handles usable, releases on selecting B, and continues smoothly from 30° to 60°', async () => {
    const a = node('rectangle', 100, 100, 100, 80)
    a.fills = [paint('#3b82f6')]
    const b = node('rectangle', 360, 100, 90, 60)
    b.fills = [paint('#ef4444')]
    await mountScene([a, b])
    await act(async () => editor.select([a.id]))
    await flushFrames()

    // Hold presentation so 1st release enters the hold state.
    boundary.hold = true
    const center = { x: 150, y: 140 }
    const handle1 = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
    const start1 = { x: Number(handle1.dataset.anchorX), y: Number(handle1.dataset.anchorY) }
    const at30 = turn(start1, center, 30)

    await act(async () => pointer('pointerdown', start1.x, start1.y, handle1))
    await act(async () => pointer('pointermove', at30.x, at30.y))
    await flushFrames()
    expect(mount.querySelector('[data-testid="rotation-source-preview"]')).not.toBeNull()
    await act(async () => pointer('pointerup', at30.x, at30.y))
    await flushFrames()

    // Defect 2.1: During hold, A's handles are restored immediately (not hidden) and size pill is hidden.
    expect(mount.querySelector('[data-testid="rotation-source-preview"]')).not.toBeNull()
    const handleAfter1 = mount.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
    expect(handleAfter1.style.visibility).not.toBe('hidden')

    // Defect 2.2: Immediately continue rotating from 30° -> 60° while held!
    // Must reclaim mountRotationSource instead of failing axisAlignedBox and dropping!
    const start2 = { x: Number(handleAfter1.dataset.anchorX), y: Number(handleAfter1.dataset.anchorY) }
    const at60 = turn(start2, center, 30)
    await act(async () => pointer('pointerdown', start2.x, start2.y, handleAfter1))
    await act(async () => pointer('pointermove', at60.x, at60.y))
    await flushFrames()
    const paintEl = mount.querySelector<HTMLElement>('[data-testid="rotation-source-paint"]')
    expect(paintEl, 'continued rotation from 30° must reclaim mountRotationSource').not.toBeNull()
    const match = paintEl!.style.transform.match(/matrix\(([^)]+)\)/)
    expect(match).not.toBeNull()
    const [m0, m1] = match![1].split(',').map(Number)
    expect(Math.atan2(m1, m0) * 180 / Math.PI).toBeCloseTo(60, 1)

    await act(async () => pointer('pointerup', at60.x, at60.y))
    await flushFrames()
    const committedT = editor.state.doc.nodes[a.id].transform
    expect(Math.atan2(committedT[1], committedT[0]) * 180 / Math.PI).toBeCloseTo(60, 1)

    // Defect 2.1: Selecting B during hold retires A's held preview and leaves B's outline & handles visible!
    expect(mount.querySelector('[data-testid="rotation-source-preview"]')).not.toBeNull()
    await act(async () => editor.select([b.id]))
    await flushFrames()
    expect(mount.querySelector('[data-testid="rotation-source-preview"]')).toBeNull()
    for (const el of mount.querySelectorAll<SVGElement>('[data-testid="canvas-selection-outline"],[data-testid="rotate-corner-1"]')) {
      expect(el.style.visibility).not.toBe('hidden')
    }
  })

  test('#6707 Defect 2.3: group drag accumulates follow-up drag (100+20=120px) and drops stale 0° preview on immediate rotation', async () => {
    const left = node('rectangle', 40, 80, 50, 40)
    const right = node('rectangle', 110, 80, 50, 40)
    await mountScene([left, right])
    await act(async () => editor.select([left.id, right.id]))
    await flushFrames()

    boundary.hold = true
    // First drag: +100px
    await act(async () => pointer('pointerdown', 60, 100))
    await act(async () => pointer('pointermove', 160, 100))
    await flushFrames()
    const preview1 = mount.querySelector('[data-testid="group-drag-preview"]')
    expect(preview1).not.toBeNull()
    expect(preview1!.querySelector('canvas')!.style.transform).toBe('translate(100px, 0px)')
    await act(async () => pointer('pointerup', 160, 100))
    await flushFrames()
    expect(mount.querySelector('[data-testid="group-drag-preview"]')).not.toBeNull()

    // Second drag while held: +20px -> cumulative 120px (never jumps back to 20px!)
    await act(async () => pointer('pointerdown', 160, 100))
    await act(async () => pointer('pointermove', 180, 100))
    await flushFrames()
    const preview2 = mount.querySelector('[data-testid="group-drag-preview"]')
    expect(preview2).not.toBeNull()
    expect(preview2!.querySelector('canvas')!.style.transform).toBe('translate(120px, 0px)')
    await act(async () => pointer('pointerup', 180, 100))
    await flushFrames()
    expect(mount.querySelector('[data-testid="group-drag-preview"]')).not.toBeNull()

    // Immediately initiate rotation while group-drag-preview is held -> stale 0° ghost MUST be dropped!
    const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
    const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
    const pt = turn(start, { x: 220, y: 100 }, 25)
    await act(async () => pointer('pointerdown', start.x, start.y, handle))
    await act(async () => pointer('pointermove', pt.x, pt.y))
    await flushFrames()
    expect(mount.querySelector('[data-testid="group-drag-preview"]')).toBeNull()
    await act(async () => pointer('pointerup', pt.x, pt.y))
    await flushFrames()
    expect(mount.querySelector('[data-testid="group-drag-preview"]')).toBeNull()
  })

  test.each(['page-switch', 'layout-switch', 'load-doc', 'post-release-esc', 'camera-pan', 'window-blur'] as const)(
    '#6707 Defect 2.4: held gestureFollow drops cleanly on %s',
    async (trigger) => {
      const rect = node('rectangle', 100, 100, 100, 80)
      rect.fills = [paint('#3b82f6')]
      await mountScene([rect], { extraPage: true })
      await act(async () => editor.select([rect.id]))
      await flushFrames()

      boundary.hold = true
      const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
      const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }
      const pt = turn(start, { x: 150, y: 140 }, 25)
      await act(async () => pointer('pointerdown', start.x, start.y, handle))
      await act(async () => pointer('pointermove', pt.x, pt.y))
      await flushFrames()
      await act(async () => pointer('pointerup', pt.x, pt.y))
      await flushFrames()
      expect(mount.querySelector('[data-testid="rotation-source-preview"]')).not.toBeNull()

      if (trigger === 'page-switch') {
        await act(async () => editor.set({ page: editor.state.doc.pages[1].id }))
      } else if (trigger === 'layout-switch') {
        await act(async () => {
          interfacePreference.set({ uiMode: 'sketch' })
          root.render(<Canvas editor={editor} />)
        })
      } else if (trigger === 'load-doc') {
        const nextDoc = blank('Replacement doc')
        await act(async () => { editor.load(nextDoc) })
      } else if (trigger === 'post-release-esc') {
        await act(async () => {
          host().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
        })
      } else if (trigger === 'camera-pan') {
        await act(async () => { editor.setViewFromCommand({ x: 80, y: 40, zoom: 1.5 }) })
      } else if (trigger === 'window-blur') {
        await act(async () => { window.dispatchEvent(new Event('blur')) })
      }
      await flushFrames()
      expect(mount.querySelector('[data-testid="rotation-source-preview"]')).toBeNull()
    },
  )

  test('#6707 Defect 3 (mounted): rotating lower ellipse 45° near upper sibling drops composite preview to prevent z-order inversion', async () => {
    const lower = node('ellipse', 100, 100, 100, 100)
    lower.fills = [paint('#3b82f6')]
    const upper = node('rectangle', 205, 100, 100, 100)
    upper.fills = [paint('#ef4444')]
    await mountScene([lower, upper])
    await act(async () => editor.select([lower.id]))
    await flushFrames()

    const center = { x: 150, y: 150 }
    const handle = mount.querySelector<HTMLElement>('[data-testid="rotate-corner-1"]')!
    const start = { x: Number(handle.dataset.anchorX), y: Number(handle.dataset.anchorY) }

    await act(async () => pointer('pointerdown', start.x, start.y, handle))
    // 5° stays clear of upper sibling (x=205) -> composite preview mounts.
    const at5 = turn(start, center, 5)
    await act(async () => pointer('pointermove', at5.x, at5.y))
    await flushFrames()
    expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).not.toBeNull()

    // Sweeping to 45° collides with upper sibling -> composite preview MUST unmount immediately!
    const at45 = turn(start, center, 45)
    await act(async () => pointer('pointermove', at45.x, at45.y))
    await flushFrames()
    expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()

    await act(async () => pointer('pointerup', at45.x, at45.y))
    await flushFrames()
    expect(mount.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()
  })

  test('#6707 Defect 2.4 (mounted): window.blur clears heldCreation ghost while exact presentation is pending', async () => {
    await mountScene([])
    await act(async () => editor.set({ tool: 'rectangle' }))
    await flushFrames()
    boundary.hold = true

    await act(async () => pointer('pointerdown', 120, 120))
    await act(async () => pointer('pointermove', 220, 200))
    await flushFrames()
    await act(async () => pointer('pointerup', 220, 200))
    await flushFrames()
    expect(mount.querySelector('[data-testid="creation-fill"]')).not.toBeNull()

    await act(async () => { window.dispatchEvent(new Event('blur')) })
    await flushFrames()
    expect(mount.querySelector('[data-testid="creation-fill"]')).toBeNull()
  })

  test.each(['escape', 'window-blur', 'pointercancel'] as const)(
    '#6707 Defect 2.4 (mounted): %s clears active stackDrop insertion indicator',
    async (cancelTrigger) => {
      const stack = node('frame', 60, 60, 320, 120)
      stack.layout = {
        ...defaultLayout(),
        mode: 'horizontal',
        gap: 12,
        padding: [12, 12, 12, 12],
      }
      const c1 = node('rectangle', 12, 12, 60, 60)
      const c2 = node('rectangle', 84, 12, 60, 60)
      const c3 = node('rectangle', 156, 12, 60, 60)
      stack.children = [c1.id, c2.id, c3.id]
      await mountScene([stack, c1, c2, c3], { roots: [stack.id] })
      await act(async () => editor.select([c1.id]))
      await flushFrames()

      // Hold presentation so layout reorder enters live preview with stackDrop indicator visible.
      await act(async () => pointer('pointerdown', 100, 100))
      await act(async () => pointer('pointermove', 220, 100))
      await flushFrames()
      expect(mount.querySelector('[data-testid="stack-insertion-indicator"]')).not.toBeNull()

      if (cancelTrigger === 'escape') {
        await act(async () => {
          host().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
        })
      } else if (cancelTrigger === 'window-blur') {
        await act(async () => { window.dispatchEvent(new Event('blur')) })
      } else {
        await act(async () => pointer('pointercancel', 220, 100))
      }
      await flushFrames()
      expect(mount.querySelector('[data-testid="stack-insertion-indicator"]')).toBeNull()
    },
  )

  test('#6707 Defect 2.4 (mounted): edgeAutoScroll drops stale-camera gestureFollow when panning during drag', async () => {
    const rect = node('rectangle', 80, 100, 80, 60)
    rect.fills = [paint('#3b82f6')]
    await mountScene([rect])
    await act(async () => editor.select([rect.id]))
    await flushFrames()

    const beforeView = { ...editor.state.view }
    await act(async () => pointer('pointerdown', 120, 130))
    await act(async () => pointer('pointermove', 160, 130))
    await flushFrames()
    expect(mount.querySelector('[data-testid="gesture-follow"]')).not.toBeNull()

    // Move pointer into the right-edge autoscroll zone (host width is 1000px).
    await act(async () => pointer('pointermove', 995, 130))
    await flushFrames()
    // Drive the edge autoscroll rAF step so camera pans while dragging.
    await flushFrames()
    expect(editor.effectiveView().x).not.toBe(beforeView.x)
    expect(mount.querySelector('[data-testid="gesture-follow"]')).toBeNull()

    await act(async () => pointer('pointerup', 995, 130))
    await flushFrames()
  })
})
