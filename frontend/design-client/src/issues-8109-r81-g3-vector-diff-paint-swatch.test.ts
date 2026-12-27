import { afterEach, describe, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { diffDocuments, equal } from './document-diff'
import { editableNetwork } from './editable-network'
import { Editor } from './engine'
import { apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, identity, node, paint, stroke, validateDocument, type DesignNode, type Network } from './model'
import { commitShapeBuilderReplacements } from './shape-builder-cleanup'
import { swapSelectionPaints, toggleSketchPaintVisibility } from './sketch-paint-commands'
import { createSketchSwatch, duplicateSketchSwatch, setSketchColorModes } from './sketch-swatch'
import {
  branchEdgeFromVertex,
  commitVectorBranch,
  findPaintBucketHoverFace,
  findScissorsHoverSegment,
} from './vector-editing-depth'

const editors: Editor[] = []

afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
})

function squareNetwork(): Network {
  return {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 100, y: 0 },
      { id: 'v2', x: 100, y: 100 },
      { id: 'v3', x: 0, y: 100 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
    ],
    fillRule: 'nonzero',
    filledFaces: [['e0', 'e1', 'e2', 'e3']],
  }
}

describe('#8109 R81-G3: vector-editing-depth', () => {
  test('scissors and paint-bucket hover reject connectors, dynamicStroke, and vectorGeometry', () => {
    const makeVector = (patch: Partial<DesignNode>) => {
      const vec = node('vector', 0, 0, 100, 100)
      vec.network = squareNetwork()
      vec.fills = [paint('#3b82f6')]
      vec.strokes = [stroke('#111827', 2)]
      return Object.assign(vec, patch)
    }

    const connector = makeVector({
      connector: {
        from: { point: { x: 0, y: 0 } },
        to: { point: { x: 100, y: 0 } },
        style: 'straight',
      },
    })
    const dynamic = makeVector({ dynamicStroke: { frequency: 0.5, wiggle: 0.5, smoothen: 0.5 } })
    const rawGeom = makeVector({
      vectorGeometry: {
        fillRule: 'nonzero',
        fill: [
          { move: [0, 0] },
          { line: [100, 0] },
          { line: [100, 100] },
        ],
      },
    })

    for (const blocked of [connector, dynamic, rawGeom]) {
      expect(findScissorsHoverSegment(blocked, identity(), { x: 50, y: 0 }, 1)).toBeNull()
      expect(findPaintBucketHoverFace(blocked, identity(), { x: 50, y: 50 }, 1)).toBeNull()
    }
  })

  test('branchEdgeFromVertex rejects NaN source vertices and colliding vertexId/edgeId, and commitVectorBranch localizes undoLabel', () => {
    const net = squareNetwork()
    // Colliding vertexId or edgeId fails closed.
    expect(branchEdgeFromVertex(net, 'v1', { x: 150, y: 50 }, { vertexId: 'v1' })).toBeNull()
    expect(branchEdgeFromVertex(net, 'v1', { x: 150, y: 50 }, { edgeId: 'e0' })).toBeNull()

    // NaN source vertex fails closed.
    const nanNet = squareNetwork()
    nanNet.vertices[1] = { id: 'v1', x: Number.NaN, y: Number.NaN }
    expect(branchEdgeFromVertex(nanNet, 'v1', { x: 150, y: 50 }, { vertexId: 'v9' })).toBeNull()

    // English undoLabel on commitVectorBranch.
    interfacePreference.set({ locale: 'en' })
    const doc = blank('Branch en')
    const rect = node('rectangle', 0, 0, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rect.id])
    editor.set({ tool: 'vector' })
    const baseNet = editableNetwork(rect, false)
    const sourceId = baseNet.vertices[0].id
    editor.set({ editingVertex: sourceId, editingVertices: [sourceId] })
    const world = apply(worldMatrix(editor.state.doc, rect.id), { x: baseNet.vertices[0].x + 30, y: baseNet.vertices[0].y + 20 })
    expect(commitVectorBranch(editor, rect.id, sourceId, world, false)).toBe(true)
    expect(editor.undoLabel).toBe('Add Vector Anchor')
  })
})

describe('#8109 R81-G3: shape-builder-cleanup', () => {
  test('merging two connected shapes detaches their inter-shape connector instead of creating a self-loop, and sanitizes NaN keyframe widths', () => {
    const doc = blank('Shape builder cleanup 8109')
    const shapeA = node('rectangle', 0, 0, 100, 100)
    const shapeB = node('rectangle', 60, 0, 100, 100)
    const shapeC = node('rectangle', 300, 0, 80, 80)

    const betweenAB = node('vector', 0, 0, 100, 10)
    betweenAB.connector = {
      from: { nodeId: shapeA.id, anchor: { x: 1, y: 0.5 }, point: { x: 100, y: 50 } },
      to: { nodeId: shapeB.id, anchor: { x: 0, y: 0.5 }, point: { x: 60, y: 50 } },
      style: 'straight',
    }
    const betweenAC = node('vector', 0, 0, 100, 10)
    betweenAC.connector = {
      from: { nodeId: shapeA.id, anchor: { x: 1, y: 0.5 }, point: { x: 100, y: 50 } },
      to: { nodeId: shapeC.id, anchor: { x: 0, y: 0.5 }, point: { x: 300, y: 40 } },
      style: 'straight',
    }

    const merged = node('vector', 0, 0, 160, 100)
    merged.network = squareNetwork()

    doc.nodes = {
      [shapeA.id]: shapeA,
      [shapeB.id]: shapeB,
      [shapeC.id]: shapeC,
      [betweenAB.id]: betweenAB,
      [betweenAC.id]: betweenAC,
    }
    doc.pages[0].children = [shapeA.id, shapeB.id, shapeC.id, betweenAB.id, betweenAC.id]
    doc.animations = [{
      id: 'anim-1',
      name: 'Clip',
      pageId: doc.pages[0].id,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [{
        nodeId: shapeA.id,
        rotationTurns: 0,
        keyframes: [{
          timeMs: 0,
          easing: { kind: 'linear' },
          value: {
            kind: 'rectangle',
            width: Number.NaN,
            height: Number.NaN,
            transform: [1, 0, 0, 1, 0, 0],
            opacity: 1,
            fills: [paint('#ff0000')],
            strokes: [],
            effects: [],
            radii: [0, 0, 0, 0],
            smoothing: 0,
          },
        }],
      }],
    }]

    doc.pages[0].children = [merged.id, shapeC.id, betweenAB.id, betweenAC.id]
    commitShapeBuilderReplacements(doc, {
      parentId: doc.pages[0].id,
      parentTransform: identity(),
      siblings: doc.pages[0].children,
      sourceIds: [shapeA.id, shapeB.id],
      sourceWorldNodes: [structuredClone(shapeA), structuredClone(shapeB)],
      replacements: [merged],
      styleNodes: [0],
      regionSources: [[0, 1]],
      mergedIndex: 0,
    })

    // Connector between merged shapes A & B must NOT become a self-loop on `merged.id`.
    expect(doc.nodes[betweenAB.id].connector?.from.nodeId).toBeUndefined()
    expect(doc.nodes[betweenAB.id].connector?.to.nodeId).toBeUndefined()
    expect(doc.nodes[betweenAB.id].connector?.from.point).toEqual({ x: 100, y: 50 })
    expect(doc.nodes[betweenAB.id].connector?.to.point).toEqual({ x: 60, y: 50 })

    // Connector from A to unrelated C migrates cleanly to `merged.id`.
    expect(doc.nodes[betweenAC.id].connector?.from.nodeId).toBe(merged.id)
    expect(doc.nodes[betweenAC.id].connector?.to.nodeId).toBe(shapeC.id)

    // Keyframe NaN width/height sanitized to finite positive dimensions.
    const kf = doc.animations?.[0]?.tracks[0]?.keyframes[0]
    expect(kf).toBeDefined()
    if (!kf) return
    expect(Number.isFinite(kf.value.width) && kf.value.width > 0).toBe(true)
    expect(Number.isFinite(kf.value.height) && kf.value.height > 0).toBe(true)
    expect(kf.value.width).toBe(160)
    expect(kf.value.height).toBe(100)
  })
})

describe('#8109 R81-G3: document-diff', () => {
  test('equal handles cyclic graphs and distinguishes Date, RegExp, Set, and Map', () => {
    const cycA: Record<string, unknown> = { x: 1 }
    cycA.self = cycA
    const cycB: Record<string, unknown> = { x: 1 }
    cycB.self = cycB
    const cycC: Record<string, unknown> = { x: 2 }
    cycC.self = cycC
    expect(equal(cycA, cycB)).toBe(true)
    expect(equal(cycA, cycC)).toBe(false)

    expect(equal(new Date(1000), new Date(2000))).toBe(false)
    expect(equal(new Date(1000), new Date(1000))).toBe(true)
    expect(equal(/abc/g, /def/g)).toBe(false)
    expect(equal(/abc/g, /abc/i)).toBe(false)
    expect(equal(/abc/g, /abc/g)).toBe(true)
    expect(equal(new Set([1, 2]), new Set([1, 3]))).toBe(false)
    expect(equal(new Set([1, 2]), new Set([2, 1]))).toBe(true)
    expect(equal(new Map([['a', 1]]), new Map([['a', 2]]))).toBe(false)
    expect(equal(new Map([['a', 1]]), new Map([['a', 1]]))).toBe(true)
    expect(equal(new Date(1000), {})).toBe(false)
    expect(equal(new Set(), {})).toBe(false)
    expect(equal(new Map(), {})).toBe(false)
  })

  test('reports nodes detached from page.children, truncates large numeric arrays, and localizes English output', () => {
    const before = blank('Diff 8109')
    const rect = node('rectangle', 10, 20, 80, 60)
    rect.name = 'Card'
    before.nodes[rect.id] = rect
    before.pages[0].children = [rect.id]

    // Detach rect from page.children while leaving it in doc.nodes.
    const detached = structuredClone(before)
    detached.pages[0].children = []
    const detachChanges = diffDocuments(before, detached, 'en')
    expect(detachChanges).toHaveLength(1)
    expect(detachChanges[0]).toMatchObject({
      id: rect.id,
      kind: 'move',
      field: 'Parent / Order',
      after: 'Unset',
    })

    // Large numeric array summary is truncated to MAX_SUMMARY_LENGTH (120) + ellipsis.
    const arrAfter = structuredClone(before)
    ;(before.nodes[rect.id] as unknown as Record<string, unknown>).weights = Array.from({ length: 200 }, (_, i) => i)
    ;(arrAfter.nodes[rect.id] as unknown as Record<string, unknown>).weights = Array.from({ length: 200 }, (_, i) => i + 1)
    // Make it exceed depth or compare directly as a leaf array change when non-array -> array.
    ;(before.nodes[rect.id] as unknown as Record<string, unknown>).weights = undefined
    const arrChanges = diffDocuments(before, arrAfter, 'en')
    const weightChange = arrChanges.find(item => item.field === 'weights')
    expect(weightChange).toBeDefined()
    expect(weightChange?.after?.length).toBeLessThanOrEqual(121)
    expect(weightChange?.after?.endsWith('…')).toBe(true)

    // English locale via interfacePreference produces zero Chinese diff labels.
    interfacePreference.set({ locale: 'en' })
    const renamed = structuredClone(before)
    delete (before.nodes[rect.id] as unknown as Record<string, unknown>).weights
    delete (renamed.nodes[rect.id] as unknown as Record<string, unknown>).weights
    renamed.nodes[rect.id].name = 'Card Renamed'
    renamed.nodes[rect.id].transform = [1, 0, 0, -1, 40, 20]
    const enChanges = diffDocuments(before, renamed)
    expect(enChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'Name', before: 'Card', after: 'Card Renamed' }),
      expect.objectContaining({ field: 'Position / Transform.X', before: '10', after: '40' }),
      expect.objectContaining({ field: 'Position / Transform.Flip', before: 'None', after: 'Vertical' }),
    ]))
    expect(JSON.stringify(enChanges)).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('#8109 R81-G3: sketch-paint-commands', () => {
  test('toggleSketchPaintVisibility restores both border.visible and border.paint.visible and keeps layer style override negative control', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Stroke visibility 8109')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.styles.layerStyle = { name: 'Card', kind: 'paint', value: [paint('#3366ff')] }

    const rect = node('rectangle', 0, 0, 100, 80)
    rect.fills = [paint('#3366ff')]
    rect.styleRefs = { fills: 'layerStyle' }
    rect.strokes = [{
      ...stroke('#ff0000', 2),
      visible: false,
      paint: { ...paint('#ff0000'), visible: false },
    }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rect.id])

    // Restoring stroke must enable BOTH border.visible and border.paint.visible.
    toggleSketchPaintVisibility(editor, 'strokes')
    const afterRestore = editor.state.doc.nodes[rect.id].strokes[0]
    expect(afterRestore.visible).toBe(true)
    expect(afterRestore.paint.visible).toBe(true)

    // Case where border.visible is true but border.paint.visible is false (effectively hidden): pressing B restores paint.visible.
    editor.change('hide paint only', draft => {
      draft.nodes[rect.id].strokes[0].visible = true
      draft.nodes[rect.id].strokes[0].paint.visible = false
    })
    toggleSketchPaintVisibility(editor, 'strokes')
    const afterEffectiveRestore = editor.state.doc.nodes[rect.id].strokes[0]
    expect(afterEffectiveRestore.visible).toBe(true)
    expect(afterEffectiveRestore.paint.visible).toBe(true)

    // Negative control: toggling fill visibility on shared layer style marks sketchLayerStyleOverridden.
    toggleSketchPaintVisibility(editor, 'fills')
    expect(editor.state.doc.nodes[rect.id].sketchLayerStyleOverridden).toBe(true)
  })

  test('swapSelectionPaints migrates matching partial textRuns.0.color binding onto strokes.0.paint.color', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('TextRun binding swap 8109')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.accent = { name: 'Accent', kind: 'color', collection: 'theme', values: { Light: '#ff0000' } }

    const text = node('text', 0, 0, 160, 40)
    text.text = 'Hello World'
    text.fills = [paint('#ff0000')]
    text.strokes = []
    text.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]
    text.bindings = { 'textRuns.0.color': 'accent' }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]

    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([text.id])

    swapSelectionPaints(editor, 'rejected')
    const out = editor.state.doc.nodes[text.id]
    expect(out.strokes).toHaveLength(1)
    expect(out.strokes[0].paint.color).toBe('#ff0000')
    expect(out.bindings?.['strokes.0.paint.color']).toBe('accent')
    expect(out.bindings?.['textRuns.0.color']).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

describe('#8109 R81-G3: sketch-swatch', () => {
  test('createSketchSwatch fails closed atomically without polluting empty doc.designSystem, rejects prototype keys in collectionId, and localizes errors', () => {
    interfacePreference.set({ locale: 'en' })
    const emptyDoc = blank('Atomic swatch')
    expect(emptyDoc.designSystem).toBeUndefined()

    // Invalid modes must throw in English and leave doc.designSystem untouched (undefined).
    expect(() => createSketchSwatch(emptyDoc, 'Brand', '#ff0000', { modes: ['__proto__'] }))
      .toThrow('Invalid color mode.')
    expect(emptyDoc.designSystem).toBeUndefined()

    expect(() => createSketchSwatch(emptyDoc, 'Brand', '#ff0000', { modes: ['   '] }))
      .toThrow('Invalid color mode.')
    expect(emptyDoc.designSystem).toBeUndefined()

    // Prototype pollution keys rejected as collectionId.
    for (const unsafeId of ['__proto__', 'constructor', 'prototype']) {
      const targetDoc = blank('Unsafe collection')
      expect(() => setSketchColorModes(targetDoc, ['Light'], 'Light', unsafeId)).toThrow('Invalid color mode.')
      expect(targetDoc.designSystem).toBeUndefined()
    }

    // duplicateSketchSwatch error is localized in English too.
    expect(() => duplicateSketchSwatch(emptyDoc, 'missing', 'Copy')).toThrow('Invalid color variable.')

    // Chinese locale preserves Chinese error messages.
    interfacePreference.set({ locale: 'zh-CN' })
    expect(() => setSketchColorModes(emptyDoc, ['Light'], 'Light', '__proto__')).toThrow('颜色模式无效')
    expect(emptyDoc.designSystem).toBeUndefined()
  })
})
