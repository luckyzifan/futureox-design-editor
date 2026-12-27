// @vitest-environment jsdom
// Regression contracts for #6548 (Sketch padding undo cache sync, rotated Smart
// Layout instance Fit to Content, 4 range sliders' post-Escape drag suppression,
// ImageAdjustControls live readout/lostpointercapture/Escape scoping, and
// GradientPaintDialog outside-click stop HEX commit) and #6573 (rotated frame
// Alt/Dev Mode measurement ticks & pills in SVG + WebGPU, plus 1024x700
// gradient color popover vertical fit and resize docking without offset drift).
// jsdom DOM/CSS/unit contracts only; no real-GPU Electron acceptance claimed.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MeasurementGuides } from './CanvasChromePrimitives'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { Inspector } from './Inspector'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { SketchStackControls } from './SketchStackControls'
import {
  DISTANCE_PILL_BASELINE_LEAD,
  DISTANCE_PILL_EXTRA_HEIGHT,
  DISTANCE_PILL_FONT_SIZE,
  DISTANCE_PILL_GAP,
  DISTANCE_PILL_PAD_X,
  measurementTicks,
  selectionChromeChipWidth,
} from './canvas-measurements'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { insertInstance } from './components'
import { executeFitFrameContent } from './editor-fit-frame-content'
import { Editor } from './engine'
import { NumberField } from './fields'
import { apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { overlayVertices } from './kernel/gpu/canvas-overlay'
import { blank, defaultLayout, node, paint, type Matrix, type Point } from './model'
import { PendingEditContext } from './pending-edit-context'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { getSketchPaddingState } from './sketch-padding-mode'

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let root: Root | undefined
let host: HTMLDivElement
const editors: Editor[] = []
const restores: (() => void)[] = []

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON() { return {} },
  } as DOMRect
}

function setViewport(width: number, height: number) {
  const prevW = Object.getOwnPropertyDescriptor(window, 'innerWidth')
  const prevH = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
  restores.push(() => {
    if (prevW) Object.defineProperty(window, 'innerWidth', prevW)
    if (prevH) Object.defineProperty(window, 'innerHeight', prevH)
  })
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

function setInputValue(input: HTMLInputElement, value: string, emitChange = true) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  if (emitChange) input.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  interfacePreference.reset()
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
  while (restores.length) restores.pop()?.()
  host.remove()
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// Issue #6548 Defect 1: Sketch stack padding mode cache vs Undo
// ---------------------------------------------------------------------------

test('#6548 Sketch stack padding cache reconciles after Undo for both 4-field inspector and canvas handles', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch padding undo #6548')
  const stack = node('frame', 0, 0, 240, 160)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 20, 30, 40] }
  const child = node('rectangle', 40, 10, 80, 40)
  stack.children = [child.id]
  doc.nodes = { [stack.id]: stack, [child.id]: child }
  doc.pages[0].children = [stack.id]
  const editor = track(new Editor(doc))
  editor.select([stack.id])

  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const live = state.doc.nodes[stack.id]
    return (
      <PendingEditContext.Provider value={editor}>
        <SketchStackControls
          layout={live.layout ?? defaultLayout()}
          units={{ x: 1, y: 1 }}
          suggestions={null}
          editor={editor}
          nodeId={stack.id}
          update={patch => {
            editor.updateProperties([stack.id], draft => {
              if (draft.layout) draft.layout = { ...draft.layout, ...patch }
            }, '更新层叠内边距')
          }}
          setOrder={() => {}}
          remove={() => {}}
        />
        <CanvasLayoutHandles
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 600, height: 400 }}
          visible
          uiMode="sketch"
        />
      </PendingEditContext.Provider>
    )
  }

  await act(async () => { root?.render(<Harness />) })
  const toggleBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Toggle individual padding"]')
  expect(toggleBtn?.getAttribute('aria-pressed')).toBe('true')

  // Collapse individual padding -> [10, 40, 10, 40], then Undo -> [10, 20, 30, 40].
  await act(async () => { toggleBtn?.click() })
  expect(editor.state.doc.nodes[stack.id].layout?.padding).toEqual([10, 40, 10, 40])
  expect(getSketchPaddingState(editor, stack.id, editor.state.doc.nodes[stack.id].layout)).toEqual({
    individual: false,
    link: false,
  })

  await act(async () => { editor.undo() })
  expect(editor.state.doc.nodes[stack.id].layout?.padding).toEqual([10, 20, 30, 40])
  expect(getSketchPaddingState(editor, stack.id, editor.state.doc.nodes[stack.id].layout)).toEqual({
    individual: true,
    link: false,
  })

  // Editing Top in the 4-field UI must preserve Bottom (30) instead of overwriting it.
  const topInput = host.querySelector<HTMLInputElement>('input[aria-label="Top padding"]')
  expect(topInput).not.toBeNull()
  await act(async () => {
    topInput?.focus()
    setInputValue(topInput as HTMLInputElement, '50')
    pressKey(topInput as HTMLInputElement, { key: 'Enter' })
  })
  expect(editor.state.doc.nodes[stack.id].layout?.padding).toEqual([50, 20, 30, 40])

  // Undo back to [10, 20, 30, 40] and drag the top canvas padding handle by +15.
  await act(async () => { editor.undo() })
  expect(editor.state.doc.nodes[stack.id].layout?.padding).toEqual([10, 20, 30, 40])
  const handlesHost = host.querySelector<HTMLElement>('.canvas-layout-handles')
  expect(handlesHost).not.toBeNull()
  vi.spyOn(handlesHost as HTMLElement, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 600, 400))
  const topHandle = host.querySelector<SVGGElement>('[data-testid="layout-handle-top"]')
  expect(topHandle).not.toBeNull()
  ;(topHandle as unknown as Element).setPointerCapture = () => {}
  await act(async () => {
    firePointer(topHandle as SVGGElement, 'pointerdown', 120, 10, 3, 0)
    firePointer(handlesHost as HTMLElement, 'pointermove', 120, 25, 3, 0)
    firePointer(handlesHost as HTMLElement, 'pointerup', 120, 25, 3, 0)
  })
  expect(editor.state.doc.nodes[stack.id].layout?.padding).toEqual([25, 20, 30, 40])
})

test('#6548 Sketch stack linked padding cache also reconciles after Undo', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch linked padding undo #6548')
  const stack = node('frame', 0, 0, 200, 120)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 20, 10, 20] }
  doc.nodes = { [stack.id]: stack }
  doc.pages[0].children = [stack.id]
  const editor = track(new Editor(doc))
  editor.select([stack.id])

  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const live = state.doc.nodes[stack.id]
    return (
      <PendingEditContext.Provider value={editor}>
        <SketchStackControls
          layout={live.layout ?? defaultLayout()}
          units={{ x: 1, y: 1 }}
          suggestions={null}
          editor={editor}
          nodeId={stack.id}
          update={patch => {
            editor.updateProperties([stack.id], draft => {
              if (draft.layout) draft.layout = { ...draft.layout, ...patch }
            }, '更新层叠内边距')
          }}
          setOrder={() => {}}
          remove={() => {}}
        />
      </PendingEditContext.Provider>
    )
  }

  await act(async () => { root?.render(<Harness />) })
  const linkBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Link padding values"]')
  await act(async () => { linkBtn?.click() })
  expect(editor.state.doc.nodes[stack.id].layout?.padding).toEqual([10, 10, 10, 10])
  expect(getSketchPaddingState(editor, stack.id, editor.state.doc.nodes[stack.id].layout)).toEqual({
    individual: false,
    link: true,
  })

  await act(async () => { editor.undo() })
  expect(editor.state.doc.nodes[stack.id].layout?.padding).toEqual([10, 20, 10, 20])
  expect(getSketchPaddingState(editor, stack.id, editor.state.doc.nodes[stack.id].layout)).toEqual({
    individual: false,
    link: false,
  })
  expect(linkBtn?.getAttribute('aria-pressed')).toBe('false')

  // Editing Horizontal after Undo must not overwrite Vertical (10).
  const horizInput = host.querySelector<HTMLInputElement>('input[aria-label="Horizontal padding"]')
  expect(horizInput).not.toBeNull()
  await act(async () => {
    horizInput?.focus()
    setInputValue(horizInput as HTMLInputElement, '32')
    pressKey(horizInput as HTMLInputElement, { key: 'Enter' })
  })
  expect(editor.state.doc.nodes[stack.id].layout?.padding).toEqual([10, 32, 10, 32])
})

// ---------------------------------------------------------------------------
// Issue #6548 Defect 2: Rotated Smart Layout instance Fit to Content drift
// ---------------------------------------------------------------------------

test('#6548 rotated Sketch Smart Layout instance Fit to Content preserves world anchor with zero drift', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Rotated Smart Layout Fit #6548')
  const master = node('frame', 0, 0, 200, 60)
  master.component = { variants: {}, properties: {} }
  const label = node('rectangle', 20, 15, 60, 30)
  master.children = [label.id]
  doc.nodes = { [master.id]: master, [label.id]: label }
  doc.pages[0].children = [master.id]
  setSketchNodeBinding(doc, master, 'sketchSmartLayout', JSON.stringify({
    axis: 0,
    anchor: 1,
    leading: 20,
    trailing: 20,
  }))
  const inst = insertInstance(doc, master.id, doc.pages[0].id, { x: 280, y: 300 })
  expect(inst).toBeTruthy()
  const instNode = doc.nodes[inst]
  // Rotate 90 degrees clockwise: [0, 1, -1, 0, 280, 300] -> world center (250, 400).
  instNode.transform = [0, 1, -1, 0, 280, 300]
  const editor = track(new Editor(doc))
  editor.select([inst])

  const beforeCenter = apply(worldMatrix(editor.state.doc, inst), { x: instNode.width / 2, y: instNode.height / 2 })
  executeFitFrameContent(editor, editor.state.doc, () => [])
  const afterNode = editor.state.doc.nodes[inst]
  const afterCenter = apply(worldMatrix(editor.state.doc, inst), { x: afterNode.width / 2, y: afterNode.height / 2 })

  expect(afterNode.width).toBeCloseTo(100, 5)
  expect(Math.hypot(afterCenter.x - beforeCenter.x, afterCenter.y - beforeCenter.y)).toBeLessThan(1e-6)

  // Also test 45-degree rotation with trailing anchor (anchor === 2).
  const doc45 = blank('Rotated 45 Smart Layout Fit #6548')
  const master45 = node('frame', 0, 0, 200, 60)
  master45.component = { variants: {}, properties: {} }
  const child45 = node('rectangle', 10, 10, 80, 40)
  master45.children = [child45.id]
  doc45.nodes = { [master45.id]: master45, [child45.id]: child45 }
  doc45.pages[0].children = [master45.id]
  setSketchNodeBinding(doc45, master45, 'sketchSmartLayout', JSON.stringify({
    axis: 0,
    anchor: 2,
    leading: 10,
    trailing: 10,
  }))
  const inst45 = insertInstance(doc45, master45.id, doc45.pages[0].id, { x: 100, y: 100 })
  const c = Math.SQRT1_2
  doc45.nodes[inst45].transform = [c, c, -c, c, 100, 100]
  const editor45 = track(new Editor(doc45))
  editor45.select([inst45])

  const beforeTrailing = apply(worldMatrix(editor45.state.doc, inst45), { x: 200, y: 30 })
  executeFitFrameContent(editor45, editor45.state.doc, () => [])
  const after45 = editor45.state.doc.nodes[inst45]
  const afterTrailing = apply(worldMatrix(editor45.state.doc, inst45), { x: after45.width, y: 30 })
  expect(after45.width).toBeCloseTo(100, 5)
  expect(Math.hypot(afterTrailing.x - beforeTrailing.x, afterTrailing.y - beforeTrailing.y)).toBeLessThan(1e-6)
})

// ---------------------------------------------------------------------------
// Issue #6548 Defect 3: 4 range sliders post-Escape suppression + ImageAdjustControls + Gradient HEX
// ---------------------------------------------------------------------------

test('#6548 NumberField slider Escape suppresses lingering drag events without writing undo history', async () => {
  const doc = blank('NumberField slider Escape #6548')
  const shape = node('rectangle', 0, 0, 100, 100)
  shape.opacity = 0.5
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  const editor = track(new Editor(doc))
  editor.select([shape.id])

  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return (
      <PendingEditContext.Provider value={editor}>
        <NumberField
          label="不透明度"
          sliderLabel="不透明度滑块"
          historyLabel="不透明度"
          value={state.doc.nodes[shape.id].opacity}
          min={0}
          max={1}
          step={0.01}
          sliderScale={100}
          sliderStep={0.01}
          onChange={opacity => {
            editor.updateProperties([shape.id], draft => { draft.opacity = opacity }, '修改不透明度')
          }}
        />
      </PendingEditContext.Provider>
    )
  }

  await act(async () => { root?.render(<Harness />) })
  const slider = host.querySelector<HTMLInputElement>('input[type="range"][aria-label="不透明度滑块"]')
  expect(slider).not.toBeNull()

  await act(async () => {
    firePointer(slider as HTMLInputElement, 'pointerdown', 10, 10, 7, 0)
    setInputValue(slider as HTMLInputElement, '80')
  })
  expect(editor.interactionActive).toBe(true)
  expect(editor.state.doc.nodes[shape.id].opacity).toBeCloseTo(0.8, 3)

  await act(async () => { pressKey(window, { key: 'Escape' }) })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc.nodes[shape.id].opacity).toBeCloseTo(0.5, 3)
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)

  // Lingering range moves while mouse button stays held must not write undo entries.
  await act(async () => {
    setInputValue(slider as HTMLInputElement, '79')
    setInputValue(slider as HTMLInputElement, '78')
    setInputValue(slider as HTMLInputElement, '77')
  })
  expect(editor.state.doc.nodes[shape.id].opacity).toBeCloseTo(0.5, 3)
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)
  expect(slider?.value).toBe('50')

  // Releasing pointer and starting a new drag commits normally.
  await act(async () => { firePointer(window, 'pointerup', 20, 10, 7, 0) })
  await act(async () => {
    firePointer(slider as HTMLInputElement, 'pointerdown', 10, 10, 8, 0)
    setInputValue(slider as HTMLInputElement, '65')
    firePointer(window, 'pointerup', 20, 10, 8, 0)
  })
  expect(editor.state.doc.nodes[shape.id].opacity).toBeCloseTo(0.65, 3)
  expect(editor.state.version).toBe(1)
})

test('#6548 ImageAdjustControls live readout, Escape isolation, lingering drag guard and lostpointercapture', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('ImageAdjust #6548')
  const rectNode = node('rectangle', 20, 20, 120, 80)
  rectNode.fills = [{ ...paint('#ffffff'), kind: 'image', image: PNG_1X1 }]
  doc.nodes = { [rectNode.id]: rectNode }
  doc.pages[0].children = [rectNode.id]
  const editor = track(new Editor(doc))
  editor.select([rectNode.id])

  // Mount full Inspector so panelSnapshot() freezes during editor.begin().
  await act(async () => {
    root?.render(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
  })
  const swatch = host.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')
  expect(swatch).not.toBeNull()
  await act(async () => { swatch?.click() })

  const popover = () => document.querySelector<HTMLElement>('.property-color-popover')
  expect(popover()).not.toBeNull()
  const row = popover()?.querySelector<HTMLLabelElement>('[data-testid="image-adjust-controls"] .adjust-row')
  const slider = row?.querySelector<HTMLInputElement>('input[type="range"]')
  const readout = () => row?.querySelector<HTMLSpanElement>('.adjust-value')?.textContent
  expect(slider).not.toBeNull()
  expect(readout()).toBe('0')

  // Live readout updates mid-drag even while editor.begin() freezes panelSnapshot().
  await act(async () => {
    firePointer(slider as HTMLInputElement, 'pointerdown', 10, 10, 9, 0)
    setInputValue(slider as HTMLInputElement, '42')
  })
  expect(editor.interactionActive).toBe(true)
  expect(readout()).toBe('42')

  // Escape cancels only the slider drag and keeps the host color popover open.
  await act(async () => { pressKey(slider as HTMLInputElement, { key: 'Escape' }) })
  expect(editor.interactionActive).toBe(false)
  expect(popover()).not.toBeNull()
  expect(readout()).toBe('0')
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)

  // Lingering range moves while pointer 9 is still held do not spam undo stack.
  await act(async () => {
    setInputValue(slider as HTMLInputElement, '41')
    setInputValue(slider as HTMLInputElement, '40')
  })
  expect(editor.state.doc.nodes[rectNode.id].fills[0].adjust?.exposure ?? 0).toBe(0)
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)

  // Release pointer 9, start pointer 10, then lose pointer capture mid-drag.
  await act(async () => { firePointer(window, 'pointerup', 10, 10, 9, 0) })
  await act(async () => {
    firePointer(slider as HTMLInputElement, 'pointerdown', 10, 10, 10, 0)
    setInputValue(slider as HTMLInputElement, '30')
  })
  expect(editor.interactionActive).toBe(true)
  expect(readout()).toBe('30')
  await act(async () => { firePointer(slider as HTMLInputElement, 'lostpointercapture', 10, 10, 10, 0) })
  expect(editor.interactionActive).toBe(false)
  expect(readout()).toBe('0')
  expect(editor.state.version).toBe(0)
  await act(async () => { setInputValue(slider as HTMLInputElement, '29') })
  expect(editor.state.version).toBe(0)
  await act(async () => { firePointer(window, 'pointerup', 10, 10, 10, 0) })

  // Escape when idle closes the host popover cleanly.
  await act(async () => { pressKey(slider as HTMLInputElement, { key: 'Escape' }) })
  expect(popover()).toBeNull()
})

test('#6548 SelectionColorsPanel opacity slider Escape suppresses lingering drag events', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchSelectionColorsCombineOpacity: true })
  const doc = blank('SelectionColors Escape #6548')
  const a = node('rectangle', 0, 0, 40, 40)
  a.fills = [{ ...paint('#ff0000'), opacity: 1 }]
  const b = node('rectangle', 60, 0, 40, 40)
  b.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = track(new Editor(doc))
  editor.select([a.id, b.id])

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

  await act(async () => {
    firePointer(slider!, 'pointerdown', 75, 10, 11, 0)
    firePointer(window, 'pointermove', 35, 10, 11, 0)
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { pressKey(slider!, { key: 'Escape' }) })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)

  // Lingering drag moves while pointer 11 is still held must not write undo entries.
  await act(async () => {
    firePointer(window, 'pointermove', 36, 10, 11, 0)
    firePointer(window, 'pointermove', 37, 10, 11, 0)
  })
  expect(editor.state.doc.nodes[a.id].fills[0].opacity).toBeCloseTo(1, 3)
  expect(editor.state.doc.nodes[b.id].fills[0].opacity).toBeCloseTo(0.5, 3)
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)

  // Releasing pointer 11 allows subsequent drags to commit cleanly.
  await act(async () => { firePointer(window, 'pointerup', 10, 10, 11, 0) })
  await act(async () => {
    firePointer(slider!, 'pointerdown', 75, 10, 12, 0)
    firePointer(window, 'pointermove', 55, 10, 12, 0)
    firePointer(window, 'pointerup', 55, 10, 12, 0)
  })
  expect(editor.state.version).toBe(1)
  expect(editor.state.doc.nodes[a.id].fills[0].opacity).toBeCloseTo(0.8, 3)
})

test('#6548 ColorPickerPopover Hue/Opacity sliders suppress post-Escape drag and GradientPaintDialog commits unfocused HEX on outside click', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Gradient popover #6548')
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.fills = [{
    ...paint('#ff0000'),
    kind: 'linear',
    color: '#ff0000',
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ],
  }]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  const editor = track(new Editor(doc))
  editor.select([shape.id])

  await act(async () => {
    root?.render(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
  })
  const swatch = host.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')
  await act(async () => { swatch?.click() })
  const popover = document.querySelector<HTMLElement>('.property-color-popover')
  expect(popover).not.toBeNull()

  const hue = popover?.querySelector<HTMLInputElement>('input.property-color-hue')
  const alpha = popover?.querySelector<HTMLInputElement>('input.property-color-opacity')
  expect(hue).not.toBeNull()
  expect(alpha).not.toBeNull()

  // Hue slider Escape cancels drag and blocks lingering changes until pointerup.
  await act(async () => {
    firePointer(hue as HTMLInputElement, 'pointerdown', 10, 10, 13, 0)
    setInputValue(hue as HTMLInputElement, '180')
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { pressKey(window, { key: 'Escape' }) })
  expect(editor.interactionActive).toBe(false)
  expect(document.querySelector('.property-color-popover')).not.toBeNull()
  expect(editor.state.doc.nodes[shape.id].fills[0].stops[0].color.toLowerCase()).toBe('#ff0000')
  expect(editor.state.version).toBe(0)

  await act(async () => {
    setInputValue(hue as HTMLInputElement, '182')
    setInputValue(hue as HTMLInputElement, '184')
  })
  expect(editor.state.doc.nodes[shape.id].fills[0].stops[0].color.toLowerCase()).toBe('#ff0000')
  expect(editor.state.version).toBe(0)
  expect(editor.canUndo).toBe(false)
  await act(async () => { firePointer(window, 'pointerup', 10, 10, 13, 0) })

  // Opacity slider Escape cancels drag and blocks lingering changes until pointerup.
  await act(async () => {
    firePointer(alpha as HTMLInputElement, 'pointerdown', 10, 10, 14, 0)
    setInputValue(alpha as HTMLInputElement, '40')
  })
  expect(editor.interactionActive).toBe(true)
  await act(async () => { pressKey(window, { key: 'Escape' }) })
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.version).toBe(0)
  await act(async () => { setInputValue(alpha as HTMLInputElement, '42') })
  expect(editor.state.doc.nodes[shape.id].fills[0].stops[0].color.toLowerCase()).toBe('#ff0000')
  expect(editor.state.version).toBe(0)
  await act(async () => { firePointer(window, 'pointerup', 10, 10, 14, 0) })

  // Edit stop 1 HEX without blurring or pressing Enter, then click outside the popover.
  const stopHex = popover?.querySelector<HTMLInputElement>('.popover-gradient-stop-hex')
  expect(stopHex).not.toBeNull()
  await act(async () => {
    stopHex?.focus()
    setInputValue(stopHex as HTMLInputElement, '00aa55')
  })
  // Click outside BEFORE any blur fires: capture pointerdown must flush stopHexDraft.
  const outside = document.createElement('div')
  document.body.append(outside)
  await act(async () => { firePointer(outside, 'pointerdown', 10, 10, 15, 0) })
  expect(document.querySelector('.property-color-popover')).toBeNull()
  expect(editor.state.doc.nodes[shape.id].fills[0].stops[0].color.toLowerCase()).toBe('#00aa55')
})

// ---------------------------------------------------------------------------
// Issue #6573 Defect 1: Rotated frame measurements in SVG & WebGPU
// ---------------------------------------------------------------------------

function pillScreenRect(anchor: Point, offset: Point, text: string, zoom = 1) {
  const boxW = selectionChromeChipWidth(text, DISTANCE_PILL_FONT_SIZE) + DISTANCE_PILL_PAD_X * 2
  const boxH = DISTANCE_PILL_FONT_SIZE + DISTANCE_PILL_EXTRA_HEIGHT
  const baselineFromTop = DISTANCE_PILL_FONT_SIZE + DISTANCE_PILL_BASELINE_LEAD
  const cx = anchor.x * zoom + offset.x
  const baselineY = anchor.y * zoom + offset.y
  return {
    left: cx - boxW / 2,
    right: cx + boxW / 2,
    top: baselineY - baselineFromTop,
    bottom: baselineY - baselineFromTop + boxH,
  }
}

function minCornerLineDistance(box: { left: number; right: number; top: number; bottom: number }, a: Point, b: Point) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  const nx = -dy / len
  const ny = dx / len
  const corners = [
    { x: box.left, y: box.top },
    { x: box.right, y: box.top },
    { x: box.right, y: box.bottom },
    { x: box.left, y: box.bottom },
  ]
  const signed = corners.map(p => (p.x - a.x) * nx + (p.y - a.y) * ny)
  const allPos = signed.every(d => d > 0)
  const allNeg = signed.every(d => d < 0)
  if (!allPos && !allNeg) return 0
  return Math.min(...signed.map(Math.abs))
}

test('#6573 rotated frame Alt/Dev Mode measurements render perpendicular ticks and non-overlapping pills in SVG and WebGPU', async () => {
  const doc = blank('Rotated measure #6573')
  const frame = node('frame', 0, 0, 300, 200)
  const a = node('rectangle', 0, 0, 100, 100)
  const b = node('rectangle', 140, 0, 100, 100)
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [frame.id]

  // 90° clockwise rotation: local (100,50)->(140,50) maps to world (50,180)->(50,220).
  const rot90: Matrix = [0, 1, -1, 0, 100, 80]
  const overlay90 = canvasOverlayCommands({
    document: doc,
    pageId: doc.pages[0].id,
    epoch: 1,
    tool: 'select',
    pixelGrid: false,
    canTransform: true,
    selected: [],
    owners: [],
    frameTitles: [],
    localSelection: null,
    selectionCorners: [],
    selectionBox: { x: 0, y: 0, width: 100, height: 100 },
    measurementSelectionBounds: { x: 0, y: 0, width: 100, height: 100 },
    measurementTarget: { id: b.id, bounds: { x: 140, y: 0, width: 100, height: 100 } },
    measurementTransform: rot90,
    zoom: 1,
    uiMode: 'figma',
  })

  expect(overlay90.commands.measurements).toHaveLength(1)
  const line90 = overlay90.commands.measurements[0]
  expect(line90.from).toEqual({ x: 50, y: 180 })
  expect(line90.to).toEqual({ x: 50, y: 220 })
  expect(line90.axis).toBe('vertical')

  // Ticks must be strictly perpendicular to (0, 40): dot === 0, |cross| === 240.
  const ticks90 = measurementTicks(line90, 1)
  const seg90 = { x: line90.to.x - line90.from.x, y: line90.to.y - line90.from.y }
  for (const [t0, t1] of ticks90) {
    const tv = { x: t1.x - t0.x, y: t1.y - t0.y }
    expect(seg90.x * tv.x + seg90.y * tv.y).toBeCloseTo(0, 6)
    expect(Math.abs(seg90.x * tv.y - seg90.y * tv.x)).toBeCloseTo(240, 6)
    expect(Math.hypot(tv.x, tv.y)).toBeCloseTo(6, 6)
  }

  // Distance pill must clear the vertical line x=50 by at least DISTANCE_PILL_GAP (6px).
  const measureLabels90 = overlay90.commands.labels.filter(l => l.kind === 'measurement')
  expect(measureLabels90).toHaveLength(1)
  const pillBox90 = pillScreenRect(measureLabels90[0].anchor, measureLabels90[0].offset, measureLabels90[0].text, 1)
  expect(minCornerLineDistance(pillBox90, line90.from, line90.to)).toBeGreaterThanOrEqual(DISTANCE_PILL_GAP - 1e-6)

  // SVG renderer emits exact perpendicular edge ticks and shifted pill coordinates.
  await act(async () => {
    root?.render(
      <svg width={400} height={400}>
        <MeasurementGuides
          measurements={overlay90.commands.measurements}
          labels={measureLabels90}
          zoom={1}
          hidden={false}
          crisp
        />
      </svg>,
    )
  })
  const svgTicks = [...host.querySelectorAll<SVGLineElement>('line[data-measure="edge"]')]
  expect(svgTicks).toHaveLength(2)
  for (const tick of svgTicks) {
    const tx = Number(tick.getAttribute('x2')) - Number(tick.getAttribute('x1'))
    const ty = Number(tick.getAttribute('y2')) - Number(tick.getAttribute('y1'))
    expect(Math.abs(tx)).toBeCloseTo(6, 5)
    expect(Math.abs(ty)).toBeCloseTo(0, 5)
  }

  // WebGPU overlay vertices must emit horizontal 6px tick quads at y=180 and y=220 (not collinear on x=50).
  const gpuVerts = overlayVertices(overlay90.commands, { x: 0, y: 0, zoom: 1 }, 800, 600)
  // 1 main line + 2 tick lines = 3 quads = 18 vertices * 8 floats = 144 floats.
  expect(gpuVerts.length).toBe(144)
  const xs: number[] = []
  for (let i = 0; i < gpuVerts.length; i += 8) xs.push(gpuVerts[i])
  // Horizontal ticks extend from x=47 to x=53 (span >= 5.5px, vs 1px stroke if collinear!).
  expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(5.5)

  // 45° rotated frame: ticks perpendicular and pill box completely clear of the 45° redline.
  const c = Math.SQRT1_2
  const rot45: Matrix = [c, c, -c, c, 200, 100]
  const overlay45 = canvasOverlayCommands({
    document: doc,
    pageId: doc.pages[0].id,
    epoch: 1,
    tool: 'select',
    pixelGrid: false,
    canTransform: true,
    selected: [],
    owners: [],
    frameTitles: [],
    localSelection: null,
    selectionCorners: [],
    selectionBox: { x: 0, y: 0, width: 100, height: 100 },
    measurementSelectionBounds: { x: 0, y: 0, width: 100, height: 100 },
    measurementTarget: { id: b.id, bounds: { x: 140, y: 0, width: 100, height: 100 } },
    measurementTransform: rot45,
    zoom: 1,
    uiMode: 'figma',
  })
  const line45 = overlay45.commands.measurements[0]
  const seg45 = { x: line45.to.x - line45.from.x, y: line45.to.y - line45.from.y }
  for (const [t0, t1] of measurementTicks(line45, 1)) {
    const tv = { x: t1.x - t0.x, y: t1.y - t0.y }
    expect(seg45.x * tv.x + seg45.y * tv.y).toBeCloseTo(0, 6)
    expect(Math.hypot(tv.x, tv.y)).toBeCloseTo(6, 6)
  }
  const label45 = overlay45.commands.labels.find(l => l.kind === 'measurement')
  expect(label45).toBeTruthy()
  const pillBox45 = pillScreenRect(label45!.anchor, label45!.offset, label45!.text, 1)
  expect(minCornerLineDistance(pillBox45, line45.from, line45.to)).toBeGreaterThanOrEqual(DISTANCE_PILL_GAP - 1e-6)

  // Zero-length touching siblings inside 90° rotated frame still get rotated perpendicular ticks.
  const overlayTouch = canvasOverlayCommands({
    document: doc,
    pageId: doc.pages[0].id,
    epoch: 1,
    tool: 'select',
    pixelGrid: false,
    canTransform: true,
    selected: [],
    owners: [],
    frameTitles: [],
    localSelection: null,
    selectionCorners: [],
    selectionBox: { x: 0, y: 0, width: 100, height: 100 },
    measurementSelectionBounds: { x: 0, y: 0, width: 100, height: 100 },
    measurementTarget: { id: b.id, bounds: { x: 100, y: 0, width: 100, height: 100 } },
    measurementTransform: rot90,
    zoom: 1,
    uiMode: 'figma',
  })
  const touchGap = overlayTouch.commands.measurements.find(m => m.role === 'gap')
  expect(touchGap).toBeTruthy()
  const touchTicks = measurementTicks(touchGap!, 1)
  expect(Math.abs(touchTicks[0][1].x - touchTicks[0][0].x)).toBeCloseTo(6, 5)
  expect(Math.abs(touchTicks[0][1].y - touchTicks[0][0].y)).toBeCloseTo(0, 5)

  // Nested padding inside a 90° rotated frame keeps every pill clear of its rotated padding line.
  const overlayPad = canvasOverlayCommands({
    document: doc,
    pageId: doc.pages[0].id,
    epoch: 1,
    tool: 'select',
    pixelGrid: false,
    canTransform: true,
    selected: [],
    owners: [],
    frameTitles: [],
    localSelection: null,
    selectionCorners: [],
    selectionBox: { x: 40, y: 30, width: 50, height: 40 },
    measurementSelectionBounds: { x: 40, y: 30, width: 50, height: 40 },
    measurementTarget: { id: frame.id, bounds: { x: 0, y: 0, width: 200, height: 160 } },
    measurementTransform: rot90,
    zoom: 1,
    uiMode: 'figma',
  })
  const padLines = overlayPad.commands.measurements.filter(m => m.role === 'padding')
  const padLabels = overlayPad.commands.labels.filter(l => l.kind === 'measurement')
  expect(padLines).toHaveLength(4)
  expect(padLabels).toHaveLength(4)
  for (let i = 0; i < padLines.length; i++) {
    const box = pillScreenRect(padLabels[i].anchor, padLabels[i].offset, padLabels[i].text, 1)
    expect(minCornerLineDistance(box, padLines[i].from, padLines[i].to)).toBeGreaterThanOrEqual(DISTANCE_PILL_GAP - 1e-6)
  }
})

// ---------------------------------------------------------------------------
// Issue #6573 Defect 2: 1024x700 gradient color popover compact fit & docking
// ---------------------------------------------------------------------------

test('#6573 gradient color popover stays docked to right inspector after 1440->1024 resize and uses compact gradient layout', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  setViewport(1440, 900)

  const doc = blank('Gradient docking #6573')
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.fills = [{
    ...paint('#3366ff'),
    kind: 'linear',
    angle: 90,
    stops: [
      { offset: 0, color: '#3366ff' },
      { offset: 1, color: '#ff6633' },
    ],
  }]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  const editor = track(new Editor(doc))
  editor.select([shape.id])

  let inspectorLeft = 1200
  let triggerLeft = 1218
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  const origRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('properties-workspace')) return rect(inspectorLeft, 0, 240, window.innerHeight)
    if (this.classList.contains('color-swatch-trigger')) return rect(triggerLeft, 180, 16, 16)
    if (this.classList.contains('property-color-popover')) {
      const left = Number.parseFloat(this.style.left) || 0
      const top = Number.parseFloat(this.style.top) || 0
      return rect(left, top, 252, 540)
    }
    return origRect.call(this)
  })
  host.append(workspace)
  root = createRoot(workspace)

  await act(async () => {
    root?.render(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
  })
  const swatch = workspace.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')
  expect(swatch).not.toBeNull()
  await act(async () => { swatch?.click() })

  const popover = document.querySelector<HTMLElement>('.property-color-popover')
  expect(popover).not.toBeNull()
  expect(popover?.dataset.paintKind).toBe('gradient')
  // Contrast defaults to collapsed on gradients to keep SV/Hue/Alpha/HEX visible on 1024x700,
  // while staying 1-click toggleable.
  const contrastToggle = popover?.querySelector<HTMLButtonElement>('[data-testid="color-contrast-toggle"]')
  expect(contrastToggle?.getAttribute('aria-pressed')).toBe('false')
  expect(popover?.querySelector('.property-color-area')).not.toBeNull()
  expect(popover?.querySelector('input.property-color-hue')).not.toBeNull()
  expect(popover?.querySelector('input.property-color-opacity')).not.toBeNull()
  expect(popover?.querySelector('input[aria-label="填充颜色值"]')).not.toBeNull()
  expect(popover?.querySelector('input[aria-label="填充不透明度 %"]')).not.toBeNull()

  // Initial 1440x900 dock: 1200 - 8 - 252 = 940px.
  expect(popover?.style.left).toBe('940px')
  expect(popover?.getAttribute('data-panel-offset-x')).toBeNull()

  // Resize window to 1024x700: right inspector moves to x=784..1024.
  // Popover must dock cleanly to x=524..776 (8px gap to inspector), never drifting 184px to x=348!
  inspectorLeft = 784
  triggerLeft = 802
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 })
  await act(async () => { window.dispatchEvent(new Event('resize')) })

  expect(popover?.style.left).toBe('524px')
  expect(popover?.getAttribute('data-panel-offset-x')).toBeNull()
  expect(localStorage.getItem('futureox.sketch.floating.color-panel')).toBeNull()

  // Contrast remains 1-click toggleable when desired.
  await act(async () => { contrastToggle?.click() })
  expect(contrastToggle?.getAttribute('aria-pressed')).toBe('true')
  expect(popover?.querySelector('.property-color-contrast')).not.toBeNull()

  // User-dragged popover still re-clamps against the UPDATED dock anchor (not stale pre-resize DOM).
  inspectorLeft = 1200
  triggerLeft = 1218
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(popover?.style.left).toBe('940px')
  const tabsHandle = popover?.querySelector<HTMLElement>('.property-color-tabs')
  expect(tabsHandle).not.toBeNull()
  await act(async () => {
    firePointer(tabsHandle as HTMLElement, 'pointerdown', 960, 20, 21, 0)
    firePointer(window, 'pointermove', 940, 30, 21, 0)
    firePointer(window, 'pointerup', 940, 30, 21, 0)
  })
  expect(popover?.style.left).toBe('920px')
  inspectorLeft = 784
  triggerLeft = 802
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 })
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(popover?.style.left).toBe('504px')

  // Verify compact gradient CSS rules in styles.css.
  const css = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
  expect(css).toContain('.property-color-popover label.property-color-blend')
  expect(css).toContain('.property-color-popover[data-paint-kind="gradient"]')
  expect(css).toContain('.property-color-popover[data-paint-kind="gradient"] .popover-gradient-stop-list')
  expect(css).toContain('@media (max-height: 760px)')
})
