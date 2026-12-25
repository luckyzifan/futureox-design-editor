import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { convertFigmaContainerType, dispatchEditorCommand } from './editor-commands'
import { changeSketchContainerType } from './sketch-container-commands'
import { emptySystem } from './design-system'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { around, contours, inverse, pointInContours, rotate } from './geometry'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { kernelBounds } from './kernel/picking'
import {
  blank,
  defaultLayout,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import {
  copyProperties,
  pasteProperties,
  pasteSelectiveProperties,
  readProperties,
} from './property-clipboard'
import {
  endQuadTransform,
  finishQuadDrag,
  moveQuadCorner,
  quadTransformSnapshot,
  requestQuadTransform,
} from './quad-transform-session'
import { defaultShaderDefinition } from './shader-model'

const editors: Editor[] = []
const initialPreference = interfacePreference.getSnapshot()

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.set(initialPreference)
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  Object.assign(editor, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  return editor
}

function attachNodes(doc: DesignDocument, nodes: DesignNode[], roots = nodes.map(item => item.id)) {
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  return doc
}

describe('#6606 flatten, boolean binding hygiene, rotated curve bbox, and Sketch unmask selection', () => {
  test('flatten preserves selected top-level hidden siblings untouched and names result from visible flattened layer', async () => {
    const doc = blank('flatten-hidden-siblings')
    const visible = node('rectangle', 10, 20, 80, 40)
    visible.name = 'VisibleRed'
    visible.fills = [paint('#ff0000')]
    const secretHidden = node('rectangle', 150, 60, 50, 50)
    secretHidden.name = 'SecretHidden'
    secretHidden.visible = false
    secretHidden.fills = [paint('#0000ff')]
    attachNodes(doc, [visible, secretHidden])

    const editor = makeEditor(doc)
    editor.select([visible.id, secretHidden.id])
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    await editor.flattenSelection('front')

    const out = editor.authoredDocument
    const hiddenAfter = out.nodes[secretHidden.id]
    expect(hiddenAfter).toBeDefined()
    expect(hiddenAfter.name).toBe('SecretHidden')
    expect(hiddenAfter.visible).toBe(false)
    expect(hiddenAfter.fills[0].color).toBe('#0000ff')
    expect(hiddenAfter.transform).toEqual(secretHidden.transform)

    const [flattenedId] = editor.state.selection
    expect(flattenedId).toBeTruthy()
    expect(flattenedId).not.toBe(secretHidden.id)
    const flattened = out.nodes[flattenedId]
    expect(flattened.kind).toBe('vector')
    expect(flattened.name).toBe('VisibleRed')
    expect(flattened.visible).toBe(true)
    expect(flattened.fills[0].color).toBe('#ff0000')
    expect(out.pages[0].children).toEqual([flattenedId, secretHidden.id])
    expect(validateDocument(out)).toBe(out)
    expect(decodeDocumentBinary(encodeDocumentBinary(out))).toEqual(out)

    const afterBytes = encodeDocumentBinary(out)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBytes)
  })

  test('flatten preserves hidden sibling alongside a single subtract boolean and keeps all-hidden groups intact', async () => {
    const doc = blank('flatten-hidden-with-boolean-and-group')
    const base = node('rectangle', 0, 0, 80, 80)
    base.name = 'Base'
    base.fills = [paint('#ef4444')]
    const hole = node('rectangle', 20, 20, 20, 20)
    hole.name = 'Hole'
    hole.fills = [paint('#3b82f6')]
    const secretHidden = node('rectangle', 200, 0, 40, 40)
    secretHidden.name = 'TopSecret'
    secretHidden.visible = false
    const hiddenChild = node('rectangle', 10, 10, 20, 20)
    hiddenChild.visible = false
    const allHiddenGroup = node('group', 300, 0, 50, 50)
    allHiddenGroup.name = 'AllHiddenGroup'
    allHiddenGroup.children = [hiddenChild.id]
    attachNodes(doc, [base, hole, secretHidden, allHiddenGroup, hiddenChild], [base.id, hole.id, secretHidden.id, allHiddenGroup.id])

    const editor = makeEditor(doc)
    editor.select([base.id, hole.id])
    editor.group(false, 'subtract')
    const boolId = editor.state.selection[0]

    editor.select([boolId, secretHidden.id, allHiddenGroup.id])
    await editor.flattenSelection('front')

    const out = editor.authoredDocument
    expect(out.nodes[secretHidden.id]?.visible).toBe(false)
    expect(out.nodes[allHiddenGroup.id]?.children).toEqual([hiddenChild.id])
    expect(out.nodes[hiddenChild.id]?.visible).toBe(false)

    const vector = out.nodes[editor.state.selection[0]]
    expect(vector.kind).toBe('vector')
    expect(vector.name).not.toBe('TopSecret')
    expect(vector.name).not.toBe('AllHiddenGroup')
    expect(vector.fills[0].color).toBe('#ef4444')
    const m = inverse(vector.transform)
    const local = (x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })
    const rings = contours(vector)
    expect(pointInContours(local(10, 10), rings)).toBe(true)
    expect(pointInContours(local(30, 30), rings)).toBe(false)
    expect(validateDocument(out)).toBe(out)
  })

  test('boolean union and flatten strip layout.*/layoutGrids.* bindings and styleRefs.layoutGrids from auto-layout frames', async () => {
    const doc = blank('layout-binding-boolean-flatten')
    doc.schemaVersion = 14
    doc.designSystem = emptySystem()
    doc.designSystem.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.tokens = 'Default'
    doc.designSystem.variables.gapVar = { name: 'Gap', kind: 'number', collection: 'tokens', values: { Default: 12 } }
    doc.designSystem.variables.padVar = { name: 'Pad', kind: 'number', collection: 'tokens', values: { Default: 8 } }
    doc.designSystem.variables.gridColor = { name: 'GridColor', kind: 'color', collection: 'tokens', values: { Default: '#00ff00' } }
    doc.designSystem.variables.brandFill = { name: 'BrandFill', kind: 'color', collection: 'tokens', values: { Default: '#ff3366' } }
    doc.designSystem.styles.gridStyle = {
      name: 'Grid Style',
      kind: 'grid',
      value: [{ axis: 'column', count: 4, gutter: 8, margin: 0, color: '#00ff00', opacity: 0.2, visible: true }],
    }

    const rect = node('rectangle', 0, 0, 60, 60)
    rect.fills = [paint('#3366ff')]
    const frame = node('frame', 40, 10, 80, 80)
    frame.name = 'AutoFrame'
    frame.fills = [paint('#111111')]
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [8, 8, 8, 8] }
    frame.layoutGrids = [{ axis: 'column', count: 4, gutter: 8, margin: 0, color: '#00ff00', opacity: 0.2, visible: true }]
    frame.bindings = {
      'layout.gap': 'gapVar',
      'layout.padding.0': 'padVar',
      'layoutGrids.0.color': 'gridColor',
      'fills.0.color': 'brandFill',
    }
    frame.styleRefs = { layoutGrids: 'gridStyle' }
    attachNodes(doc, [rect, frame])

    const editor = makeEditor(doc)
    const before = editor.authoredDocument

    // 1. Boolean Union must succeed without WASM "Binding property does not exist".
    editor.select([rect.id, frame.id])
    editor.group(false, 'union')
    const unionId = editor.state.selection[0]
    const unionAuthored = editor.authoredDocument.nodes[unionId]
    expect(unionAuthored.booleanOperation).toBe('union')
    expect(unionAuthored.bindings).toEqual({ 'fills.0.color': 'brandFill' })
    expect(unionAuthored.styleRefs).toBeUndefined()
    expect(editor.state.doc.nodes[unionId].fills[0].color).toBe('#ff3366')
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    // 2. Undo and test Flatten on the same selection.
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.select([rect.id, frame.id])
    await editor.flattenSelection('front')
    const flatId = editor.state.selection[0]
    const flatAuthored = editor.authoredDocument.nodes[flatId]
    expect(flatAuthored.kind).toBe('vector')
    expect(flatAuthored.bindings).toEqual({ 'fills.0.color': 'brandFill' })
    expect(flatAuthored.styleRefs).toBeUndefined()
    expect(editor.state.doc.nodes[flatId].fills[0].color).toBe('#ff3366')
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })

  test('stroke-only boolean union promotes stroke paint color binding and pure paint styleRef to fills with zero dangling stroke refs', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('stroke-only-boolean-binding')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.activeModes.theme = 'Light'
    doc.designSystem.variables.borderColor = {
      name: 'BorderColor',
      kind: 'color',
      collection: 'theme',
      values: { Light: '#e11d48', Dark: '#22c55e' },
    }
    doc.designSystem.styles.paintStyle = {
      name: 'Accent',
      kind: 'paint',
      value: [paint('#e11d48')],
    }

    const a = node('rectangle', 0, 0, 60, 60)
    a.fills = []
    a.strokes = [stroke('#e11d48', 4)]
    a.bindings = { 'strokes.0.paint.color': 'borderColor' }
    a.styleRefs = { strokes: 'paintStyle' }
    const b = node('rectangle', 30, 20, 60, 60)
    b.fills = []
    b.strokes = [stroke('#e11d48', 4)]
    attachNodes(doc, [a, b])

    const editor = makeEditor(doc)
    editor.select([a.id, b.id])
    editor.group(false, 'union')

    const unionId = editor.state.selection[0]
    const authored = editor.authoredDocument.nodes[unionId]
    expect(authored.booleanOperation).toBe('union')
    expect(authored.strokes).toEqual([])
    expect(authored.fills).toHaveLength(1)
    expect(authored.bindings).toEqual({ 'fills.0.color': 'borderColor' })
    expect(authored.styleRefs).toEqual({ fills: 'paintStyle' })
    expect(editor.state.doc.nodes[unionId].fills[0].color).toBe('#e11d48')
    expect(editor.state.doc.nodes[unionId].strokes).toEqual([])
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    // Live color linkage survives mode switching!
    editor.change('switch-theme', draft => {
      draft.designSystem!.activeModes.theme = 'Dark'
    })
    expect(editor.state.doc.nodes[unionId].fills[0].color).toBe('#22c55e')
  })

  test('stroke-only boolean union with Sketch border-carrying style drops dangling styleRefs.strokes and preserves live color binding', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('stroke-only-boolean-sketch-border-style')
    doc.schemaVersion = 12
    doc.designSystem = emptySystem()
    doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.activeModes.theme = 'Light'
    doc.designSystem.variables.borderColor = {
      name: 'BorderColor',
      kind: 'color',
      collection: 'theme',
      values: { Light: '#0284c7', Dark: '#eab308' },
    }
    doc.designSystem.styles.borderStyle = {
      name: 'Sketch Border',
      kind: 'paint',
      value: [],
      strokes: [stroke('#0284c7', 4)],
      bindings: { 'strokes.0.paint.color': 'borderColor' },
    }

    const a = node('rectangle', 0, 0, 60, 60)
    a.fills = []
    a.strokes = [stroke('#0284c7', 4)]
    a.styleRefs = { strokes: 'borderStyle' }
    const b = node('rectangle', 25, 25, 60, 60)
    b.fills = []
    b.strokes = [stroke('#0284c7', 4)]
    attachNodes(doc, [a, b])

    const editor = makeEditor(doc)
    editor.select([a.id, b.id])
    editor.group(false, 'union')

    const unionId = editor.state.selection[0]
    const authored = editor.authoredDocument.nodes[unionId]
    expect(authored.strokes).toEqual([])
    expect(authored.styleRefs).toBeUndefined()
    expect(authored.bindings).toEqual({ 'fills.0.color': 'borderColor' })
    expect(editor.state.doc.nodes[unionId].fills[0].color).toBe('#0284c7')
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    editor.change('switch-theme', draft => {
      draft.designSystem!.activeModes.theme = 'Dark'
    })
    expect(editor.state.doc.nodes[unionId].fills[0].color).toBe('#eab308')
  })

  test('flatten strips strokeWeights.* bindings and width/height bindings so rotated bound shapes are not stretched 2x', async () => {
    const doc = blank('flatten-strokeWeights-and-rotated-width')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.dims = { name: 'Dims', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.dims = 'Default'
    doc.designSystem.variables.topBorder = { name: 'TopBorder', kind: 'number', collection: 'dims', values: { Default: 4 } }
    doc.designSystem.variables.wVar = { name: 'Width', kind: 'number', collection: 'dims', values: { Default: 100 } }
    doc.designSystem.variables.hVar = { name: 'Height', kind: 'number', collection: 'dims', values: { Default: 50 } }
    doc.designSystem.variables.fillVar = { name: 'Fill', kind: 'color', collection: 'dims', values: { Default: '#0ea5e9' } }

    const rect = node('rectangle', 0, 0, 100, 50)
    // Rotate 90° around center (50, 25) -> visual bounding box is 50×100.
    rect.transform = around({ x: 50, y: 25 }, rotate(90))
    rect.fills = [paint('#0ea5e9')]
    rect.strokes = [stroke('#0f172a', 2)]
    rect.strokeWeights = [4, 1, 1, 1]
    rect.bindings = {
      'strokeWeights.0': 'topBorder',
      width: 'wVar',
      height: 'hVar',
      'fills.0.color': 'fillVar',
    }
    attachNodes(doc, [rect])

    const editor = makeEditor(doc)
    editor.select([rect.id])
    await editor.flattenSelection('front')

    const [flatId] = editor.state.selection
    const authored = editor.authoredDocument.nodes[flatId]
    const resolved = editor.state.doc.nodes[flatId]
    expect(authored.kind).toBe('vector')
    expect(authored.strokeWeights).toBeUndefined()
    expect(authored.bindings).toEqual({ 'fills.0.color': 'fillVar' })
    expect(resolved.width).toBeCloseTo(50, 2)
    expect(resolved.height).toBeCloseTo(100, 2)
    expect(resolved.fills[0].color).toBe('#0ea5e9')
    expect(validateDocument(authored ? editor.authoredDocument : doc)).toBe(editor.authoredDocument)
  })

  test('flatten of a 45°-rotated 100×100 circle produces tight ~100×100 curve bbox instead of bloated 141.42×141.42', async () => {
    const doc = blank('flatten-rotated-circle')
    const circle = node('ellipse', 0, 0, 100, 100)
    circle.name = 'Circle45'
    circle.transform = around({ x: 50, y: 50 }, rotate(45))
    circle.fills = [paint('#8b5cf6')]
    attachNodes(doc, [circle])

    const editor = makeEditor(doc)
    editor.select([circle.id])
    await editor.flattenSelection('front')

    const [flatId] = editor.state.selection
    const vector = editor.state.doc.nodes[flatId]
    expect(vector.kind).toBe('vector')
    expect(vector.width).toBeCloseTo(100, 1)
    expect(vector.height).toBeCloseTo(100, 1)
    expect(vector.transform[4]).toBeCloseTo(0, 1)
    expect(vector.transform[5]).toBeCloseTo(0, 1)

    const kb = kernelBounds(vector)
    expect(kb).not.toBeNull()
    expect(kb!.width).toBeCloseTo(vector.width, 1)
    expect(kb!.height).toBeCloseTo(vector.height, 1)
    expect(kb!.x).toBeCloseTo(0, 1)
    expect(kb!.y).toBeCloseTo(0, 1)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })

  test('Sketch unmasking a mask group preserves selection on the unwrapped children', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('sketch-unmask-selection')
    doc.schemaVersion = 4
    const base = node('rectangle', 0, 0, 60, 40)
    const top = node('rectangle', 20, 10, 60, 40)
    attachNodes(doc, [base, top])

    const editor = makeEditor(doc)
    editor.select([base.id, top.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    const maskGroupId = editor.state.selection[0]
    expect(editor.state.doc.nodes[maskGroupId]?.kind).toBe('group')

    await dispatchEditorCommand(editor, 'mask-selection')
    expect(editor.state.doc.nodes[maskGroupId]).toBeUndefined()
    expect(editor.state.selection).toEqual([base.id, top.id])
    expect(editor.state.doc.nodes[base.id].mask).toBe(false)
  })
})

describe('#6607 structural conversion guards and property clipboard validation fixes', () => {
  test('Editor.convert() strips strokeWeights, strokeSide, and strokeWeights.* bindings cleanly', () => {
    const doc = blank('convert-individual-strokes')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.sw = { name: 'SW', kind: 'number', collection: 'c', values: { M: 4 } }
    doc.designSystem.variables.fill = { name: 'Fill', kind: 'color', collection: 'c', values: { M: '#f97316' } }

    const rect = node('rectangle', 10, 10, 100, 60)
    rect.fills = [paint('#f97316')]
    rect.strokes = [{ ...stroke('#111827', 2), strokeSide: 'top' }]
    rect.strokeWeights = [4, 1, 1, 1]
    rect.bindings = { 'strokeWeights.0': 'sw', 'fills.0.color': 'fill' }
    attachNodes(doc, [rect])

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    editor.select([rect.id])
    editor.convert()

    const out = editor.authoredDocument.nodes[rect.id]
    expect(out.kind).toBe('vector')
    expect(out.network?.vertices.length).toBe(4)
    expect(out.strokeWeights).toBeUndefined()
    expect(out.strokes[0].strokeSide).toBeUndefined()
    expect(out.bindings).toEqual({ 'fills.0.color': 'fill' })
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  test('perspective quad transform commits on Enter without rolling back when rectangle has strokeWeights and bindings', () => {
    const doc = blank('quad-transform-individual-strokes')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.sw = { name: 'SW', kind: 'number', collection: 'c', values: { M: 4 } }
    doc.designSystem.variables.wVar = { name: 'W', kind: 'number', collection: 'c', values: { M: 100 } }
    doc.designSystem.variables.fill = { name: 'Fill', kind: 'color', collection: 'c', values: { M: '#10b981' } }

    const rect = node('rectangle', 0, 0, 100, 80)
    rect.fills = [paint('#10b981')]
    rect.strokes = [{ ...stroke('#1e293b', 2), strokeSide: 'top' }]
    rect.strokeWeights = [4, 1, 1, 1]
    rect.bindings = { 'strokeWeights.0': 'sw', width: 'wVar', 'fills.0.color': 'fill' }
    attachNodes(doc, [rect])

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    editor.select([rect.id])

    expect(requestQuadTransform(editor)).toBe(true)
    moveQuadCorner(editor, 0, { x: 20, y: 12 }, { singleCorner: true })
    expect(quadTransformSnapshot()?.error).toBeUndefined()
    expect(editor.state.doc.nodes[rect.id].kind).toBe('vector')
    finishQuadDrag(editor)
    endQuadTransform(editor)

    expect(editor.canUndo).toBe(true)
    const committed = editor.authoredDocument.nodes[rect.id]
    expect(committed.kind).toBe('vector')
    expect(committed.network?.vertices.length).toBe(4)
    expect(committed.strokeWeights).toBeUndefined()
    expect(committed.strokes[0].strokeSide).toBeUndefined()
    expect(committed.bindings).toEqual({ 'fills.0.color': 'fill' })
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  test('Figma convertFigmaContainerType to group and section strips layout/strokeWeights/fill/stroke bindings cleanly', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('figma-frame-to-group-bindings')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.gapVar = { name: 'Gap', kind: 'number', collection: 'c', values: { M: 16 } }
    doc.designSystem.variables.swVar = { name: 'SW', kind: 'number', collection: 'c', values: { M: 3 } }
    doc.designSystem.variables.opVar = { name: 'Op', kind: 'number', collection: 'c', values: { M: 0.8 } }
    doc.designSystem.variables.fillVar = { name: 'Fill', kind: 'color', collection: 'c', values: { M: '#3b82f6' } }
    doc.designSystem.variables.strokeVar = { name: 'Stroke', kind: 'color', collection: 'c', values: { M: '#111111' } }
    doc.designSystem.styles.gridStyle = {
      name: 'G',
      kind: 'grid',
      value: [{ axis: 'column', count: 4, gutter: 8, margin: 0, color: '#ff0000', opacity: 0.2, visible: true }],
    }

    const child = node('rectangle', 10, 10, 30, 30)
    const frame = node('frame', 0, 0, 120, 100)
    frame.children = [child.id]
    frame.fills = [paint('#3b82f6')]
    frame.strokes = [stroke('#111111', 2)]
    frame.strokeWeights = [3, 1, 1, 1]
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16 }
    frame.layoutGrids = [{ axis: 'column', count: 4, gutter: 8, margin: 0, color: '#ff0000', opacity: 0.2, visible: true }]
    frame.bindings = {
      'layout.gap': 'gapVar',
      'strokeWeights.0': 'swVar',
      'fills.0.color': 'fillVar',
      'strokes.0.paint.color': 'strokeVar',
      opacity: 'opVar',
    }
    frame.styleRefs = { layoutGrids: 'gridStyle' }
    attachNodes(doc, [frame, child], [frame.id])

    const editor = makeEditor(doc)
    editor.select([frame.id])
    convertFigmaContainerType(editor, 'group')

    const groupOut = editor.authoredDocument.nodes[frame.id]
    expect(groupOut.kind).toBe('group')
    expect(groupOut.layout).toBeUndefined()
    expect(groupOut.strokeWeights).toBeUndefined()
    expect(groupOut.bindings).toEqual({ opacity: 'opVar' })
    expect(groupOut.styleRefs).toBeUndefined()
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    editor.undo()
    editor.select([frame.id])
    convertFigmaContainerType(editor, 'section')
    const sectionOut = editor.authoredDocument.nodes[frame.id]
    expect(sectionOut.kind).toBe('section')
    expect(sectionOut.strokeWeights).toBeUndefined()
    expect(sectionOut.bindings).toEqual({
      'fills.0.color': 'fillVar',
      'strokes.0.paint.color': 'strokeVar',
      opacity: 'opVar',
    })
    expect(sectionOut.styleRefs).toBeUndefined()
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })

  test('Sketch changeSketchContainerType to group strips layout/strokeWeights/fills bindings while keeping valid stroke/opacity bindings', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('sketch-frame-to-group-bindings')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.gapVar = { name: 'Gap', kind: 'number', collection: 'c', values: { M: 12 } }
    doc.designSystem.variables.swVar = { name: 'SW', kind: 'number', collection: 'c', values: { M: 4 } }
    doc.designSystem.variables.fillVar = { name: 'Fill', kind: 'color', collection: 'c', values: { M: '#6366f1' } }
    doc.designSystem.variables.strokeVar = { name: 'Stroke', kind: 'color', collection: 'c', values: { M: '#0f172a' } }
    doc.designSystem.variables.opVar = { name: 'Op', kind: 'number', collection: 'c', values: { M: 0.9 } }

    const child = node('rectangle', 10, 10, 40, 30)
    const frame = node('frame', 0, 0, 120, 100)
    frame.children = [child.id]
    frame.fills = [paint('#6366f1')]
    frame.strokes = [stroke('#0f172a', 2)]
    frame.strokeWeights = [4, 1, 1, 1]
    frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 12 }
    frame.bindings = {
      'layout.gap': 'gapVar',
      'strokeWeights.0': 'swVar',
      'fills.0.color': 'fillVar',
      'strokes.0.paint.color': 'strokeVar',
      opacity: 'opVar',
    }
    attachNodes(doc, [frame, child], [frame.id])

    const editor = makeEditor(doc)
    editor.select([frame.id])
    changeSketchContainerType(editor, 'group')

    const groupOut = editor.authoredDocument.nodes[frame.id]
    expect(groupOut.kind).toBe('group')
    expect(groupOut.layout).toBeUndefined()
    expect(groupOut.strokeWeights).toBeUndefined()
    expect(groupOut.fills).toEqual([])
    expect(groupOut.bindings?.['strokeWeights.0']).toBeUndefined()
    expect(groupOut.bindings?.['layout.gap']).toBeUndefined()
    expect(groupOut.bindings?.['fills.0.color']).toBeUndefined()
    expect(groupOut.bindings?.['strokes.0.paint.color']).toBe('strokeVar')
    expect(groupOut.bindings?.opacity).toBe('opVar')
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)

    // Also verify a plain (non-stack) Sketch frame with strokeWeights.0 binding converts to group cleanly.
    const plainDoc = blank('sketch-plain-frame-to-group-sw')
    plainDoc.schemaVersion = 38
    plainDoc.designSystem = structuredClone(doc.designSystem)
    const plainChild = node('rectangle', 5, 5, 20, 20)
    const plainFrame = node('frame', 0, 0, 100, 80)
    plainFrame.children = [plainChild.id]
    plainFrame.strokes = [stroke('#0f172a', 2)]
    plainFrame.strokeWeights = [4, 1, 1, 1]
    plainFrame.bindings = { 'strokeWeights.0': 'swVar', 'strokes.0.paint.color': 'strokeVar' }
    attachNodes(plainDoc, [plainFrame, plainChild], [plainFrame.id])
    const plainEditor = makeEditor(plainDoc)
    plainEditor.select([plainFrame.id])
    changeSketchContainerType(plainEditor, 'group')
    const plainOut = plainEditor.authoredDocument.nodes[plainFrame.id]
    expect(plainOut.kind).toBe('group')
    expect(plainOut.strokeWeights).toBeUndefined()
    expect(plainOut.bindings?.['strokeWeights.0']).toBeUndefined()
    expect(plainOut.bindings?.['strokes.0.paint.color']).toBe('strokeVar')
    expect(validateDocument(plainEditor.authoredDocument)).toBe(plainEditor.authoredDocument)
  })

  test('property clipboard borders-replace and pasteProperties do not leak strokeWeights.* bindings or strokeSide to non-rectangular targets', () => {
    const doc = blank('borders-replace-non-box')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.swVar = { name: 'SW', kind: 'number', collection: 'c', values: { M: 5 } }
    doc.designSystem.variables.borderColor = { name: 'Border', kind: 'color', collection: 'c', values: { M: '#dc2626' } }

    const source = node('rectangle', 0, 0, 80, 60)
    source.strokes = [{ ...stroke('#dc2626', 2), strokeSide: 'top' }]
    source.strokeWeights = [5, 1, 1, 1]
    source.bindings = { 'strokeWeights.0': 'swVar', 'strokes.0.paint.color': 'borderColor' }

    const ellipse = node('ellipse', 100, 0, 60, 60)
    const polygon = node('polygon', 180, 0, 60, 60)
    const star = node('star', 260, 0, 60, 60)
    const vec = node('vector', 340, 0, 60, 60)
    vec.network = {
      fillRule: 'evenodd',
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 60, y: 0 }, { id: 'v2', x: 30, y: 60 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'v0' }],
    }
    const text = node('text', 420, 0, 80, 24)
    text.text = 'Hello'
    const targetRect = node('rectangle', 520, 0, 80, 60)

    attachNodes(doc, [source, ellipse, polygon, star, vec, text, targetRect])
    const packet = readProperties(copyProperties(doc, source.id))
    const editor = makeEditor(doc)

    const nonBoxes = [ellipse.id, polygon.id, star.id, vec.id, text.id]
    const result = editor.change('borders-replace', draft => {
      pasteSelectiveProperties(draft, [...nonBoxes, targetRect.id], packet, 'borders-replace')
    })
    expect(result.status).toBe('committed')

    const authored = editor.authoredDocument
    for (const id of nonBoxes) {
      const target = authored.nodes[id]
      expect(target.strokeWeights).toBeUndefined()
      expect(target.strokes[0].strokeSide).toBeUndefined()
      expect(target.bindings).toEqual({ 'strokes.0.paint.color': 'borderColor' })
    }
    expect(authored.nodes[targetRect.id].strokeWeights).toEqual([5, 1, 1, 1])
    expect(authored.nodes[targetRect.id].bindings).toEqual({
      'strokeWeights.0': 'swVar',
      'strokes.0.paint.color': 'borderColor',
    })
    expect(validateDocument(authored)).toBe(authored)

    // Direct pasteProperties onto an ellipse must also strip orphan strokeSide cleanly.
    const targetDoc = blank('paste-props-ellipse-strokeSide')
    const destEllipse = node('ellipse', 0, 0, 50, 50)
    attachNodes(targetDoc, [destEllipse])
    pasteProperties(targetDoc, [destEllipse.id], packet)
    expect(targetDoc.nodes[destEllipse.id].strokeWeights).toBeUndefined()
    expect(targetDoc.nodes[destEllipse.id].strokes[0].strokeSide).toBeUndefined()
    expect(validateDocument(targetDoc)).toBe(targetDoc)
  })

  test('property clipboard selective paste size scales vectorGeometry fill, stroke, and cornerSource.scale', () => {
    const doc = blank('selective-paste-size-vectorGeometry')
    doc.schemaVersion = 16
    const source = node('rectangle', 0, 0, 200, 100)
    const target = node('vector', 10, 20, 50, 50)
    target.vectorGeometry = {
      fillRule: 'nonzero',
      fill: [
        { move: [0, 0] },
        { line: [50, 0] },
        { line: [50, 50] },
        { line: [0, 50] },
        'close',
      ],
      stroke: [
        { move: [0, 25] },
        { line: [50, 25] },
      ],
      cornerSource: {
        network: {
          fillRule: 'nonzero',
          vertices: [
            { id: 'v0', x: 0, y: 0 },
            { id: 'v1', x: 50, y: 0 },
            { id: 'v2', x: 50, y: 50 },
            { id: 'v3', x: 0, y: 50 },
          ],
          edges: [
            { id: 'e0', from: 'v0', to: 'v1' },
            { id: 'e1', from: 'v1', to: 'v2' },
            { id: 'e2', from: 'v2', to: 'v3' },
            { id: 'e3', from: 'v3', to: 'v0' },
          ],
        },
        radii: [0, 0, 0, 0],
        smoothing: 0,
        scale: [1, 1],
      },
    }
    attachNodes(doc, [source, target])

    const packet = readProperties(copyProperties(doc, source.id))
    const editor = makeEditor(doc)
    const res = editor.change('paste-size', draft => {
      pasteSelectiveProperties(draft, [target.id], packet, 'size')
    })
    expect(res.status).toBe('committed')

    const out = editor.state.doc.nodes[target.id]
    expect(out.width).toBe(200)
    expect(out.height).toBe(100)
    expect(out.vectorGeometry?.fill).toEqual([
      { move: [0, 0] },
      { line: [200, 0] },
      { line: [200, 100] },
      { line: [0, 100] },
      'close',
    ])
    expect(out.vectorGeometry?.stroke).toEqual([
      { move: [0, 50] },
      { line: [200, 50] },
    ])
    expect(out.vectorGeometry?.cornerSource?.scale).toEqual([4, 2])
    const kb = kernelBounds(out)
    expect(kb).not.toBeNull()
    expect(kb!.width).toBeCloseTo(200, 3)
    expect(kb!.height).toBeCloseTo(100, 3)
    expect(validateDocument(editor.authoredDocument)).toBe(editor.authoredDocument)
  })

  test('direct pasteProperties and selective fills/effects paste promote old-schema documents to Schema 44 for shader fills and effects', () => {
    const source = blank('shader-source')
    source.schemaVersion = 44
    const fillDonor = node('rectangle', 0, 0, 100, 100)
    fillDonor.fills = [{ ...paint('#818cf8', 'shader'), shader: defaultShaderDefinition('clip-fill', 'Clip Fill') }]
    const effectDonor = node('rectangle', 120, 0, 100, 100)
    const shaderFx = effect('shader')
    shaderFx.shader = defaultShaderDefinition('clip-effect', 'Clip Effect')
    effectDonor.effects = [shaderFx]
    attachNodes(source, [fillDonor, effectDonor])

    const fillPacket = readProperties(copyProperties(source, fillDonor.id))
    const effectPacket = readProperties(copyProperties(source, effectDonor.id))

    // 1. Direct pasteProperties with shader fill onto Schema-2 doc
    const targetFill = blank('old-schema-fill')
    targetFill.schemaVersion = 2
    const rect1 = node('rectangle', 0, 0, 60, 60)
    attachNodes(targetFill, [rect1])
    pasteProperties(targetFill, [rect1.id], fillPacket)
    expect(targetFill.schemaVersion).toBe(44)
    expect(targetFill.nodes[rect1.id].fills[0]).toMatchObject({ kind: 'shader', shader: { id: 'clip-fill' } })
    expect(validateDocument(targetFill)).toBe(targetFill)
    const ed1 = makeEditor(targetFill)
    expect(ed1.state.doc.schemaVersion).toBe(44)

    // 2. Direct pasteProperties with shader effect onto Schema-42 doc
    const targetEffect = blank('old-schema-effect')
    targetEffect.schemaVersion = 42
    const rect2 = node('rectangle', 0, 0, 60, 60)
    attachNodes(targetEffect, [rect2])
    pasteProperties(targetEffect, [rect2.id], effectPacket)
    expect(targetEffect.schemaVersion).toBe(44)
    expect(targetEffect.nodes[rect2.id].effects[0]).toMatchObject({ kind: 'shader', shader: { id: 'clip-effect' } })
    expect(validateDocument(targetEffect)).toBe(targetEffect)
    const ed2 = makeEditor(targetEffect)
    expect(ed2.state.doc.schemaVersion).toBe(44)

    // 3. Selective fills-replace and effects onto Schema-2 doc
    const targetSel = blank('old-schema-selective')
    targetSel.schemaVersion = 2
    const rect3 = node('rectangle', 0, 0, 60, 60)
    attachNodes(targetSel, [rect3])
    pasteSelectiveProperties(targetSel, [rect3.id], fillPacket, 'fills-replace')
    expect(targetSel.schemaVersion).toBe(44)
    expect(validateDocument(targetSel)).toBe(targetSel)

    const targetSelFx = blank('old-schema-selective-fx')
    targetSelFx.schemaVersion = 2
    const rect4 = node('rectangle', 0, 0, 60, 60)
    attachNodes(targetSelFx, [rect4])
    pasteSelectiveProperties(targetSelFx, [rect4.id], effectPacket, 'effects')
    expect(targetSelFx.schemaVersion).toBe(44)
    expect(validateDocument(targetSelFx)).toBe(targetSelFx)
  })
})
