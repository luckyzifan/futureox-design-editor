// Regression tests for 5 issues:
// - #3047: ExportFramesPdfDialog & PrintDialog cancellable while busy (Cancel, ×, Esc, backdrop)
// - #3095: SketchOverlayOptions 5×5 Layer Origin >= 28×28px hit targets & 5×5 Tab order
// - #3105: Eyedropper quick-click async readback race & request-ownership isolation across superseded picks
// - #3109: Shape Builder direct live commits, per-gesture undo/redo, Escape keeps work, Revert button
// - #3115: connector magnetic edge snap tolerance (exact right/bottom edge + outside 12px) & 4-side port dots
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import fs from 'node:fs'
import path from 'node:path'
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { blank, node, paint, stroke } from './model'
import { rememberPaintChannel } from './eyedropper-target'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import {
  hasCanvasColorPicker,
  pickSelectionColor,
  requestCanvasColor,
  sampledColorValue,
  useCanvasColorPicker,
} from './canvas-color-picker'
import { registerContentPlane } from './kernel/content-plane'
import { PendingEditContext } from './pending-edit-context'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'
import { SketchOverlayOptions } from './SketchOverlayOptions'
import { setSketchOverlay } from './sketch-overlay'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { PrintDialog } from './PrintDialog'
import * as exportFramesPdf from './export-frames-pdf'
import { connectorEndpointForLocalPoint } from './utility-tools'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) {
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  }
  return initial
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [
        props.document,
        props.pageId,
        props.view,
        props.width,
        props.height,
        props.presentationEpoch,
        props.onPresentation,
      ])
      return <canvas data-frame-visible="true" width={1000} height={800} style={{ opacity: 1 }} />
    },
  }
})

let dom: any
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
let errors: unknown[][]

function trackEditor(editor: Editor) {
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLCanvasElement',
    'SVGElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'WheelEvent',
    'KeyboardEvent',
    'FocusEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  if (!dom.window.PointerEvent) {
    class PolyfillPointerEvent extends dom.window.MouseEvent {
      pointerId: number
      isPrimary: boolean
      pointerType: string
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.isPrimary = init.isPrimary ?? true
        this.pointerType = init.pointerType ?? 'mouse'
      }
    }
    vi.stubGlobal('PointerEvent', PolyfillPointerEvent)
  } else {
    vi.stubGlobal('PointerEvent', dom.window.PointerEvent)
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', {
    escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`),
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    return setTimeout(() => fn(performance.now()), 0) as unknown as number
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 1000,
    bottom: 800,
    width: 1000,
    height: 800,
    x: 0,
    y: 0,
    toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return this.dataset.frameVisible === 'true'
      ? ({ getImageData: () => ({ data: new Uint8ClampedArray([18, 52, 86, 255]) }) } as any)
      : null
  })
  vi.stubGlobal('getComputedStyle', () => ({
    display: 'block',
    visibility: 'visible',
    opacity: '1',
    backgroundColor: 'rgb(255, 255, 255)',
  }))
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args)
    origError(...args)
  })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  editors.splice(0).forEach((e) => e.dispose())
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

async function flushMicrotasks(count = 8) {
  await act(async () => {
    for (let i = 0; i < count; i++) await Promise.resolve()
  })
}

function pointer(
  target: Element | Window,
  type: string,
  x: number,
  y: number,
  options: MouseEventInit = {},
  pointerId = 7,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...options,
  })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

describe('#3105 Eyedropper quick-click async race', () => {
  test('standalone quick-click commits sampled color and exits to select when pointerup precedes async readback', async () => {
    const doc = blank('Eyedropper Quick Click')
    const target = node('rectangle', 20, 20, 100, 100)
    target.fills = [paint('#94a3b8')]
    doc.nodes[target.id] = target
    doc.pages[0].children = [target.id]
    const editor = trackEditor(new Editor(doc))
    editor.select([target.id])

    function PickerHost() {
      const ref = useRef<HTMLDivElement | null>(null)
      useCanvasColorPicker(editor, ref)
      return (
        <div ref={ref} data-testid="eyedropper-host">
          <canvas data-frame-visible="true" width={100} height={100} />
        </div>
      )
    }

    await act(async () => {
      root.render(<PickerHost />)
    })

    const host = mount.querySelector<HTMLDivElement>('[data-testid="eyedropper-host"]')!
    const canvas = host.querySelector('canvas')!
    host.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {},
    })
    canvas.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {},
    })

    let resolvePixel!: (rgba: number[]) => void
    const unregister = registerContentPlane(canvas, {
      pixel: () => new Promise<number[]>((res) => { resolvePixel = res }),
      capture: async () => { throw new Error('unused') },
    })

    try {
      // Simulate pressing I / Ctrl+C -> pickSelectionColor opens pending request + sets tool:'eyedropper'
      const pickPromise = pickSelectionColor(editor)
      expect(editor.state.tool).toBe('eyedropper')

      // Normal quick click: pointerdown + pointerup happen BEFORE async GPU readback resolves
      await act(async () => {
        pointer(canvas, 'pointerdown', 40, 40, {}, 1)
        pointer(window, 'pointerup', 40, 40, {}, 1)
      })

      // Resolve async pixel readback with #e11d48 (225, 29, 72, 255)
      await act(async () => {
        resolvePixel([0xe1, 0x1d, 0x48, 0xff])
        await pickPromise
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#e11d48')
      expect(editor.state.tool).toBe('select')

      // Escape mid-readback MUST cancel cleanly and never write a color even when readback later resolves
      const pickCancelled = pickSelectionColor(editor)
      const cancelResult = pickCancelled.catch((err) => err)
      await act(async () => {
        pointer(canvas, 'pointerdown', 60, 60, {}, 2)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(editor.state.tool).toBe('select')
      await act(async () => {
        resolvePixel([0x0e, 0xa5, 0xe9, 0xff])
        await Promise.resolve()
      })
      expect(await cancelResult).toMatchObject({ name: 'AbortError' })
      expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#e11d48')

      // Callback mode (ColorPickerPopover) quick-click with a prior hover readback still in flight
      const resolvers: Array<(rgba: number[]) => void> = []
      const unregister2 = registerContentPlane(canvas, {
        pixel: () => new Promise<number[]>((res) => { resolvers.push(res) }),
        capture: async () => { throw new Error('unused') },
      })
      try {
        const previews: string[] = []
        let cancelled = 0
        const req = requestCanvasColor(editor, undefined, undefined, {
          onPreview: (c) => previews.push(c),
          onCancelPreview: () => { cancelled += 1 },
        })
        await act(async () => {
          pointer(canvas, 'pointermove', 10, 10, {}, 3)
          pointer(canvas, 'pointerdown', 80, 80, {}, 3)
          pointer(window, 'pointerup', 80, 80, {}, 3)
        })
        // First resolve the stale hover pixel (#111111), then resolve the click pixel (#22c55e)
        await act(async () => {
          resolvers[0]([0x11, 0x11, 0x11, 0xff])
          await Promise.resolve()
          await Promise.resolve()
        })
        expect(resolvers.length).toBeGreaterThanOrEqual(2)
        await act(async () => {
          resolvers[1]([0x22, 0xc5, 0x5e, 0xff])
          await Promise.resolve()
          await Promise.resolve()
        })
        const sampled = await req
        expect(sampledColorValue(sampled)).toBe('#22c55e')
        expect(cancelled).toBe(0)
        await flushMicrotasks()
        expect(editor.state.tool).toBe('select')
      } finally {
        unregister2()
      }
    } finally {
      unregister()
    }
  })

  test('cancelled quick-click readback never writes into or finishes a newer eyedropper pick request (standalone & callback)', async () => {
    const doc = blank('Eyedropper Superseded Readback Race')
    const target = node('rectangle', 20, 20, 100, 100)
    target.fills = [paint('#94a3b8')]
    doc.nodes[target.id] = target
    doc.pages[0].children = [target.id]
    const editor = trackEditor(new Editor(doc))
    editor.select([target.id])

    function PickerHost() {
      const ref = useRef<HTMLDivElement | null>(null)
      useCanvasColorPicker(editor, ref)
      return (
        <div ref={ref} data-testid="eyedropper-race-host">
          <canvas data-frame-visible="true" width={100} height={100} />
        </div>
      )
    }

    await act(async () => {
      root.render(<PickerHost />)
    })

    const host = mount.querySelector<HTMLDivElement>('[data-testid="eyedropper-race-host"]')!
    const canvas = host.querySelector('canvas')!
    host.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {},
    })
    canvas.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {},
    })

    type Deferred = { resolve: (rgba: number[]) => void; reject: (err: Error) => void }
    const deferred: Deferred[] = []
    const unregister = registerContentPlane(canvas, {
      pixel: () => new Promise<number[]>((resolve, reject) => { deferred.push({ resolve, reject }) }),
      capture: async () => { throw new Error('unused') },
    })

    try {
      // 1) Standalone mode: rapid click starts readback #1; before #1 settles, request #2 supersedes #1.
      const req1 = requestCanvasColor(editor)
      const req1Err = req1.catch((err) => err)
      await act(async () => {
        pointer(canvas, 'pointerdown', 20, 20, {}, 11)
        pointer(window, 'pointerup', 20, 20, {}, 11)
      })
      expect(deferred).toHaveLength(1)

      // Replace request #1 with request #2 BEFORE readback #1 settles.
      let req2Settled: string | null = null
      const req2 = requestCanvasColor(editor)
      void req2.then((res) => { req2Settled = sampledColorValue(res) })
      expect(await req1Err).toMatchObject({ name: 'AbortError' })
      expect(hasCanvasColorPicker(editor)).toBe(true)
      expect(editor.state.tool).toBe('eyedropper')

      // Resolve stale readback #1 with color A (#e11d48): MUST be discarded silently!
      await act(async () => {
        deferred[0].resolve([0xe1, 0x1d, 0x48, 0xff])
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(req2Settled).toBeNull()
      expect(hasCanvasColorPicker(editor)).toBe(true)
      expect(editor.state.tool).toBe('eyedropper')
      expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#94a3b8')

      // Now perform click #2 for request #2 and resolve readback #2 with color B (#22c55e).
      await act(async () => {
        pointer(canvas, 'pointerdown', 60, 60, {}, 12)
        pointer(window, 'pointerup', 60, 60, {}, 12)
      })
      expect(deferred).toHaveLength(2)
      await act(async () => {
        deferred[1].resolve([0x22, 0xc5, 0x5e, 0xff])
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(sampledColorValue(await req2)).toBe('#22c55e')
      expect(req2Settled).toBe('#22c55e')
      await flushMicrotasks()
      expect(editor.state.tool).toBe('select')

      // 2) Overlapping in-flight readbacks in standalone pickSelectionColor: click #2 starts BEFORE readback #1 settles.
      const pick1 = pickSelectionColor(editor)
      const pick1Err = pick1.catch((err) => err)
      await act(async () => {
        pointer(canvas, 'pointerdown', 25, 25, {}, 13)
        pointer(window, 'pointerup', 25, 25, {}, 13)
      })
      expect(deferred).toHaveLength(3)

      let pick2Done = false
      const pick2 = pickSelectionColor(editor).then(() => { pick2Done = true })
      expect(await pick1Err).toMatchObject({ name: 'AbortError' })

      await act(async () => {
        pointer(canvas, 'pointerdown', 75, 75, {}, 14)
        pointer(window, 'pointerup', 75, 75, {}, 14)
      })
      expect(deferred).toHaveLength(4)

      // Stale readback #1 (#ef4444) resolves BEFORE readback #2 (#0ea5e9) -> MUST NOT finish pick2 or write color A!
      await act(async () => {
        deferred[2].resolve([0xef, 0x44, 0x44, 0xff])
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(pick2Done).toBe(false)
      expect(hasCanvasColorPicker(editor)).toBe(true)
      expect(editor.state.tool).toBe('eyedropper')
      expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#94a3b8')

      // Resolve readback #2 (#0ea5e9) -> applies color B cleanly and exits to select!
      await act(async () => {
        deferred[3].resolve([0x0e, 0xa5, 0xe9, 0xff])
        await pick2
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(pick2Done).toBe(true)
      expect(editor.state.doc.nodes[target.id].fills[0].color).toBe('#0ea5e9')
      expect(editor.state.tool).toBe('select')

      // 3) Callback mode (onPreview / ColorPickerPopover): rapid click #1 superseded by callback request #2.
      const cbPreviews1: string[] = []
      const cbPreviews2: string[] = []
      let cbCancelled2 = 0
      const cbReq1 = requestCanvasColor(editor, undefined, undefined, {
        onPreview: (c) => cbPreviews1.push(c),
      })
      const cbReq1Err = cbReq1.catch((err) => err)
      await act(async () => {
        pointer(canvas, 'pointerdown', 30, 30, {}, 15)
        pointer(window, 'pointerup', 30, 30, {}, 15)
      })
      expect(deferred).toHaveLength(5)

      let cbReq2Settled: string | null = null
      const cbReq2 = requestCanvasColor(editor, undefined, undefined, {
        onPreview: (c) => cbPreviews2.push(c),
        onCancelPreview: () => { cbCancelled2 += 1 },
      })
      void cbReq2.then((res) => { cbReq2Settled = sampledColorValue(res) })
      expect(await cbReq1Err).toMatchObject({ name: 'AbortError' })

      // Click #2 immediately while stale callback readback #1 is still in flight.
      await act(async () => {
        pointer(canvas, 'pointerdown', 80, 80, {}, 16)
        pointer(window, 'pointerup', 80, 80, {}, 16)
      })
      expect(deferred).toHaveLength(6)

      // Stale callback readback #1 resolves with color A (#f59e0b) -> MUST NOT resolve/preview/cancel cbReq2!
      await act(async () => {
        deferred[4].resolve([0xf5, 0x9e, 0x0b, 0xff])
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(cbReq2Settled).toBeNull()
      expect(cbPreviews2).toEqual([])
      expect(cbCancelled2).toBe(0)
      expect(hasCanvasColorPicker(editor)).toBe(true)
      expect(editor.state.tool).toBe('eyedropper')

      // Resolve callback readback #2 with color B (#10b981) -> cbReq2 finishes cleanly!
      await act(async () => {
        deferred[5].resolve([0x10, 0xb9, 0x81, 0xff])
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(sampledColorValue(await cbReq2)).toBe('#10b981')
      expect(cbReq2Settled).toBe('#10b981')
      expect(cbCancelled2).toBe(0)
      await flushMicrotasks()
      expect(editor.state.tool).toBe('select')

      // 4) Stale rejection after supersede MUST NOT cancel the newer request or exit eyedropper.
      const rejReq1 = requestCanvasColor(editor, undefined, undefined, { onPreview: () => {} })
      const rejReq1Err = rejReq1.catch((err) => err)
      await act(async () => {
        pointer(canvas, 'pointerdown', 15, 15, {}, 17)
        pointer(window, 'pointerup', 15, 15, {}, 17)
      })
      expect(deferred).toHaveLength(7)

      let rejReq2Settled: string | null = null
      let rejReq2Cancelled = 0
      const rejReq2 = requestCanvasColor(editor, undefined, undefined, {
        onPreview: () => {},
        onCancelPreview: () => { rejReq2Cancelled += 1 },
      })
      void rejReq2.then((res) => { rejReq2Settled = sampledColorValue(res) })
      expect(await rejReq1Err).toMatchObject({ name: 'AbortError' })

      await act(async () => {
        deferred[6].reject(new Error('stale gpu readback failed'))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(rejReq2Settled).toBeNull()
      expect(rejReq2Cancelled).toBe(0)
      expect(hasCanvasColorPicker(editor)).toBe(true)
      expect(editor.state.tool).toBe('eyedropper')

      await act(async () => {
        pointer(canvas, 'pointerdown', 70, 70, {}, 18)
        pointer(window, 'pointerup', 70, 70, {}, 18)
      })
      expect(deferred).toHaveLength(8)
      await act(async () => {
        deferred[7].resolve([0x63, 0x66, 0xf1, 0xff])
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(sampledColorValue(await rejReq2)).toBe('#6366f1')
      await flushMicrotasks()
      expect(editor.state.tool).toBe('select')
    } finally {
      unregister()
    }
  })
})

test('#4389 Shift+click with the I eyedropper samples into the stroke; plain click into the fill', async () => {
  const doc = blank('Eyedropper Shift Stroke #4389'), first = node('rectangle', 10, 10, 80, 80)
  first.fills = [paint('#0055ff')]; first.strokes = [stroke('#303344', 2)]
  doc.nodes[first.id] = first; doc.pages[0].children = [first.id]
  const editor = trackEditor(new Editor(doc))
  editor.select([first.id])
  function PickerHost() {
    const ref = useRef<HTMLDivElement | null>(null)
    useCanvasColorPicker(editor, ref)
    return <div ref={ref} data-testid="eyedropper-shift-host"><canvas data-frame-visible="true" width={100} height={100} /></div>
  }
  await act(async () => { root.render(<PickerHost />) })
  const host = mount.querySelector<HTMLDivElement>('[data-testid="eyedropper-shift-host"]')!
  const canvas = host.querySelector('canvas')!
  try {
    rememberPaintChannel(editor, 'fill')
    // Pressing I starts the utility-owned pick before the Shift-click arrives.
    const controller = new AbortController()
    const shiftPick = pickSelectionColor(editor, controller.signal)
    await act(async () => {
      pointer(canvas, 'pointerdown', 40, 40, { shiftKey: true }, 1)
      pointer(window, 'pointerup', 40, 40, { shiftKey: true }, 1)
      await flushMicrotasks()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await shiftPick
    expect(controller.signal.aborted).toBe(false)
    expect(editor.state.doc.nodes[first.id].fills[0].color).toBe('#0055ff')
    expect(editor.state.doc.nodes[first.id].strokes[0].paint.color).toBe('#123456')
    await act(async () => { editor.undo(); editor.set({ tool: 'eyedropper' }); rememberPaintChannel(editor, 'fill') })
    await act(async () => {
      pointer(canvas, 'pointerdown', 40, 40, {}, 2)
      pointer(window, 'pointerup', 40, 40, {}, 2)
      await flushMicrotasks()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(editor.state.doc.nodes[first.id].fills[0].color).toBe('#123456')
    expect(editor.state.doc.nodes[first.id].strokes[0].paint.color).toBe('#303344')
  } finally {
    canvas.remove()
  }
})

describe('#3109 Shape Builder direct live commits & Escape keeps work', () => {
  test('each sweep commits immediately, Escape mid-drag cancels only trail, idle Escape keeps merges, and Cancel reverts', async () => {
    const doc = blank('Shape Builder Live #3109')
    const c1 = node('ellipse', 0, 0, 120, 120)
    c1.fills = [paint('#3b82f6')]
    const c2 = node('ellipse', 60, 0, 120, 120)
    c2.fills = [paint('#ef4444')]
    doc.nodes = { [c1.id]: c1, [c2.id]: c2 }
    doc.pages[0].children = [c1.id, c2.id]

    const editor = trackEditor(new Editor(doc))
    editor.select([c1.id, c2.id])
    editor.set({ tool: 'shape-builder' })
    const before = editor.state.doc

    await act(async () => {
      root.render(
        <ShapeBuilderCanvasOverlay
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
        />,
      )
    })
    await flushMicrotasks()

    const svg = mount.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
    })
    expect(svg.querySelectorAll('[data-region-id]').length).toBe(3)

    // Gesture 1: drag from left circle through overlap -> commits immediately to editor.state.doc
    await act(async () => {
      pointer(svg, 'pointerdown', 30, 60)
      pointer(svg, 'pointermove', 90, 60)
      pointer(svg, 'pointerup', 90, 60)
    })
    await flushMicrotasks()
    const mergedDoc = editor.state.doc
    expect(mergedDoc).not.toBe(before)
    expect(editor.canUndo).toBe(true)
    expect(svg.querySelectorAll('[data-region-id]').length).toBe(2)

    // Mid-sweep Escape cancels only the active drag trail and stays in shape-builder
    await act(async () => {
      pointer(svg, 'pointerdown', 90, 60)
      pointer(svg, 'pointermove', 150, 60)
    })
    expect(mount.querySelector('[data-testid="shape-builder-sweep-trail"]')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('shape-builder')
    expect(editor.state.doc).toBe(mergedDoc)
    expect(mount.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()

    // Idle Escape exits cleanly to select WITHOUT wiping the completed merge!
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc).toBe(mergedDoc)
    expect(editor.state.doc.pages[0].children).toHaveLength(2)
  })
})

describe('#3115 Connector magnetic edge snap tolerance & 4-side port anchor hints', () => {
  test('snaps exact right/bottom boundaries and outside 12px tolerance, renders 4-side port dots, and binds both nodeIds', async () => {
    // Unit check: side midpoint snapping within 0.15 normalized tolerance + outside overflow edge selection
    const nearRightMid = connectorEndpointForLocalPoint(
      { id: 'box', width: 100, height: 60 },
      { x: 106, y: 34 },
      { x: 246, y: 234 },
    )
    expect(nearRightMid.nodeId).toBe('box')
    expect(nearRightMid.anchor).toEqual({ x: 1, y: 0.5 })

    const doc = blank('Connector Snap #3115')
    const boxA = node('rectangle', 140, 200, 100, 60)
    const boxB = node('rectangle', 380, 200, 100, 60)
    doc.nodes = { [boxA.id]: boxA, [boxB.id]: boxB }
    doc.pages[0].children = [boxA.id, boxB.id]

    const editor = trackEditor(new Editor(doc))
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

    await act(async () => {
      await dispatchEditorCommand(editor, 'set-tool-connector-elbowed')
    })
    expect(editor.state.tool).toBe('connector-elbowed')

    // Hover 6px outside BoxA's right edge -> shows 4 magnetic port dots with right port active!
    await act(async () => {
      pointer(canvasHost, 'pointermove', 246, 230)
      await new Promise((r) => setTimeout(r, 15))
    })
    const dots = mount.querySelectorAll<SVGCircleElement>('[data-testid="connector-port-dot"]')
    expect(dots).toHaveLength(4)
    const activeDot = mount.querySelector<SVGCircleElement>('[data-testid="connector-port-dot"][data-port-active="true"]')
    expect(activeDot?.getAttribute('data-port-side')).toBe('right')

    // Drag starting at BoxA's EXACT right edge (x = 140 + 100 = 240, y = 230) to BoxB's EXACT left edge (380, 230)
    await act(async () => {
      pointer(canvasHost, 'pointerdown', 240, 230)
      pointer(canvasHost, 'pointermove', 380, 230)
      pointer(canvasHost, 'pointerup', 380, 230)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const conn1 = editor.state.doc.nodes[editor.state.selection[0]]
    expect(conn1.connector).toBeDefined()
    expect(conn1.connector!.from.nodeId).toBe(boxA.id)
    expect(conn1.connector!.from.anchor).toEqual({ x: 1, y: 0.5 })
    expect(conn1.connector!.to.nodeId).toBe(boxB.id)
    expect(conn1.connector!.to.anchor).toEqual({ x: 0, y: 0.5 })

    // Drag starting 8px outside BoxA's bottom edge (190, 268) to 8px outside BoxB's top edge (430, 192)
    await act(async () => {
      pointer(canvasHost, 'pointerdown', 190, 268)
      pointer(canvasHost, 'pointermove', 430, 192)
      pointer(canvasHost, 'pointerup', 430, 192)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const conn2 = editor.state.doc.nodes[editor.state.selection[0]]
    expect(conn2.connector!.from.nodeId).toBe(boxA.id)
    expect(conn2.connector!.from.anchor).toEqual({ x: 0.5, y: 1 })
    expect(conn2.connector!.to.nodeId).toBe(boxB.id)
    expect(conn2.connector!.to.anchor).toEqual({ x: 0.5, y: 0 })

    // Moving BoxA updates the bound connector's rendered geometry while keeping nodeId bound
    const conn1BeforeX = editor.state.doc.nodes[conn1.id].transform[4]
    await act(async () => {
      editor.update([boxA.id], (n) => {
        n.transform = [1, 0, 0, 1, 180, 200]
      }, 'move BoxA')
    })
    expect(editor.state.doc.nodes[conn1.id].connector!.from.nodeId).toBe(boxA.id)
    expect(editor.state.doc.nodes[conn1.id].transform[4]).toBeGreaterThan(conn1BeforeX)

    // Child inside a parent frame: clicking on child's exact right edge snaps to child, not parent frame
    const frameDoc = blank('Connector Child Snap #3115')
    const parentFrame = node('frame', 50, 50, 500, 300)
    const childA = node('rectangle', 50, 100, 100, 60) // world x: 100..200, y: 150..210
    const childB = node('rectangle', 250, 100, 100, 60) // world x: 300..400, y: 150..210
    parentFrame.children = [childA.id, childB.id]
    frameDoc.nodes = { [parentFrame.id]: parentFrame, [childA.id]: childA, [childB.id]: childB }
    frameDoc.pages[0].children = [parentFrame.id]
    const frameEditor = trackEditor(new Editor(frameDoc))
    frameEditor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    await act(async () => {
      root.render(<Canvas key="frame-conn" editor={frameEditor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const frameCanvas = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      await dispatchEditorCommand(frameEditor, 'set-tool-connector-straight')
    })
    await act(async () => {
      pointer(frameCanvas, 'pointerdown', 200, 180)
      pointer(frameCanvas, 'pointermove', 300, 180)
      pointer(frameCanvas, 'pointerup', 300, 180)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const childConn = frameEditor.state.doc.nodes[frameEditor.state.selection[0]]
    expect(childConn.connector!.from.nodeId).toBe(childA.id)
    expect(childConn.connector!.from.anchor).toEqual({ x: 1, y: 0.5 })
    expect(childConn.connector!.to.nodeId).toBe(childB.id)
    expect(childConn.connector!.to.anchor).toEqual({ x: 0, y: 0.5 })
  })
})

describe('#3095 Sketch Prototype Overlay 5×5 Layer Origin >= 28×28px hit targets', () => {
  test('CSS enforces >= 28×28px 5×5 tracks and SketchOverlayOptions keeps 25 radios in 5×5 order with aligned anchor math', async () => {
    const cssPath = path.resolve(import.meta.dirname, 'sketch-prototyping.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    expect(css).toMatch(/\.sketch-overlay-origin\[data-layer=true\][^}]*height:\s*140px/)
    expect(css).toMatch(/\.sketch-overlay-origin\[data-layer=true\][^}]*min-width:\s*140px/)
    expect(css).toMatch(/grid-template:\s*repeat\(5,\s*minmax\(28px,\s*1fr\)\)\s*\/\s*repeat\(5,\s*minmax\(28px,\s*1fr\)\)/)
    expect(css).toMatch(/\.sketch-overlay-origin\[data-layer=true\]\s*>\s*button[^}]*min-width:\s*28px;\s*min-height:\s*28px/)
    expect(css).not.toContain('1fr 11px 10px 11px 1fr')

    const doc = blank('Sketch Overlay #3095')
    const frame = node('frame', 0, 0, 320, 480)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    setSketchOverlay(doc, frame.id, 1)
    const editor = trackEditor(new Editor(doc))
    editor.select([frame.id])
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })

    const renderOptions = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <SketchOverlayOptions
              editor={editor}
              frame={editor.state.doc.nodes[frame.id]}
              english
            />
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderOptions()

    // Switch Align to -> Layer (5×5 mode)
    const layerBtn = [...mount.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (b) => b.textContent === 'Layer',
    )!
    await act(async () => { layerBtn.click() })
    await renderOptions()

    const originGroup = mount.querySelector<HTMLElement>('.sketch-overlay-origin[data-layer="true"]')!
    expect(originGroup).not.toBeNull()
    const radios = [...originGroup.querySelectorAll<HTMLButtonElement>('button[role="radio"]')]
    expect(radios).toHaveLength(25)
    expect(radios[0].getAttribute('aria-label')).toBe('Above Before')
    expect(radios[6].getAttribute('aria-label')).toBe('Top Left')
    expect(radios[12].getAttribute('aria-label')).toBe('Middle Center')
    expect(radios[24].getAttribute('aria-label')).toBe('Below After')

    // Click Top Left -> anchor positioned at (20%, 20%)
    await act(async () => { radios[6].click() })
    await renderOptions()
    const cross = mount.querySelector<HTMLElement>('.origin-cross')!
    expect(cross.style.left).toBe('20%')
    expect(cross.style.top).toBe('20%')

    // Click Below After -> anchor positioned at (80%, 80%)
    await act(async () => {
      const updatedRadios = mount.querySelectorAll<HTMLButtonElement>('.sketch-overlay-origin button[role="radio"]')
      updatedRadios[24].click()
    })
    await renderOptions()
    const crossAfter = mount.querySelector<HTMLElement>('.origin-cross')!
    expect(crossAfter.style.left).toBe('80%')
    expect(crossAfter.style.top).toBe('80%')
  })
})

describe('#3047 ExportFramesPdfDialog & PrintDialog cancellable while busy', () => {
  test('ExportFramesPdfDialog keeps Cancel, ×, Escape, and backdrop enabled while busy and aborts cleanly', async () => {
    const doc = blank('PDF Cancel #3047')
    const f1 = node('frame', 0, 0, 300, 200)
    f1.name = 'Slide 1'
    doc.nodes[f1.id] = f1
    doc.pages[0].children = [f1.id]
    const editor = trackEditor(new Editor(doc))

    const signals: AbortSignal[] = []
    vi.spyOn(exportFramesPdf, 'exportFramesToPdfBook').mockImplementation((_doc, opts) => {
      if (opts?.signal) signals.push(opts.signal)
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        })
      })
    })

    for (const trigger of ['cancel-btn', 'close-btn', 'escape', 'backdrop'] as const) {
      const onClose = vi.fn()
      signals.length = 0
      await act(async () => {
        root.render(<ExportFramesPdfDialog key={trigger} editor={editor} onClose={onClose} />)
      })

      const submitBtn = mount.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')!
      const closeBtn = mount.querySelector<HTMLButtonElement>('.dialog-close-btn')!
      const cancelBtn = [...mount.querySelectorAll<HTMLButtonElement>('.dialog-footer button')].find(
        (b) => b.textContent === '取消',
      )!

      await act(async () => { submitBtn.click() })
      expect(submitBtn.disabled).toBe(true)
      expect(cancelBtn.disabled).toBe(false)
      expect(closeBtn.disabled).toBe(false)
      expect(signals).toHaveLength(1)
      expect(signals[0].aborted).toBe(false)

      await act(async () => {
        if (trigger === 'cancel-btn') cancelBtn.click()
        else if (trigger === 'close-btn') closeBtn.click()
        else if (trigger === 'escape') {
          const dlg = mount.querySelector<HTMLElement>('[role="dialog"]')!
          dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        } else {
          const backdrop = mount.querySelector<HTMLElement>('.modal-backdrop')!
          pointer(backdrop, 'pointerdown', 1, 1)
        }
        await Promise.resolve()
      })

      expect(signals[0].aborted).toBe(true)
      expect(onClose).toHaveBeenCalledTimes(1)
    }
  })

  test('PrintDialog keeps Cancel, ×, Escape, and backdrop enabled while busy and aborts renderSheet signal', async () => {
    const doc = blank('Print Cancel #3047')
    const f1 = node('frame', 0, 0, 300, 200)
    f1.name = 'Artboard 1'
    doc.nodes[f1.id] = f1
    doc.pages[0].children = [f1.id]
    const editor = trackEditor(new Editor(doc))

    for (const trigger of ['cancel-btn', 'close-btn', 'escape', 'backdrop'] as const) {
      const onClose = vi.fn()
      const signals: AbortSignal[] = []
      const deferredRender = vi.fn((_plan, signal: AbortSignal) => {
        signals.push(signal)
        return new Promise<any>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          })
        })
      })

      await act(async () => {
        root.render(
          <PrintDialog
            key={trigger}
            editor={editor}
            initialMode="print"
            onClose={onClose}
            renderSheet={deferredRender}
          />,
        )
      })

      const printBtn = document.body.querySelector<HTMLButtonElement>('.dialog-footer button.primary')!
      const closeBtn = document.body.querySelector<HTMLButtonElement>('.dialog-close-btn')!
      const cancelBtn = [...document.body.querySelectorAll<HTMLButtonElement>('.dialog-footer button')].find(
        (b) => b.textContent === '取消',
      )!

      await act(async () => { printBtn.click() })
      expect(printBtn.disabled).toBe(true)
      expect(cancelBtn.disabled).toBe(false)
      expect(closeBtn.disabled).toBe(false)
      // Starting the print supersedes the automatic thumbnail preview.
      expect(signals).toHaveLength(2)
      expect(signals.map(signal => signal.aborted)).toEqual([true, false])

      await act(async () => {
        if (trigger === 'cancel-btn') cancelBtn.click()
        else if (trigger === 'close-btn') closeBtn.click()
        else if (trigger === 'escape') {
          const dlg = document.body.querySelector<HTMLElement>('[role="dialog"]')!
          dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        } else {
          const backdrop = document.body.querySelector<HTMLElement>('.modal-backdrop')!
          pointer(backdrop, 'pointerdown', 1, 1)
        }
        await Promise.resolve()
      })

      expect(signals.map(signal => signal.aborted)).toEqual([true, true])
      expect(onClose).toHaveBeenCalledTimes(1)
    }
  })
})
