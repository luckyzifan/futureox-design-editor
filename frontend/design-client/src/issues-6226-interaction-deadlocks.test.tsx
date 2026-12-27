// @vitest-environment jsdom
// Regression contracts for #6226: PaintEditor image adjustment sliders,
// SelectionColorsPanel opacity slider and CanvasGuides ruler-origin drag must
// release editor.interactionActive on drag-out release, blur, Escape and
// unmount, and interrupt/cancel paths must not commit a cancelled gesture.
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasGuides } from './CanvasGuides'
import { Editor } from './engine'
import { getRulerOrigin } from './guides-preferences'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type Paint } from './model'
import { PaintEditor } from './PaintEditor'
import { PendingEditContext } from './pending-edit-context'
import { SelectionColorsPanel } from './SelectionColorsPanel'

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let root: Root | undefined
let host: HTMLDivElement
const editors: Editor[] = []

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function firePointer(target: EventTarget, type: string, x: number, y: number, pointerId = 1, button = 0) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

function pressKey(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function setRange(input: HTMLInputElement, value: number) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(value))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.releasePointerCapture = () => {}
  HTMLElement.prototype.hasPointerCapture = () => false
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  host.remove()
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function makeImageEditor() {
  const doc = blank('Image adjust #6226')
  const rect = node('rectangle', 20, 20, 120, 80)
  rect.fills = [{ ...paint('#ffffff'), kind: 'image', image: PNG_1X1 }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = track(new Editor(doc))
  editor.select([rect.id])
  return { editor, rect }
}

async function renderImageAdjust(editor: Editor, rectId: string) {
  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const current = state.doc.nodes[rectId]
    return (
      <PendingEditContext.Provider value={editor}>
        <PaintEditor
          value={current.fills[0]}
          maxImagePixels={16_000_000}
          nodeId={rectId}
          editor={editor}
          onChange={(next: Paint) => {
            editor.updateProperties([rectId], draft => {
              draft.fills[0] = next
            }, '修改图片填充')
          }}
        />
      </PendingEditContext.Provider>
    )
  }
  await act(async () => { root?.render(<Harness />) })
  const slider = host.querySelector<HTMLInputElement>('[data-testid="image-adjust-controls"] input[type="range"]')
  expect(slider).not.toBeNull()
  return slider!
}

test('image adjust slider commits once when a pointer drag releases outside the input', async () => {
  const { editor, rect } = makeImageEditor()
  const slider = await renderImageAdjust(editor, rect.id)
  const startVersion = editor.state.version
  await act(async () => {
    firePointer(slider, 'pointerdown', 10, 10, 7, 0)
    setRange(slider, 25)
  })
  expect(editor.interactionActive).toBe(true)
  expect(editor.state.doc.nodes[rect.id].fills[0].adjust?.exposure).toBeCloseTo(0.25, 3)
  await act(async () => { firePointer(window, 'pointerup', 300, 300, 7, 0) })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.version).toBe(startVersion + 1)
  expect(editor.canUndo).toBe(true)
  expect(editor.state.doc.nodes[rect.id].fills[0].adjust?.exposure).toBeCloseTo(0.25, 3)
})

test('image adjust slider ignores non-primary pointerdown and cancels on Escape, pointercancel, blur and unmount', async () => {
  const { editor, rect } = makeImageEditor()
  const slider = await renderImageAdjust(editor, rect.id)

  await act(async () => { firePointer(slider, 'pointerdown', 10, 10, 7, 2) })
  expect(editor.interactionActive).toBe(false)

  await act(async () => {
    firePointer(slider, 'pointerdown', 10, 10, 7, 0)
    setRange(slider, 25)
  })
  await act(async () => { firePointer(window, 'pointerup', 300, 300, 7, 0) })
  const committed = editor.state.doc
  const committedVersion = editor.state.version
  expect(committedVersion).toBe(1)

  const assertCancelled = () => {
    expect(editor.interactionActive).toBe(false)
    expect(editor.state.doc).toBe(committed)
    expect(editor.state.version).toBe(committedVersion)
  }

  // pointercancel must roll back, not commit the half-dragged value.
  await act(async () => {
    firePointer(slider, 'pointerdown', 10, 10, 8, 0)
    setRange(slider, -30)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { firePointer(slider, 'pointercancel', 10, 10, 8, 0) })
  assertCancelled()

  // Escape cancels an active pointer drag.
  await act(async () => {
    firePointer(slider, 'pointerdown', 10, 10, 9, 0)
    setRange(slider, -45)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { pressKey(slider, { key: 'Escape' }) })
  assertCancelled()

  // Escape also cancels an active keyboard adjustment transaction.
  await act(async () => { pressKey(slider, { key: 'ArrowRight' }) })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { setRange(slider, 55) })
  await act(async () => { pressKey(slider, { key: 'Escape' }) })
  assertCancelled()

  // Window blur cancels a pointer drag that never received pointerup.
  await act(async () => {
    firePointer(slider, 'pointerdown', 10, 10, 11, 0)
    setRange(slider, 40)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { window.dispatchEvent(new Event('blur')) })
  assertCancelled()

  // Unmounting the popover mid-drag cancels the uncommitted adjustment.
  await act(async () => {
    firePointer(slider, 'pointerdown', 10, 10, 12, 0)
    setRange(slider, 60)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { root?.unmount() })
  root = undefined
  assertCancelled()
})

function makeSelectionEditor() {
  const doc = blank('Selection colors #6226')
  const a = node('rectangle', 0, 0, 40, 40)
  a.fills = [{ ...paint('#ff0000'), opacity: 1 }]
  const b = node('rectangle', 60, 0, 40, 40)
  b.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const editor = track(new Editor(doc))
  editor.select([a.id, b.id])
  return { a, b, editor }
}

async function renderSelectionPanel(editor: Editor) {
  await act(async () => {
    root?.render(
      <PendingEditContext.Provider value={editor}>
        <SelectionColorsPanel editor={editor} />
      </PendingEditContext.Provider>,
    )
  })
  const slider = host.querySelector<HTMLElement>('[role="slider"].sketch-selection-opacity-slider')
  expect(slider).not.toBeNull()
  vi.spyOn(slider!, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 100, bottom: 18, width: 100, height: 18, x: 0, y: 0, toJSON() {},
  })
  return slider!
}

test('selection opacity slider commits when the pointer releases over the window outside the slider', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchSelectionColorsCombineOpacity: true })
  const { a, b, editor } = makeSelectionEditor()
  const slider = await renderSelectionPanel(editor)
  await act(async () => {
    firePointer(slider, 'pointerdown', 75, 10, 7, 0)
    firePointer(window, 'pointermove', 55, 10, 7, 0)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { firePointer(window, 'pointerup', 400, 400, 7, 0) })
  expect(editor.interactionActive).toBe(false)
  expect(editor.canUndo).toBe(true)
  expect(editor.state.version).toBe(1)
  expect(editor.state.doc.nodes[a.id].fills[0].opacity).toBeCloseTo(0.8, 3)
  expect(editor.state.doc.nodes[b.id].fills[0].opacity).toBeCloseTo(0.3, 3)
})

test('selection opacity slider Escape cancels the drag and prevents the canvas gesture', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchSelectionColorsCombineOpacity: true })
  const { editor } = makeSelectionEditor()
  const slider = await renderSelectionPanel(editor)
  const before = editor.state.doc
  await act(async () => {
    firePointer(slider, 'pointerdown', 75, 10, 8, 0)
    firePointer(window, 'pointermove', 25, 10, 8, 0)
  })
  expect(editor.interactionActive).toBe(true)
  let escape!: KeyboardEvent
  await act(async () => { escape = pressKey(slider, { key: 'Escape' }) })
  expect(escape.defaultPrevented).toBe(true)
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)
})

test('selection opacity slider window blur, input blur and unmount cancel instead of committing', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchSelectionColorsCombineOpacity: true })
  const { editor } = makeSelectionEditor()
  const slider = await renderSelectionPanel(editor)
  const before = editor.state.doc

  await act(async () => {
    firePointer(slider, 'pointerdown', 75, 10, 9, 0)
    firePointer(window, 'pointermove', 35, 10, 9, 0)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { window.dispatchEvent(new Event('blur')) })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)

  // Blurring the focused slider also cancels rather than committing.
  await act(async () => { slider.focus() })
  await act(async () => {
    firePointer(slider, 'pointerdown', 75, 10, 10, 0)
    firePointer(window, 'pointermove', 30, 10, 10, 0)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { slider.blur() })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toBe(before)

  // Unmounting the panel mid-drag releases the transaction and restores values.
  await act(async () => {
    firePointer(slider, 'pointerdown', 75, 10, 11, 0)
    firePointer(window, 'pointermove', 20, 10, 11, 0)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { root?.unmount() })
  root = undefined
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

function makeGuidesEditor() {
  const editor = track(new Editor(blank('Guides #6226')))
  editor.set({ rulers: true, tool: 'select' })
  return editor
}

async function renderGuides(editor: Editor) {
  await act(async () => {
    root?.render(<CanvasGuides editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} intercept={() => false} />)
  })
  const layer = host.querySelector<HTMLElement>('.canvas-guide-layer')
  expect(layer).not.toBeNull()
  vi.spyOn(layer!, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  })
  const corner = host.querySelector<HTMLElement>('[data-testid="ruler-origin"]')
  expect(corner).not.toBeNull()
  return { layer: layer!, corner: corner! }
}

test('ruler origin drag commits on pointerup and cancels on Escape', async () => {
  const editor = makeGuidesEditor()
  const { layer, corner } = await renderGuides(editor)

  await act(async () => {
    firePointer(corner, 'pointerdown', 10, 10, 1, 0)
    firePointer(layer, 'pointermove', 120, 80, 1, 0)
  })
  expect(editor.interactionActive).toBe(true)
  expect(getRulerOrigin(editor)).toEqual({ x: 120, y: 80 })
  await act(async () => { firePointer(layer, 'pointerup', 120, 80, 1, 0) })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.version).toBe(1)
  expect(editor.canUndo).toBe(true)

  await act(async () => {
    firePointer(corner, 'pointerdown', 10, 10, 2, 0)
    firePointer(layer, 'pointermove', 60, 40, 2, 0)
  })
  expect(editor.interactionActive).toBe(true)
  expect(getRulerOrigin(editor)).toEqual({ x: 60, y: 40 })
  let escape!: KeyboardEvent
  await act(async () => {
    escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    window.dispatchEvent(escape)
  })
  expect(escape.defaultPrevented).toBe(true)
  expect(editor.interactionActive).toBe(false)
  expect(getRulerOrigin(editor)).toEqual({ x: 120, y: 80 })
  expect(editor.state.version).toBe(1)

  // A late pointerup after Escape must not commit the cancelled origin drag.
  await act(async () => { firePointer(layer, 'pointerup', 60, 40, 2, 0) })
  expect(getRulerOrigin(editor)).toEqual({ x: 120, y: 80 })
  expect(editor.state.version).toBe(1)
})

test('ruler origin drag cancels on window blur and when rulers are hidden', async () => {
  const editor = makeGuidesEditor()
  const { layer, corner } = await renderGuides(editor)

  await act(async () => {
    firePointer(corner, 'pointerdown', 10, 10, 1, 0)
    firePointer(layer, 'pointermove', 150, 90, 1, 0)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { window.dispatchEvent(new Event('blur')) })
  expect(editor.interactionActive).toBe(false)
  expect(getRulerOrigin(editor)).toEqual({ x: 0, y: 0 })
  expect(editor.canUndo).toBe(false)

  await act(async () => {
    firePointer(corner, 'pointerdown', 10, 10, 2, 0)
    firePointer(layer, 'pointermove', 80, 50, 2, 0)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { editor.set({ rulers: false }) })
  expect(editor.interactionActive).toBe(false)
  expect(getRulerOrigin(editor)).toEqual({ x: 0, y: 0 })
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)
})

test('ruler origin drag cancel semantics also apply to pointercancel and unmount', async () => {
  const editor = makeGuidesEditor()
  const { layer, corner } = await renderGuides(editor)
  await act(async () => {
    firePointer(corner, 'pointerdown', 10, 10, 3, 0)
    firePointer(layer, 'pointermove', 90, 70, 3, 0)
  })
  expect(editor.interactionActive).toBe(true)
  expect(getRulerOrigin(editor)).toEqual({ x: 90, y: 70 })
  await act(async () => { firePointer(layer, 'pointercancel', 90, 70, 3, 0) })
  expect(editor.interactionActive).toBe(false)
  expect(getRulerOrigin(editor)).toEqual({ x: 0, y: 0 })
  expect(editor.canUndo).toBe(false)

  await act(async () => {
    firePointer(corner, 'pointerdown', 10, 10, 4, 0)
    firePointer(layer, 'pointermove', 70, 50, 4, 0)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { root?.unmount() })
  root = undefined
  expect(editor.interactionActive).toBe(false)
  expect(getRulerOrigin(editor)).toEqual({ x: 0, y: 0 })
  expect(editor.canUndo).toBe(false)
})
