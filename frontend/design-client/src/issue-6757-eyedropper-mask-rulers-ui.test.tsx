// @vitest-environment jsdom
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'

vi.mock('./kernel/client', async original => {
  const actual = await original<typeof import('./kernel/client')>()
  return {
    ...actual,
    backendPreference: () => 'cpu',
    renderExecutionPolicy: {
      ...actual.renderExecutionPolicy,
      desktopDisplay: false,
      desktopFullMath: true,
      cpuOnly: true,
      hdrCompositing: false,
    },
  }
})

const surfaceState = vi.hoisted(() => ({ presented: false }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        if (surfaceState.presented) return
        surfaceState.presented = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          preview: false,
          computeBackend: 'cpu',
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="true" />
    },
  }
})

import { Canvas } from './Canvas'
import { CanvasGuides } from './CanvasGuides'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { canvasPixelAt, LOUPE_SPAN, useCanvasColorPicker } from './canvas-color-picker'
import { formatRulerRangeLabel, paintRuler } from './canvas-ruler'
import { opaqueHexColor, parsePickerColor } from './color-field'
import { fitEditorCamera } from './editor-commands'
import { Editor } from './engine'
import { vectorVertexKey } from './vector-vertex-key'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { rulerPxPerUnit } from './ruler-units'
import { shortcutPreference } from './shortcut-preference'

let root: Root
let mount: HTMLDivElement
let domHandle: ReturnType<typeof installCanvasGestureDom>['dom']

function pointerEvent(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { value: true })
  return event
}

beforeEach(() => {
  surfaceState.presented = false
  const installed = installCanvasGestureDom()
  domHandle = installed.dom
  domHandle.window.Element.prototype.setPointerCapture = () => {}
  domHandle.window.Element.prototype.hasPointerCapture = () => false
  domHandle.window.Element.prototype.releasePointerCapture = () => {}
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  shortcutPreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  interfacePreference.reset()
  document.body.replaceChildren()
  domHandle.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function makeSrgbCanvasHost(rgba: [number, number, number, number]) {
  const host = document.createElement('div')
  const canvas = document.createElement('canvas')
  canvas.width = 4
  canvas.height = 4
  canvas.dataset.frameVisible = 'true'
  canvas.getContext = (() => ({
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < w * h; i++) data.set(rgba, i * 4)
      return { data }
    },
  })) as unknown as typeof canvas.getContext
  const rect = { left: 0, top: 0, width: 4, height: 4, right: 4, bottom: 4, x: 0, y: 0, toJSON() { return {} } } as DOMRect
  host.getBoundingClientRect = () => rect
  canvas.getBoundingClientRect = () => rect
  for (const el of [canvas, host, document.body, document.documentElement]) el.style.opacity = '1'
  host.append(canvas)
  document.body.append(host)
  return host
}

describe('Issue #6757: eyedropper loupe wheel & Display P3, Shift+1 mask bounds, 25600% rulers/guides, Sketch 150% overlays & multi-vector Tab', () => {
  test('Defect 1a: eyedropper loupe wheel zooms both in and out symmetrically across odd spans (3..21)', async () => {
    const editor = new Editor(blank('Loupe wheel'))
    let latestSpan = 0
    let hostEl: HTMLDivElement | null = null
    function Harness() {
      const ref = useRef<HTMLDivElement>(null)
      const pick = useCanvasColorPicker(editor, ref)
      latestSpan = pick?.span ?? latestSpan
      return (
        <div
          ref={(el) => {
            ref.current = el
            hostEl = el
          }}
          data-testid="loupe-host"
        />
      )
    }
    try {
      await act(async () => { root.render(<Harness />) })
      const canvas = document.createElement('canvas')
      canvas.width = 4
      canvas.height = 4
      canvas.dataset.frameVisible = 'true'
      canvas.getContext = (() => ({
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          const data = new Uint8ClampedArray(w * h * 4)
          for (let i = 0; i < w * h; i++) data.set([0, 255, 0, 255], i * 4)
          return { data }
        },
      })) as unknown as typeof canvas.getContext
      const rect = { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() { return {} } } as DOMRect
      hostEl!.getBoundingClientRect = () => rect
      canvas.getBoundingClientRect = () => rect
      hostEl!.style.opacity = '1'
      canvas.style.opacity = '1'
      mount.style.opacity = '1'
      document.body.style.opacity = '1'
      document.documentElement.style.opacity = '1'
      hostEl!.append(canvas)

      await act(async () => { editor.set({ tool: 'eyedropper' }) })
      await act(async () => {
        canvas.dispatchEvent(pointerEvent('pointermove', { clientX: 50, clientY: 50 }))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(latestSpan).toBe(LOUPE_SPAN) // 9

      const spin = async (deltaY: number) => {
        await act(async () => {
          hostEl!.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }))
          await Promise.resolve()
          await Promise.resolve()
        })
      }
      await spin(-100)
      expect(latestSpan).toBe(11)
      await spin(-100)
      expect(latestSpan).toBe(13)
      // Previously 5 downward wheel ticks stayed stuck at 13 forever!
      await spin(100)
      expect(latestSpan).toBe(11)
      await spin(100)
      expect(latestSpan).toBe(9)
      await spin(100)
      expect(latestSpan).toBe(7)
      await spin(100)
      expect(latestSpan).toBe(5)
      await spin(100)
      expect(latestSpan).toBe(3)
      await spin(100)
      expect(latestSpan).toBe(3) // clamped at MIN_LOUPE_SPAN
    } finally {
      editor.dispose()
    }
  })

  test('Defect 1b: Display P3 document converts sRGB readback bytes instead of mislabeling #00ff00 as color(display-p3 0 1 0)', () => {
    const host = makeSrgbCanvasHost([0, 255, 0, 255])
    try {
      const p3 = canvasPixelAt(host, 2, 2, 'display-p3')
      const parsed = parsePickerColor(p3)
      expect(parsed?.space).toBe('display-p3')
      expect(parsed?.rgb[0]).toBeCloseTo(0.4584, 3)
      expect(parsed?.rgb[1]).toBeCloseTo(0.9853, 3)
      expect(parsed?.rgb[2]).toBeCloseTo(0.2983, 3)
      expect(opaqueHexColor(p3)?.toLowerCase()).toBe('#00ff00')
    } finally {
      host.remove()
    }
  })

  test('Defect 2: Shift+1 (fit whole page) clips masked groups to visible mask bounds like Shift+2', () => {
    const doc = blank('Mask fit bounds')
    const group = node('group', 0, 0, 5000, 5000)
    const mask = node('rectangle', 0, 0, 100, 100)
    mask.mask = true
    const overflow = node('rectangle', 0, 0, 5000, 5000)
    group.children = [mask.id, overflow.id]
    doc.nodes = { [group.id]: group, [mask.id]: mask, [overflow.id]: overflow }
    doc.pages[0].children = [group.id]

    const editor = new Editor(doc)
    try {
      const size = { width: 1000, height: 800 }
      editor.select([group.id])
      fitEditorCamera(editor, size, true, 'figma')
      const zoomSelection = editor.state.view.zoom

      fitEditorCamera(editor, size, false, 'figma')
      const zoomAll = editor.state.view.zoom

      expect(zoomSelection).toBeGreaterThan(5)
      expect(zoomAll).toBeCloseTo(zoomSelection, 4)
    } finally {
      editor.dispose()
    }
  })

  test('Defect 3: 25600% ruler hides off-screen start label, formats in/cm decimals, and snaps guide/origin drag with pixelSnapStep', async () => {
    // 3a. Partially off-screen selection at 25600% must not pin off-screen start '0' onto end '100'
    const calls: { text: string; x: number }[] = []
    const ctx = {
      clearRect() {},
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      fillText(text: string, x: number) { calls.push({ text, x }) },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'top',
    } as unknown as CanvasRenderingContext2D
    paintRuler(ctx, 'x', [], 1000, 20, { border: '#ccc', label: '#666', font: '9px sans-serif' }, {
      start: -25590,
      end: 10,
      labelStart: '0',
      labelEnd: '100',
    })
    expect(calls).toEqual([{ text: '100', x: 12 }])

    // 3b. Inches & cm units preserve fractional digits instead of truncating 10..40px to '0' and '0'
    expect(formatRulerRangeLabel(10, 0, rulerPxPerUnit('in'), 1)).toBe('0.1')
    expect(formatRulerRangeLabel(40, 0, rulerPxPerUnit('in'), 1)).toBe('0.42')
    expect(formatRulerRangeLabel(10, 0, rulerPxPerUnit('cm'), 1)).toBe('0.26')
    expect(formatRulerRangeLabel(40, 0, rulerPxPerUnit('cm'), 1)).toBe('1.06')
    expect(formatRulerRangeLabel(100, 0, rulerPxPerUnit('px'), 1)).toBe('100')

    // 3c. Guide and ruler-origin drag at 25600% move smoothly by +100 CSS px (no 256px dead zone)
    const doc = blank('High zoom guides')
    doc.pages[0].guides = [{ id: 'g1', axis: 'x', position: 100 }]
    const editor = new Editor(doc)
    editor.set({ rulers: true, view: { x: 200 - 100 * 256, y: 200, zoom: 256 } })
    try {
      await act(async () => {
        root.render(
          <CanvasGuides
            editor={editor}
            view={editor.state.view}
            size={{ width: 1000, height: 800 }}
            entries={[]}
            intercept={() => false}
          />,
        )
      })
      const layer = mount.querySelector<HTMLElement>('.canvas-guide-layer')!
      const rect = { left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() { return {} } } as DOMRect
      layer.getBoundingClientRect = () => rect

      const hitLine = mount.querySelectorAll<SVGLineElement>('[data-testid="ruler-guide"] line')[1]
      expect(hitLine).toBeTruthy()
      await act(async () => {
        hitLine.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 200, clientY: 200 }))
      })
      await act(async () => {
        layer.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, button: 0, clientX: 300, clientY: 200 }))
        layer.dispatchEvent(pointerEvent('pointerup', { pointerId: 1, button: 0, clientX: 300, clientY: 200 }))
      })
      expect(editor.state.doc.pages[0].guides?.[0]?.position).toBeCloseTo(100 + 100 / 256, 6)

      // Ruler origin drag at 25600% also uses pixelSnapStep(256)
      const originEl = mount.querySelector<HTMLElement>('[data-testid="ruler-origin"]')!
      await act(async () => {
        originEl.dispatchEvent(pointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 200, clientY: 200 }))
      })
      await act(async () => {
        layer.dispatchEvent(pointerEvent('pointermove', { pointerId: 2, button: 0, clientX: 300, clientY: 200 }))
        layer.dispatchEvent(pointerEvent('pointerup', { pointerId: 2, button: 0, clientX: 300, clientY: 200 }))
      })
      expect(Number(originEl.dataset.originX)).toBeCloseTo(100 + 100 / 256, 6)
    } finally {
      editor.dispose()
    }
  })

  test('Defect 4a: Sketch 150% UI scale keeps PrototypeInteractionPopover, frame title input, and selection reason below the 98px scaled toolbar+ruler', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch', interfaceScale: 1.5 })
    const doc = blank('Sketch 150% overlays')
    const frame = node('frame', 0, 0, 200, 200)
    frame.name = 'Artboard 1'
    const lockedRect = node('rectangle', 20, 20, 60, 60)
    lockedRect.locked = true
    doc.nodes = { [frame.id]: frame, [lockedRect.id]: lockedRect }
    doc.pages[0].children = [frame.id, lockedRect.id]
    const editor = new Editor(doc)
    editor.set({ rulers: true, view: { x: 0, y: 0, zoom: 1 } })

    try {
      // 1. CanvasPrototypeInteractionPopover at y = 0 must clamp to >= 98px (52*1.5 + 20)
      await act(async () => {
        root.render(
          <CanvasPrototypeInteractionPopover
            editor={editor}
            link={{
              id: 'l1',
              sourceId: frame.id,
              targetId: frame.id,
              from: { x: 0, y: 0 },
              c1: { x: 0, y: 0 },
              c2: { x: 0, y: 0 },
              to: { x: 0, y: 0 },
              offPage: false,
            }}
            interaction={{ trigger: 'click', actions: [{ kind: 'navigate', target: frame.id }] }}
            action={{ kind: 'navigate', target: frame.id }}
            sourceId={frame.id}
            eventIdx={0}
            actionIdx={0}
            document={doc}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 1000, height: 800 }}
            uiMode="sketch"
            rulers={true}
            locale="en"
            onClose={() => {}}
          />,
        )
      })
      const popover = mount.querySelector<HTMLElement>('.prototype-interaction-popover')!
      const popMatch = /translate3d\([^,]+,\s*([+-]?[\d.]+)px/.exec(popover.style.transform)
      expect(Number(popMatch?.[1])).toBeGreaterThanOrEqual(98)

      // 2 & 3. Mount <Canvas />: locked selection banner & inline frame title rename input both clear 98px
      editor.select([lockedRect.id])
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={null}>
            <Canvas editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
      const reason = mount.querySelector<HTMLElement>('[data-testid="canvas-selection-reason"]')
      expect(Number.parseFloat(reason?.style.top ?? '0')).toBeGreaterThanOrEqual(98)

      // Double-click frame title at y = 0 to open inline frame title rename input
      const titleEl = mount.querySelector<SVGElement>(`[data-frame-title="${frame.id}"]`)
      expect(titleEl).toBeTruthy()
      await act(async () => {
        titleEl!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
      })
      const titleInput = mount.querySelector<HTMLInputElement>('[data-testid="canvas-frame-title-input"]')
      expect(titleInput).toBeTruthy()
      const titleMatch = /translate3d\([^,]+,\s*([+-]?[\d.]+)px/.exec(titleInput!.style.transform)
      expect(Number(titleMatch?.[1])).toBeGreaterThanOrEqual(98)
    } finally {
      editor.dispose()
    }
  })

  test('Defect 4b: multi-layer vector edit Tab cycles anchors across all selected vector layers without exiting vector mode', async () => {
    const doc = blank('Multi-vector Tab')
    const v1 = node('vector', 0, 0, 50, 50)
    v1.network = {
      vertices: [{ id: 'a1', x: 0, y: 0 }, { id: 'a2', x: 50, y: 0 }],
      edges: [{ id: 'e1', from: 'a1', to: 'a2' }],
      fillRule: 'nonzero',
    }
    const v2 = node('vector', 100, 0, 50, 50)
    v2.network = {
      vertices: [{ id: 'b1', x: 0, y: 0 }, { id: 'b2', x: 50, y: 0 }],
      edges: [{ id: 'e2', from: 'b1', to: 'b2' }],
      fillRule: 'nonzero',
    }
    const sibling = node('rectangle', 200, 0, 40, 40)
    doc.nodes = { [v1.id]: v1, [v2.id]: v2, [sibling.id]: sibling }
    doc.pages[0].children = [v1.id, v2.id, sibling.id]

    const editor = new Editor(doc)
    editor.select([v1.id, v2.id])
    editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })
    try {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={null}>
            <Canvas editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
      const canvasEl = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
      const pressTab = (shiftKey = false) => act(async () => {
        canvasEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey, bubbles: true, cancelable: true }))
      })

      await pressTab(false)
      expect(editor.state.tool).toBe('vector')
      expect(editor.state.selection).toEqual([v1.id, v2.id])
      expect(editor.state.editingVertex).toBe(vectorVertexKey(v1.id, 'a1'))

      await pressTab(false)
      expect(editor.state.editingVertex).toBe(vectorVertexKey(v1.id, 'a2'))

      await pressTab(false)
      expect(editor.state.tool).toBe('vector')
      expect(editor.state.selection).toEqual([v1.id, v2.id])
      expect(editor.state.editingVertex).toBe(vectorVertexKey(v2.id, 'b1'))

      await pressTab(false)
      expect(editor.state.editingVertex).toBe(vectorVertexKey(v2.id, 'b2'))

      await pressTab(true)
      expect(editor.state.editingVertex).toBe(vectorVertexKey(v2.id, 'b1'))
    } finally {
      editor.dispose()
    }
  })
})
