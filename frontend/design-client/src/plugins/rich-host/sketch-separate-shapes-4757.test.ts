import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, validateDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function controllerBundle() {
  // Mirrors SeparateShapes 1.2.7's legacy Sketch controller API calls.
  return buildSketchPluginBundle({
    name: 'Separate Shapes QA',
    identifier: 'qa.sketch.separate-shapes',
    commands: [{ name: 'Separate Shapes', identifier: 'separate', script: 'separate.js', handler: 'onRun' }],
  }, new Map([['separate.js', `
    function isNullOrNil(value) {
      return value === null || value === undefined ||
        (typeof value.isKindOfClass === 'function' && value.isKindOfClass(NSNull))
    }
    function splitAndStylePath(sg, shape1, shape2, op) {
      if (isNullOrNil(sg)) return null
      const splitNS = sg.layers()
      const count = splitNS.count()
      const splitJS = new Array(count)
      for (let i = count - 1; i >= 0; i--) {
        const layer = splitNS[i]
        const path = layer.pathInFrameWithTransforms()
        const shape = MSLayer.layerWithPath(path)
        shape.setStyle(shape1.style())
        shape.frame().setX(sg.frame().x())
        shape.frame().setY(sg.frame().y())
        shape.setName(shape1.name() + ' ' + op + ' ' + shape2.name() + (i > 0 ? ' ' + i : ''))
        splitJS[i] = shape
      }
      return splitJS
    }
    function shapeGroupFromOp(shape1, shape2, op) {
      const path1 = shape1.pathInFrameWithTransforms()
      const path2 = shape2.pathInFrameWithTransforms()
      const newPath = op === '-' ? path1.booleanSubtractWith(path2) : path1.booleanIntersectWith(path2)
      if (!newPath) return null
      const sg = MSShapeGroup.layerWithPath(newPath)
      return splitAndStylePath(sg, op === '-' ? shape1 : shape2, op === '-' ? shape2 : shape1, op)
    }
    function baseShapeBySubtractingOthers(selection) {
      const count = selection.count()
      let baseShape = selection[0]
      let name = selection[0].name()
      for (let i = count - 1; i > 0; i--) {
        baseShape = MSLayer.layerWithPath(
          baseShape.pathInFrameWithTransforms().booleanSubtractWith(selection[i].pathInFrameWithTransforms()),
        )
        name += '-' + selection[i].name()
      }
      baseShape.setName(name)
      baseShape.setStyle(selection[0].style())
      return baseShape
    }
    function onRun(context) {
      const selection = context.selection
      const layers = selection.count()
      if (layers < 2) {
        context.document.showMessage('Select more than one shape')
        return
      }
      let groups = []
      groups.push(baseShapeBySubtractingOthers(selection))
      for (let i = 1; i < layers; i++) {
        groups.push(shapeGroupFromOp(selection[i], selection[0], '-'))
        groups.push(shapeGroupFromOp(selection[0], selection[i], '∩'))
        selection[i].removeFromParent()
      }
      groups = [].concat.apply([], groups.filter(layer => layer))
      selection[0].parentGroup().addLayers(groups)
      context.document.currentPage().changeSelectionBySelectingLayers(groups)
      selection[0].removeFromParent()
    }
  `]]))
}

function makeEditor(doc = blank('Sketch Separate Shapes 4757')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function shapePair() {
  const doc = blank('Sketch Separate Shapes 4757')
  const a = node('rectangle', 20, 20, 100, 100)
  a.name = 'A'
  a.fills = [paint('#ff0000')]
  const b = node('rectangle', 70, 70, 100, 100)
  b.name = 'B'
  b.fills = [paint('#0000ff')]
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  return { doc, a, b }
}

function roundtrip(doc: Parameters<typeof encodeDocumentBinary>[0]) {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
}

describe('Sketch SeparateShapes compatibility (#4757)', () => {
  it('splits two intersecting rectangles with subtract/intersect geometry, styles, selection and one undo', async () => {
    const { doc, a, b } = shapePair()
    const editor = makeEditor(doc)
    editor.select([a.id, b.id])
    const before = encodeDocumentBinary(editor.authoredDocument)
    const beforeSelection = [...editor.state.selection]
    const bundle = controllerBundle()

    const run = await openPlugin(editor, bundle)
    try {
      expect(run.closed).toBe(true)
      expect(run.notifications).toEqual([])
      const saved = roundtrip(editor.authoredDocument)
      expect(saved.pages[0].children).toHaveLength(3)
      expect(saved.pages[0].children).not.toContain(a.id)
      expect(saved.pages[0].children).not.toContain(b.id)
      const results = saved.pages[0].children.map(id => saved.nodes[id])
      expect(results.map(item => item.name)).toEqual(['A-B', 'B - A', 'B ∩ A'])
      const base = results[0]
      expect(base).toMatchObject({ kind: 'vector', width: 100, height: 100, fills: [expect.objectContaining({ color: '#ff0000' })] })
      expect([base.transform[4], base.transform[5]]).toEqual([20, 20])
      expect(base.network?.vertices).toHaveLength(6)
      const bMinusA = results[1]
      expect(bMinusA).toMatchObject({ kind: 'vector', width: 100, height: 100, fills: [expect.objectContaining({ color: '#0000ff' })] })
      expect([bMinusA.transform[4], bMinusA.transform[5]]).toEqual([70, 70])
      const overlap = results[2]
      expect(overlap).toMatchObject({ kind: 'vector', width: 50, height: 50, fills: [expect.objectContaining({ color: '#0000ff' })] })
      expect([overlap.transform[4], overlap.transform[5]]).toEqual([70, 70])
      expect(editor.state.selection).toEqual(saved.pages[0].children)
      expect(editor.canUndo).toBe(true)
      expect(editor.undo()?.status).toBe('committed')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.state.selection).toEqual(beforeSelection)
      expect(editor.canUndo).toBe(false)
    } finally {
      run.close()
    }
  })

  it('keeps disjoint shapes and completes three-shape selections including an ellipse', async () => {
    const bundle = controllerBundle()
    {
      const doc = blank('Disjoint')
      const a = node('rectangle', 0, 0, 40, 30)
      a.name = 'Left'
      a.fills = [paint('#ff0000')]
      const b = node('rectangle', 100, 100, 50, 60)
      b.name = 'Right'
      b.fills = [paint('#00ff00')]
      doc.nodes[a.id] = a
      doc.nodes[b.id] = b
      doc.pages[0].children = [a.id, b.id]
      const editor = makeEditor(doc)
      editor.select([a.id, b.id])
      const run = await openPlugin(editor, bundle)
      try {
        expect(run.closed).toBe(true)
        const saved = roundtrip(editor.authoredDocument)
        expect(saved.pages[0].children).toHaveLength(2)
        const results = saved.pages[0].children.map(id => saved.nodes[id])
        expect(results.map(item => [item.width, item.height, item.transform[4], item.transform[5]])).toEqual([
          [40, 30, 0, 0],
          [50, 60, 100, 100],
        ])
        expect(editor.state.selection).toEqual(saved.pages[0].children)
      } finally { run.close() }
    }
    {
      const doc = blank('Three shapes with ellipse')
      const a = node('rectangle', 20, 20, 120, 100)
      a.name = 'Base'
      a.fills = [paint('#334455')]
      const b = node('rectangle', 80, 30, 100, 100)
      b.name = 'Rect'
      b.fills = [paint('#22aa66')]
      const c = node('ellipse', 40, 60, 130, 90)
      c.name = 'Oval'
      c.fills = [paint('#aa3355')]
      for (const shape of [a, b, c]) doc.nodes[shape.id] = shape
      doc.pages[0].children = [a.id, b.id, c.id]
      const editor = makeEditor(doc)
      editor.select([a.id, b.id, c.id])
      const before = encodeDocumentBinary(editor.authoredDocument)
      const run = await openPlugin(editor, bundle)
      try {
        expect(run.closed).toBe(true)
        const saved = roundtrip(editor.authoredDocument)
        const results = saved.pages[0].children.map(id => saved.nodes[id])
        expect(results.length).toBeGreaterThanOrEqual(5)
        expect(results.every(item => item.kind === 'vector' && item.network && item.network.edges.length > 0)).toBe(true)
        expect(results.slice(0, 5).map(item => item.name)).toEqual([
          'Base-Oval-Rect', 'Rect - Base', 'Rect ∩ Base', 'Oval - Base', 'Oval ∩ Base',
        ])
        expect(editor.state.selection).toEqual(saved.pages[0].children)
        editor.undo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      } finally { run.close() }
    }
  })

  it('handles identical overlap, preserves empty/single-selection notices, and rejects unsupported layers atomically', async () => {
    const bundle = controllerBundle()
    {
      const doc = blank('Identical overlap')
      const a = node('rectangle', 10, 10, 60, 40)
      a.name = 'SameA'
      a.fills = [paint('#ff0000')]
      const b = node('rectangle', 10, 10, 60, 40)
      b.name = 'SameB'
      b.fills = [paint('#0000ff')]
      doc.nodes[a.id] = a
      doc.nodes[b.id] = b
      doc.pages[0].children = [a.id, b.id]
      const editor = makeEditor(doc)
      editor.select([a.id, b.id])
      const run = await openPlugin(editor, bundle)
      try {
        expect(run.closed).toBe(true)
        const saved = roundtrip(editor.authoredDocument)
        expect(saved.pages[0].children).toHaveLength(1)
        const overlap = saved.nodes[saved.pages[0].children[0]]
        expect(overlap).toMatchObject({ name: 'SameB ∩ SameA', kind: 'vector', width: 60, height: 40 })
        expect(editor.state.selection).toEqual([overlap.id])
      } finally { run.close() }
    }
    for (const count of [0, 1]) {
      const { doc, a, b } = shapePair()
      if (count === 1) { doc.pages[0].children = [a.id]; doc.nodes = { [a.id]: a } as typeof doc.nodes } else { doc.pages[0].children = []; doc.nodes = {} as typeof doc.nodes }
      const editor = makeEditor(doc)
      const before = encodeDocumentBinary(editor.authoredDocument)
      const version = editor.state.version
      const run = await openPlugin(editor, bundle)
      try {
        expect(run.notifications).toEqual(['Select more than one shape'])
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(editor.state.version).toBe(version)
        expect(editor.canUndo).toBe(false)
      } finally { run.close() }
    }
    {
      const { doc, a, b } = shapePair()
      const label = node('text', 10, 10, 80, 24)
      label.name = 'Label'
      label.text = 'Not a shape'
      doc.nodes[label.id] = label
      doc.pages[0].children = [a.id, b.id, label.id]
      const editor = makeEditor(doc)
      editor.select([a.id, label.id])
      const before = encodeDocumentBinary(editor.authoredDocument)
      const selection = [...editor.state.selection]
      await expect(openPlugin(editor, bundle)).rejects.toMatchObject({
        code: 'unsupported_api',
        message: expect.stringContaining('pathInFrameWithTransforms'),
      })
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.state.selection).toEqual(selection)
      expect(editor.canUndo).toBe(false)
    }
  })
})
