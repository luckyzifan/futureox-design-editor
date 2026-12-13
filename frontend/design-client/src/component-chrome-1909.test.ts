import { afterEach, expect, test } from 'vitest'
import { overlayVertices } from './kernel/gpu/canvas-overlay'
import { apply, bounds, boxPoints, scene } from './geometry'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { beginComponentDrag, componentDragSnapshot, endComponentDrag, moveComponentDrag } from './component-drag'
import { componentPreviewShapes } from './component-chrome'
import { Editor } from './engine'
import { selectionLocalBounds } from './canvas-view'
import { blank, node, paint } from './model'
import { COMPONENT_PURPLE, SELECTION_BLUE, SKETCH_SELECTION, srgbUnit } from './selection-blue'

const editors: Editor[] = []
afterEach(() => {
  endComponentDrag()
  editors.splice(0).forEach(editor => editor.dispose())
})

function overlayFor(editor: Editor, id: string, uiMode: 'figma' | 'sketch' = 'figma') {
  const doc = editor.state.doc
  const entries = scene(doc, doc.pages[0].id)
  const selected = entries.filter(entry => entry.id === id)
  const local = selectionLocalBounds(doc, id)
  const corners = boxPoints(local).map(point => apply(selected[0].matrix, point))
  return canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected, owners: [id], uiMode,
    frameTitles: entries.filter(entry => ['frame', 'section'].includes(doc.nodes[entry.id].kind)),
    localSelection: local, selectionCorners: corners, selectionBox: bounds(corners), measurementTarget: null,
  })
}

test('a main component, its instance, and a component set use purple selection chrome and authored preview paints', () => {
  const editor = new Editor(blank('组件'))
  editors.push(editor)
  const rect = node('rectangle', 40, 50, 120, 60)
  rect.name = '矩形'
  rect.fills = [paint('#818cf8')]
  editor.change('矩形', doc => {
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
  })
  editor.select([rect.id])
  const mainId = editor.createComponent()
  const main = editor.state.doc.nodes[mainId]
  expect(main.kind).toBe('frame')
  expect(main.component).toBeTruthy()

  const selected = overlayFor(editor, mainId)
  expect(selected.commands.selection?.accent).toBe('component')
  expect(selected.commands.labels?.find(label => label.kind === 'frame-title')).toMatchObject({ text: '矩形', color: COMPONENT_PURPLE })
  expect(selected.commands.labels?.find(label => label.kind === 'selection-size')).toMatchObject({
    frame: 'accent', accent: COMPONENT_PURPLE,
  })

  const resting = canvasOverlayCommands({
    document: editor.state.doc, pageId: editor.state.page, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [], owners: [], uiMode: 'figma',
    frameTitles: scene(editor.state.doc, editor.state.page).filter(entry => entry.id === mainId),
    localSelection: null, selectionCorners: [], selectionBox: { x: 0, y: 0, width: 0, height: 0 }, measurementTarget: null,
  })
  expect(resting.commands.labels?.find(label => label.kind === 'frame-title')?.color).toBe(COMPONENT_PURPLE)

  const shapes = componentPreviewShapes(editor.state.doc, mainId)
  expect(shapes.some(shape => shape.fill.toLowerCase() === '#818cf8')).toBe(true)
  expect(shapes.some(shape => shape.fill.toLowerCase() === COMPONENT_PURPLE || shape.stroke?.toLowerCase() === COMPONENT_PURPLE)).toBe(false)

  const instanceId = editor.insertComponent(mainId, { x: 240, y: 50 })
  const instance = overlayFor(editor, instanceId)
  expect(instance.commands.selection?.accent).toBe('component')
  expect(instance.commands.labels?.find(label => label.kind === 'frame-title')?.color).toBe(COMPONENT_PURPLE)
  expect(instance.commands.labels?.find(label => label.kind === 'selection-size')?.accent).toBe(COMPONENT_PURPLE)

  const plain = node('rectangle', 0, 0, 40, 40)
  editor.change('普通矩形', doc => {
    doc.nodes[plain.id] = plain
    doc.pages[0].children.push(plain.id)
  })
  expect(overlayFor(editor, plain.id).commands.selection?.accent).toBeUndefined()
  expect(overlayFor(editor, plain.id).commands.labels?.find(label => label.kind === 'selection-size')?.frame).toBe('accent')
})

test('the GPU component overlay is purple and an ordinary selection stays blue', () => {
  const corners = [{ x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 50 }, { x: 10, y: 50 }]
  const view = { x: 0, y: 0, zoom: 1 }
  const component = overlayVertices({ pixelGrid: false, selection: { corners, handles: true, accent: 'component', uiMode: 'figma' } }, view, 200, 200)
  const ordinary = overlayVertices({ pixelGrid: false, selection: { corners, handles: true, uiMode: 'figma' } }, view, 200, 200)
  const stored = (hex: string) => [...new Float32Array(srgbUnit(hex))]
  expect([component[2], component[3], component[4], component[5]]).toEqual(stored(COMPONENT_PURPLE))
  expect([ordinary[2], ordinary[3], ordinary[4], ordinary[5]]).toEqual(stored(SELECTION_BLUE))
})

test('a selected Sketch frame title keeps the Sketch selection color, not Figma blue', () => {
  const editor = new Editor(blank('Sketch'))
  editors.push(editor)
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = '画板'
  editor.change('画板', doc => {
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
  })
  const overlay = overlayFor(editor, frame.id, 'sketch')
  expect(overlay.commands.selection?.accent).toBeUndefined()
  expect(overlay.commands.labels?.find(label => label.kind === 'frame-title')?.color).toBe(SKETCH_SELECTION)
  expect(SKETCH_SELECTION).toBe('#595bff')
})

test('an asset drag publishes a live drop point and clears it', () => {
  const editor = new Editor(blank('拖放'))
  editors.push(editor)
  const frame = node('frame', 0, 0, 80, 40)
  frame.component = { variants: {}, properties: {} }
  editor.change('组件', doc => {
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
  })
  beginComponentDrag(editor, frame.id)
  expect(componentDragSnapshot()?.componentId).toBe(frame.id)
  expect(componentDragSnapshot()?.point).toBeNull()
  moveComponentDrag({ x: 12, y: 18 })
  expect(componentDragSnapshot()?.point).toEqual({ x: 12, y: 18 })
  endComponentDrag()
  expect(componentDragSnapshot()).toBeNull()
})
