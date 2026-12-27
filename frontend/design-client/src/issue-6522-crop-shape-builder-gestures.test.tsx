// @vitest-environment jsdom
// Focused regression tests for #6522:
// - InteractiveCropSvg cancels (never commits) on pointercancel, lostpointercapture, and window blur,
//   releasing editor.interactionActive and cropDraggingRef so Undo (Cmd+Z) and further edits stay unblocked.
// - ShapeBuilderCanvasOverlay validates active pointerId + primary button (no right-click/second-touch early commit),
//   cleans up active sweep on lostpointercapture / window blur / Space pan (no sticky hover drag),
//   and blocks new sweeps while async computing is in flight.
// jsdom + React unit/DOM contracts only; no real-GPU Electron acceptance is claimed.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, node, paint, type Matrix } from './model'
import { InteractiveCropSvg } from './ImageCropAndPlaceOverlay'
import {
  cancelImageCropEdit,
  closeImageCrop,
  commitImageCropEdit,
  imageCropEditOwned,
  previewImageCrop,
  requestImageCrop,
} from './image-editing'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'
import { type ShapeBuilderTransport } from './shape-builder'
import { geometry_json } from './generated/design-kernel/design_kernel'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

let dom: ReturnType<typeof installDom>
const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc = blank('Issue 6522')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const mounted = createRoot(host)
  roots.push(mounted)
  return {
    host,
    render: (next: ReactNode = element) => act(async () => { mounted.render(next) }),
  }
}

function firePointer(
  target: Element,
  type: string,
  x: number,
  y: number,
  options: { button?: number; buttons?: number; pointerId?: number; isPrimary?: boolean; altKey?: boolean; shiftKey?: boolean } = {},
) {
  const event = new dom.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: options.button ?? 0,
    buttons: options.buttons ?? (type === 'pointerup' || type === 'pointercancel' ? 0 : 1),
    altKey: options.altKey ?? false,
    shiftKey: options.shiftKey ?? false,
  })
  Object.defineProperties(event, {
    pointerId: { value: options.pointerId ?? 1 },
    isPrimary: { value: options.isPrimary ?? true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => { await Promise.resolve() })
  }
}

function cropFixture() {
  const doc = blank('Crop 6522')
  const img = node('rectangle', 100, 100, 200, 150)
  img.fills = [{ ...paint('#ffffff', 'image'), image: PNG, transform: [1, 0, 0, 1, 0, 0] }]
  doc.nodes[img.id] = img
  doc.pages[0].children = [img.id]
  const editor = makeEditor(doc)
  requestImageCrop(editor, img.id)
  return { editor, img, fillId: img.fills[0].id }
}

function shapeBuilderFixture() {
  const doc = blank('ShapeBuilder 6522')
  const a = node('rectangle', 0, 0, 100, 100)
  a.fills = [paint('#3b82f6')]
  const b = node('rectangle', 50, 0, 100, 100)
  b.fills = [paint('#10b981')]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = makeEditor(doc)
  editor.select([a.id, b.id])
  editor.set({ tool: 'shape-builder' })
  return { editor, a, b }
}

function mockSvgRect(svg: SVGSVGElement) {
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600,
    toJSON: () => ({}),
  })
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'SVGElement',
    'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'PointerEvent',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(async () => {
  for (const mounted of roots.splice(0)) await act(async () => mounted.unmount())
  const activeEditors = editors.splice(0)
  for (const editor of activeEditors) cancelImageCropEdit(editor)
  closeImageCrop()
  for (const editor of activeEditors) editor.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

describe('#6522 Defect 1: InteractiveCropSvg cancellation and cleanup', () => {
  it('cancels and rolls back (never commits) on pointercancel, lostpointercapture, and window blur, freeing interactionActive and Undo', async () => {
    const { editor, img, fillId } = cropFixture()
    const initialTransform: Matrix = [1, 0, 0, 1, 0, 0]
    let cropDragging = false
    let commits = 0
    let cancels = 0

    const renderCrop = () => (
      <svg width={800} height={600}>
        <InteractiveCropSvg
          node={editor.state.doc.nodes[img.id]}
          world={img.transform}
          zoom={1}
          imageHref={PNG}
          transform={editor.state.doc.nodes[img.id].fills[0].transform ?? initialTransform}
          viewport={{ x: 0, y: 0, width: 800, height: 600 }}
          onTransform={(next) => { previewImageCrop(editor, img.id, fillId, next) }}
          onGestureStart={() => { cropDragging = true }}
          onGestureEnd={() => {
            cropDragging = false
            commits += 1
            commitImageCropEdit(editor)
          }}
          onGestureCancel={() => {
            cropDragging = false
            cancels += 1
            cancelImageCropEdit(editor)
          }}
          onApply={() => {}}
          screenToWorldPoint={(x, y) => ({ x, y })}
        />
      </svg>
    )

    const { host, render } = mount(renderCrop())
    await render()

    // 1) pointercancel rolls back preview and never commits.
    const seHandle = host.querySelector<SVGElement>('[data-testid="crop-handle-se"]')!
    await act(async () => {
      firePointer(seHandle, 'pointerdown', 300, 250, { pointerId: 3 })
      firePointer(seHandle, 'pointermove', 260, 210, { pointerId: 3 })
    })
    expect(cropDragging).toBe(true)
    expect(editor.interactionActive).toBe(true)
    expect(imageCropEditOwned()).toBe(true)
    expect(editor.state.doc.nodes[img.id].fills[0].transform).not.toEqual(initialTransform)

    await act(async () => {
      firePointer(seHandle, 'pointercancel', 260, 210, { pointerId: 3 })
    })
    expect(cropDragging).toBe(false)
    expect(editor.interactionActive).toBe(false)
    expect(imageCropEditOwned()).toBe(false)
    expect(commits).toBe(0)
    expect(cancels).toBe(1)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.doc.nodes[img.id].fills[0].transform).toEqual(initialTransform)

    // 2) lostpointercapture rolls back preview and frees interactionActive.
    await act(async () => {
      firePointer(seHandle, 'pointerdown', 300, 250, { pointerId: 4 })
      firePointer(seHandle, 'pointermove', 250, 200, { pointerId: 4 })
    })
    expect(cropDragging).toBe(true)
    expect(editor.interactionActive).toBe(true)

    await act(async () => {
      firePointer(seHandle, 'lostpointercapture', 250, 200, { pointerId: 4 })
    })
    expect(cropDragging).toBe(false)
    expect(editor.interactionActive).toBe(false)
    expect(imageCropEditOwned()).toBe(false)
    expect(commits).toBe(0)
    expect(cancels).toBe(2)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.doc.nodes[img.id].fills[0].transform).toEqual(initialTransform)

    // 3) window blur mid-pan cancels active gesture, releases capture, and ignores subsequent moves.
    const boundsRect = host.querySelector<SVGElement>('[data-testid="image-crop-image-bounds"]')!
    let capturedId: number | null = null
    boundsRect.setPointerCapture = (id: number) => { capturedId = id }
    boundsRect.hasPointerCapture = (id: number) => capturedId === id
    boundsRect.releasePointerCapture = (id: number) => {
      if (capturedId === id) {
        capturedId = null
        firePointer(boundsRect, 'lostpointercapture', 150, 150, { pointerId: id })
      }
    }

    await act(async () => {
      firePointer(boundsRect, 'pointerdown', 150, 150, { pointerId: 5 })
      firePointer(boundsRect, 'pointermove', 175, 165, { pointerId: 5 })
    })
    expect(cropDragging).toBe(true)
    expect(editor.interactionActive).toBe(true)

    await act(async () => {
      window.dispatchEvent(new dom.window.Event('blur'))
    })
    expect(cropDragging).toBe(false)
    expect(editor.interactionActive).toBe(false)
    expect(capturedId).toBeNull()
    expect(commits).toBe(0)
    expect(cancels).toBe(3)
    expect(editor.state.doc.nodes[img.id].fills[0].transform).toEqual(initialTransform)

    // Subsequent pointermove after blur must not restart preview.
    await act(async () => {
      firePointer(boundsRect, 'pointermove', 220, 200, { pointerId: 5 })
    })
    expect(editor.interactionActive).toBe(false)
    expect(editor.state.doc.nodes[img.id].fills[0].transform).toEqual(initialTransform)

    // 4) Normal pointerup commits once even when releasePointerCapture fires lostpointercapture synchronously.
    await act(async () => {
      firePointer(boundsRect, 'pointerdown', 150, 150, { pointerId: 6 })
      firePointer(boundsRect, 'pointermove', 180, 170, { pointerId: 6 })
      firePointer(boundsRect, 'pointerup', 180, 170, { pointerId: 6 })
    })
    expect(cropDragging).toBe(false)
    expect(editor.interactionActive).toBe(false)
    expect(commits).toBe(1)
    expect(cancels).toBe(3)
    expect(editor.canUndo).toBe(true)
    expect(editor.state.doc.nodes[img.id].fills[0].transform).not.toEqual(initialTransform)

    // Undo works cleanly after normal commit.
    editor.undo()
    expect(editor.state.doc.nodes[img.id].fills[0].transform).toEqual(initialTransform)
  })
})

describe('#6522 Defect 2: ShapeBuilderCanvasOverlay pointerId/button, blur/Space/lostcapture, and computing race', () => {
  it('ignores right-click and secondary pointer up/move during an active sweep so it never commits early', async () => {
    const { editor } = shapeBuilderFixture()
    const beforeDoc = editor.state.doc
    const { host, render } = mount(
      <ShapeBuilderCanvasOverlay editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} />,
    )
    await render()
    await flushMicrotasks()

    const svg = host.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    mockSvgRect(svg)

    // Start primary sweep on left region (pointerId=1, button=0).
    await act(async () => {
      firePointer(svg, 'pointerdown', 25, 50, { pointerId: 1, button: 0 })
    })
    expect(host.querySelectorAll('[data-region-swept="true"]')).toHaveLength(1)

    // Secondary button (right click up with same pointerId=1, button=2) and second touch (pointerId=2, button=0)
    // MUST NOT end or commit the active sweep!
    await act(async () => {
      firePointer(svg, 'pointerdown', 125, 50, { pointerId: 2, button: 0, isPrimary: false })
      firePointer(svg, 'pointermove', 125, 50, { pointerId: 2, button: 0, isPrimary: false })
      firePointer(svg, 'pointerup', 125, 50, { pointerId: 2, button: 0, isPrimary: false })
      firePointer(svg, 'pointerup', 25, 50, { pointerId: 1, button: 2 })
    })
    await flushMicrotasks()
    expect(editor.state.doc).toBe(beforeDoc)
    expect(host.querySelectorAll('[data-region-swept="true"]')).toHaveLength(1)

    // Continue with primary pointerId=1 into overlap region and release primary button=0 -> commits merge.
    await act(async () => {
      firePointer(svg, 'pointermove', 75, 50, { pointerId: 1, button: 0 })
      firePointer(svg, 'pointerup', 75, 50, { pointerId: 1, button: 0 })
    })
    await flushMicrotasks()
    expect(editor.state.doc).not.toBe(beforeDoc)
    expect(host.querySelectorAll('[data-region-id]')).toHaveLength(2)
  })

  it('cancels active sweep on lostpointercapture, window blur, and Space pan so hover never sticks', async () => {
    const { editor } = shapeBuilderFixture()
    const beforeDoc = editor.state.doc
    const view = { x: 0, y: 0, zoom: 1 }
    const { host, render } = mount(
      <ShapeBuilderCanvasOverlay editor={editor} view={view} size={{ width: 800, height: 600 }} spaceHeld={false} />,
    )
    await render()
    await flushMicrotasks()

    const svg = host.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    mockSvgRect(svg)

    // 1) lostpointercapture clears active sweep; moving afterwards must not draw trail or sweep.
    await act(async () => {
      firePointer(svg, 'pointerdown', 25, 50, { pointerId: 10, button: 0 })
      firePointer(svg, 'pointermove', 75, 50, { pointerId: 10, button: 0 })
    })
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).not.toBeNull()
    await act(async () => {
      firePointer(svg, 'lostpointercapture', 75, 50, { pointerId: 10 })
    })
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()
    expect(host.querySelectorAll('[data-region-swept="true"]')).toHaveLength(0)
    await act(async () => {
      firePointer(svg, 'pointermove', 125, 50, { pointerId: 10, buttons: 0 })
      firePointer(svg, 'pointerup', 125, 50, { pointerId: 10, button: 0 })
    })
    await flushMicrotasks()
    expect(editor.state.doc).toBe(beforeDoc)
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()

    // 2) window blur cancels active sweep and clears Alt state.
    await act(async () => {
      firePointer(svg, 'pointerdown', 25, 50, { pointerId: 11, button: 0, altKey: true })
      firePointer(svg, 'pointermove', 75, 50, { pointerId: 11, button: 0, altKey: true })
    })
    expect(svg.getAttribute('data-erase')).toBe('true')
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new dom.window.Event('blur'))
    })
    expect(svg.getAttribute('data-erase')).toBeNull()
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()
    await act(async () => {
      firePointer(svg, 'pointermove', 125, 50, { pointerId: 11, buttons: 0 })
    })
    expect(host.querySelectorAll('[data-region-swept="true"]')).toHaveLength(0)

    // 3) Entering Space pan mid-sweep cancels the sweep so returning does not sticky-drag.
    await act(async () => {
      firePointer(svg, 'pointerdown', 25, 50, { pointerId: 12, button: 0 })
      firePointer(svg, 'pointermove', 75, 50, { pointerId: 12, button: 0 })
    })
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).not.toBeNull()
    await render(
      <ShapeBuilderCanvasOverlay editor={editor} view={view} size={{ width: 800, height: 600 }} spaceHeld={true} />,
    )
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()
    await render(
      <ShapeBuilderCanvasOverlay editor={editor} view={view} size={{ width: 800, height: 600 }} spaceHeld={false} />,
    )
    await act(async () => {
      firePointer(svg, 'pointermove', 125, 50, { pointerId: 12, buttons: 0 })
      firePointer(svg, 'pointerup', 125, 50, { pointerId: 12, button: 0 })
    })
    await flushMicrotasks()
    expect(editor.state.doc).toBe(beforeDoc)
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()
  })

  it('blocks starting a new sweep while an async apply computation is still pending', async () => {
    const { editor } = shapeBuilderFixture()
    let applyCalls = 0
    let resolvePendingApply: (() => void) | null = null

    const transport: ShapeBuilderTransport = (payload) => {
      const parsed = JSON.parse(geometry_json(JSON.stringify(payload)))
      const mode = (payload as { mode?: string }).mode
      if (mode === 'merge' || mode === 'erase') {
        applyCalls += 1
        if (applyCalls === 1) {
          return new Promise((resolve) => {
            resolvePendingApply = () => resolve(parsed)
          })
        }
      }
      return Promise.resolve(parsed)
    }

    const { host, render } = mount(
      <ShapeBuilderCanvasOverlay
        editor={editor}
        view={{ x: 0, y: 0, zoom: 1 }}
        size={{ width: 800, height: 600 }}
        transport={transport}
      />,
    )
    await render()
    await flushMicrotasks()

    const svg = host.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    mockSvgRect(svg)
    expect(host.querySelectorAll('[data-region-id]')).toHaveLength(3)

    // Gesture 1: starts async apply (stays pending).
    await act(async () => {
      firePointer(svg, 'pointerdown', 25, 50, { pointerId: 20, button: 0 })
      firePointer(svg, 'pointermove', 75, 50, { pointerId: 20, button: 0 })
      firePointer(svg, 'pointerup', 75, 50, { pointerId: 20, button: 0 })
    })
    expect(applyCalls).toBe(1)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="shape-builder-commit"]')!.disabled).toBe(true)

    // Gesture 2 attempted while computing === true MUST be ignored (no trail, no second apply).
    await act(async () => {
      firePointer(svg, 'pointerdown', 125, 50, { pointerId: 21, button: 0 })
      firePointer(svg, 'pointermove', 75, 50, { pointerId: 21, button: 0 })
    })
    expect(host.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()
    expect(host.querySelectorAll('[data-region-swept="true"]')).toHaveLength(0)
    await act(async () => {
      firePointer(svg, 'pointerup', 75, 50, { pointerId: 21, button: 0 })
    })
    expect(applyCalls).toBe(1)

    // Resolve Gesture 1 -> commits cleanly and refreshes preview; subsequent Gesture 3 succeeds.
    await act(async () => {
      resolvePendingApply?.()
      await Promise.resolve()
    })
    await flushMicrotasks()
    expect(host.querySelectorAll('[data-region-id]')).toHaveLength(2)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="shape-builder-commit"]')!.disabled).toBe(false)

    await act(async () => {
      firePointer(svg, 'pointerdown', 125, 50, { pointerId: 22, button: 0, altKey: true })
      firePointer(svg, 'pointerup', 125, 50, { pointerId: 22, button: 0, altKey: true })
    })
    await flushMicrotasks()
    expect(applyCalls).toBe(2)
    expect(host.querySelectorAll('[data-region-id]')).toHaveLength(1)
  })
})
