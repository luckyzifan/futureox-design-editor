import { installTestGlobals } from './test-dom'
// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { apply, bounds, boxPoints, scene } from './geometry'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { selectionLocalBounds } from './canvas-view'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { emptySystem } from './design-system'
import { DEFAULT_SKETCH_MEASURE_COLOR, interfacePreference } from './interface-preference'
import { blank, defaultSizing, defaultTextStyle, effect, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { SPACING_RED } from './canvas-measurements'
import { ALIGNMENT_GUIDE, overlayVertices, type CanvasOverlay } from './kernel/gpu/canvas-overlay'
import { residentFrameMessage, residentFrameSignature } from './kernel/gpu/resident-frame'
import type { ResidentFrame } from './kernel/gpu/resident-presenter'
import { rasterizeCanvasLabel } from './kernel/gpu/canvas-labels'
import { applySketchLayerStyle, captureLayerStyle } from './sketch-layer-style'
import { defaultSketchFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { SketchInsertionDialog } from './SketchInsertionDialog'

const roots: Root[] = []

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

function mount(element: React.ReactElement) {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(element))
  return host
}

function overlayFixture(options: { uiMode?: 'figma' | 'sketch'; measureColor?: string } = {}) {
  const frame = node('frame', 0, 0, 300, 200)
  const left = node('rectangle', 0, 0, 40, 40)
  const right = node('rectangle', 100, 0, 40, 40)
  frame.children = [left.id, right.id]
  const doc = blank('Overlay color')
  doc.nodes = { [frame.id]: frame, [left.id]: left, [right.id]: right }
  doc.pages[0].children = [frame.id]
  const entries = scene(doc, doc.pages[0].id)
  const selected = entries.find(entry => entry.id === left.id)!
  const target = entries.find(entry => entry.id === right.id)!
  const frameTitle = entries.find(entry => entry.id === frame.id)!
  const local = selectionLocalBounds(doc, left.id)
  const corners = boxPoints(local).map(point => apply(selected.matrix, point))
  return canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [selected], owners: [left.id], frameTitles: [frameTitle],
    localSelection: local, selectionCorners: corners, selectionBox: bounds(corners),
    measurementTarget: { id: right.id, bounds: target.bounds }, ...options,
  })
}

test('#5431 GPU overlay measurements, labels, and guides use the Sketch measurement color', () => {
  const view = { x: 0, y: 0, zoom: 1 }
  const measurements = [{ from: { x: 0, y: 0 }, to: { x: 20, y: 0 }, axis: 'horizontal' as const }]
  const vertices = (overlay: CanvasOverlay) => overlayVertices(overlay, view, 80, 40)
  const color = (data: Float32Array, quad = 0) =>
    [0, 1, 2, 3].map(offset => data[quad * 48 + 2 + offset])

  const custom = vertices({ pixelGrid: false, measurements, measureColor: '#00aa44' })
  expect(color(custom)).toEqual(Array.from(new Float32Array([0, 0xaa / 255, 0x44 / 255, 1])))
  const fallback = vertices({ pixelGrid: false, measurements })
  expect(color(fallback)).toEqual(Array.from(new Float32Array(
    [Number.parseInt(SPACING_RED.slice(1, 3), 16), Number.parseInt(SPACING_RED.slice(3, 5), 16),
      Number.parseInt(SPACING_RED.slice(5, 7), 16), 255].map(channel => channel / 255))))

  const alpha = color(vertices({ pixelGrid: false, measurements, measureColor: '#112233cc' }))
  const alphaByte = 0xcc / 255
  expect(alpha[0]).toBeCloseTo((0x11 / 255) * alphaByte, 5)
  expect(alpha[1]).toBeCloseTo((0x22 / 255) * alphaByte, 5)
  expect(alpha[2]).toBeCloseTo((0x33 / 255) * alphaByte, 5)
  expect(alpha[3]).toBeCloseTo(alphaByte, 5)
  const rgba = color(vertices({ pixelGrid: false, measurements, measureColor: 'rgba(0, 170, 68, 0.5)' }))
  expect(rgba[0]).toBe(0)
  expect(rgba[1]).toBeCloseTo((0xaa / 255) * 0.5, 5)
  expect(rgba[2]).toBeCloseTo((0x44 / 255) * 0.5, 5)
  expect(rgba[3]).toBe(0.5)

  const guide = [{ axis: 'x' as const, position: 10, start: 0, end: 20 }]
  expect(color(vertices({ pixelGrid: false, guides: guide, measureColor: '#00aa44' })))
    .toEqual(Array.from(new Float32Array([0, 0xaa / 255, 0x44 / 255, 1])))
  expect(color(vertices({ pixelGrid: false, guides: guide }))).toEqual(Array.from(new Float32Array(
    [Number.parseInt(ALIGNMENT_GUIDE.slice(1, 3), 16), Number.parseInt(ALIGNMENT_GUIDE.slice(3, 5), 16),
      Number.parseInt(ALIGNMENT_GUIDE.slice(5, 7), 16), 255].map(channel => channel / 255))))

  const labelOverlay: CanvasOverlay = {
    pixelGrid: false, measureColor: '#00aa44', measurements,
    labels: [{ anchor: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, text: '120', size: 11,
      color: '#ffffff', frame: 'measure', accent: '#00aa44' }],
  }
  const frame: ResidentFrame = { view, width: 80, height: 40, dpr: 1, items: [], overlay: labelOverlay }
  const wire = residentFrameMessage(frame)
  expect(wire.overlay?.measureColor).toBe('#00aa44')
  expect(wire.overlay?.labels?.[0]?.accent).toBe('#00aa44')
  expect(Array.from(overlayVertices(wire.overlay!, view, 80, 40))).toEqual(Array.from(vertices(labelOverlay)))
  const other = residentFrameMessage({ ...frame, overlay: { ...labelOverlay, measureColor: '#ff0000' } })
  expect(residentFrameSignature(wire)).not.toBe(residentFrameSignature(other))

  // The GPU label rasterizer fills the distance chip from the label accent.
  const fills: string[] = []
  class FakeContext {
    font = ''
    fillStyle = ''
    strokeStyle = ''
    lineWidth = 1
    measureText() {
      return { actualBoundingBoxLeft: 0, actualBoundingBoxRight: 18, actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2, width: 18 }
    }
    setTransform() {}
    beginPath() {}
    moveTo() {}
    arcTo() {}
    closePath() {}
    stroke() {}
    fill() { fills.push(String(this.fillStyle)) }
    strokeText() {}
    fillText() {}
  }
  class FakeOffscreenCanvas {
    constructor(public width: number, public height: number) {}
    getContext() { return new FakeContext() }
  }
  installTestGlobals({ OffscreenCanvas: FakeOffscreenCanvas })
  rasterizeCanvasLabel({ anchor: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, text: '120', size: 11,
    color: '#ffffff', frame: 'measure', accent: '#00aa44' }, 1)
  expect(fills).toContain('#00aa44')
  expect(fills).not.toContain(SPACING_RED)

  const customCommands = overlayFixture({ uiMode: 'sketch', measureColor: '#00aa44' })
  expect(customCommands.commands.measureColor).toBe('#00aa44')
  expect(customCommands.commands.measurements?.length).toBeGreaterThan(0)
  expect(customCommands.commands.labels?.find(label => label.kind === 'measurement')).toMatchObject({
    frame: 'measure', color: '#ffffff', accent: '#00aa44',
  })
  const defaultCommands = overlayFixture({ uiMode: 'sketch' })
  expect(defaultCommands.commands.measureColor).toBe(DEFAULT_SKETCH_MEASURE_COLOR)
  expect(defaultCommands.commands.labels?.find(label => label.kind === 'measurement')?.accent)
    .toBe(DEFAULT_SKETCH_MEASURE_COLOR)
  expect(customCommands.uiIdentity).not.toBe(defaultCommands.uiIdentity)
  expect(customCommands.uiIdentity).not.toBe(overlayFixture({ uiMode: 'sketch', measureColor: '#ff0000' }).uiIdentity)
  const figmaCommands = overlayFixture({ uiMode: 'figma', measureColor: '#00aa44' })
  expect(figmaCommands.commands.measureColor).toBeUndefined()
  expect(figmaCommands.commands.labels?.find(label => label.kind === 'measurement')?.accent).toBeUndefined()
  interfacePreference.set({ uiMode: 'sketch', sketchMeasureColor: '#00aa44' })
  const preferenceCommands = overlayFixture({ uiMode: 'sketch' })
  expect(preferenceCommands.commands.measureColor).toBe('#00aa44')
  expect(preferenceCommands.commands.labels?.find(label => label.kind === 'measurement')?.accent).toBe('#00aa44')
})

test('#5431 applying a fill-only Sketch layer style clears old strokes and shadows', () => {
  for (const omitEmptyStacks of [false, true]) {
    const doc = blank('Fill-only shared style')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const rect = node('rectangle', 10, 10, 100, 100)
    rect.fills = [paint('#facc15')]
    rect.strokes = [{ ...stroke('#ef4444', 6) }]
    rect.effects = [effect('shadow')]
    rect.sketchFade = defaultSketchFade()
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const styleId = 'fill-only-blue'
    doc.designSystem.styles[styleId] = {
      kind: 'paint', name: 'FillOnlyBlue', value: [paint('#2563eb')],
      ...(omitEmptyStacks ? {} : { strokes: [], effects: [] }),
    }
    const editor = new Editor(doc)
    try {
      const result = editor.change('Apply FillOnlyBlue', draft => {
        applySketchLayerStyle(draft.nodes[rect.id], styleId, draft.designSystem!.styles[styleId], draft)
      })
      expect(result.status).toBe('committed')
      const after = editor.authoredDocument.nodes[rect.id]
      expect(after.fills[0].color).toBe('#2563eb')
      expect(after.strokes).toEqual([])
      expect(after.effects).toEqual([])
      expect(after.sketchFade).toBeUndefined()
      expect(after.styleRefs).toEqual({ fills: styleId })
    } finally {
      editor.dispose()
    }
  }
})

test('#5431 Sketch menu Create Style persists layer Fade and schema', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Fade style create')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  const rect = node('rectangle', 0, 0, 80, 80)
  rect.fills = [paint('#2563eb')]
  rect.sketchFade = { ...defaultSketchFade(), radial: true }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    await dispatchEditorCommand(editor, 'sketch-style-create')
    const id = editor.authoredDocument.nodes[rect.id].styleRefs?.fills
    expect(id).toBeTruthy()
    expect(readSharedStyleFade(editor.authoredDocument, id!)).toEqual(rect.sketchFade)
    const target = node('rectangle', 100, 0, 80, 80)
    editor.change('Add target', draft => {
      draft.nodes[target.id] = target
      draft.pages[0].children.push(target.id)
    })
    editor.select([target.id])
    await dispatchEditorCommand(editor, 'sketch-style-create')
    expect(editor.authoredDocument.nodes[target.id].styleRefs?.fills).toBeTruthy()
  } finally {
    editor.dispose()
  }
})

test('#5431 Sketch Width Fixed turns on wrap for text layers through the command and width Fit turns it off', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Width fixed wrap')
  doc.schemaVersion = 38
  const text = node('text', 0, 0, 140, 32)
  text.text = 'Hello Sketch wrapping text'
  text.fontSize = 16
  text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  try {
    editor.select([text.id])
    await dispatchEditorCommand(editor, 'sketch-width-fixed')
    expect(editor.authoredDocument.nodes[text.id].sizing).toMatchObject({ width: 'fixed' })
    expect(editor.authoredDocument.nodes[text.id].textStyle?.wrap).toBe(true)
    await dispatchEditorCommand(editor, 'sketch-width-fit')
    expect(editor.authoredDocument.nodes[text.id].sizing).toMatchObject({ width: 'hug' })
    expect(editor.authoredDocument.nodes[text.id].textStyle?.wrap).toBe(false)
  } finally {
    editor.dispose()
  }
})

test('#5431 Sketch Insert Text Style keeps color and decoration without leaking style fields into textStyle', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc: DesignDocument = blank('Insert text style')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.designSystem.styles.underline = {
    kind: 'text', name: 'Link Underline',
    value: { ...defaultTextStyle(), fontSize: 22, align: 'center', color: '#2563eb', underline: true, strikethrough: true },
  }
  const editor = new Editor(doc)
  try {
    const onClose = vi.fn()
    mount(<SketchInsertionDialog editor={editor}
      anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration,
        point: { x: 100, y: 100 }, kind: 'text' }}
      onClose={onClose} />)
    const submit = document.querySelector<HTMLButtonElement>('section[role="dialog"] button[type="submit"]')!
    expect(submit.disabled).toBe(false)
    await act(async () => { submit.click() })
    const id = editor.state.selection[0]
    const text = editor.authoredDocument.nodes[id]
    expect(text).toMatchObject({ kind: 'text', fontSize: 22, styleRefs: { textStyle: 'underline' } })
    expect(text.fills[0].color).toBe('#2563eb')
    expect(text.textStyle).toMatchObject({ align: 'center' })
    expect(text.textStyle).not.toHaveProperty('color')
    expect(text.textStyle).not.toHaveProperty('underline')
    expect(text.textStyle).not.toHaveProperty('strikethrough')
    expect(text.textStyle).not.toHaveProperty('includeColor')
    expect(text.textStyle).not.toHaveProperty('includeAlignment')
    expect(text.textStyle).not.toHaveProperty('fontSize')
    expect(text.textRuns?.length).toBeGreaterThan(0)
    expect(text.textRuns?.every(run => run.underline === true && run.strikethrough === true)).toBe(true)
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    editor.dispose()
  }
})
