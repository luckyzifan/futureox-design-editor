import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, type Matrix } from './model'
import { interfacePreference } from './interface-preference'
import { deleteSketchInteriorAnchor } from './sketch-path-commands'
import { canDeleteAndHealSelection, deleteAndHealSelection } from './figma-vector-menu'
import { editablePointNetwork } from './editable-network'
import { pathNetwork } from './path-network'
import { defaultVectorBrush } from './vector-brush'
import { kernelFillWorld, kernelHitWorld, kernelSvgPaths } from './kernel/picking'

afterEach(() => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

describe('#3106 dual-layout vector vertex delete-and-heal', () => {
  test('Sketch Backspace on a closed 4-vertex rectangle heals into a closed 3-vertex triangle and undoes cleanly', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank()
    const rect = node('rectangle', 200, 180, 160, 120)
    rect.fills = [paint('#3b82f6')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)

    const editor = new Editor(doc)
    try {
      const previewNet = editablePointNetwork(rect, true)
      const v0 = previewNet.vertices[0].id
      editor.select([rect.id])
      editor.set({ tool: 'vector', editingVertex: v0, editingVertices: [v0] })

      expect(deleteSketchInteriorAnchor(editor)).toBe(true)
      const after = editor.state.doc.nodes[rect.id]
      expect(after.kind).toBe('vector')
      expect(after.network?.vertices).toHaveLength(3)
      expect(after.network?.edges).toHaveLength(3)
      expect(editor.state.editingVertex).toBeTruthy()

      // Single undo restores original rectangle and vertex selection
      editor.undo()
      expect(editor.state.doc.nodes[rect.id].kind).toBe('rectangle')
      expect(editor.state.editingVertex).toBe(v0)
    } finally {
      editor.dispose()
    }
  })

  test('Figma Shift+Backspace (deleteAndHealSelection) works on an unmaterialized primitive rectangle in vector edit mode', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank()
    const rect = node('rectangle', 200, 180, 160, 120)
    rect.fills = [paint('#ef4444')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)

    const editor = new Editor(doc)
    try {
      const previewNet = editablePointNetwork(rect, false)
      const v1 = previewNet.vertices[1].id
      editor.select([rect.id])
      editor.set({ tool: 'vector', editingVertex: v1, editingVertices: [v1] })

      expect(canDeleteAndHealSelection(editor)).toBe(true)
      expect(deleteAndHealSelection(editor)).toBe(true)
      const after = editor.state.doc.nodes[rect.id]
      expect(after.kind).toBe('vector')
      expect(after.network?.vertices).toHaveLength(3)
      expect(after.network?.edges).toHaveLength(3)

      editor.undo()
      expect(editor.state.doc.nodes[rect.id].kind).toBe('rectangle')
      expect(editor.state.editingVertex).toBe(v1)
    } finally {
      editor.dispose()
    }
  })
})

describe('Scatter brush hit testing uses the visible dabs', () => {
  test('exact WASM kernelHitWorld hits scatter-brush square dabs at x=0/50/100 and misses transparent gap at x=25 without occluding lower layers', () => {
    const doc = blank('Scatter Brush Exact Hit')
    const underneath = node('rectangle', 15, -15, 20, 30)
    underneath.fills = [paint('#93c5fd')]

    const scatterStroke = node('vector', 0, 0, 100, 8)
    scatterStroke.fills = [paint('#111827')]
    scatterStroke.strokes = []
    scatterStroke.network = pathNetwork('M0 0L100 0')
    scatterStroke.vectorBrush = {
      ...defaultVectorBrush(pathNetwork('M-1 -1L1 -1L1 1L-1 1Z')),
      mode: 'scatter',
      width: 8,
      spacing: 50,
      scatter: 0,
      rotation: 0,
      rotationVariance: 0,
      scaleVariance: 0,
      followTangent: false,
      seed: 1,
    }

    doc.nodes[underneath.id] = underneath
    doc.nodes[scatterStroke.id] = scatterStroke
    doc.pages[0].children = [underneath.id, scatterStroke.id]

    const editor = new Editor(doc)
    try {
      const committed = editor.state.doc.nodes[scatterStroke.id]
      const identity: Matrix = [1, 0, 0, 1, 0, 0]

      // Confirm actual WASM brush outline produces 3 discrete dabs (at x=0, 50, 100).
      const svg = kernelSvgPaths(committed)
      expect(svg).not.toBeNull()
      expect(svg!.fill.match(/M/g)?.length).toBe(3)

      // Exact hit-testing hits stamped dabs at x=0, 50, 100...
      expect(kernelHitWorld(committed, { x: 0, y: 0 }, identity, 1)).toBe(true)
      expect(kernelHitWorld(committed, { x: 50, y: 0 }, identity, 1)).toBe(true)
      expect(kernelHitWorld(committed, { x: 100, y: 0 }, identity, 1)).toBe(true)
      expect(kernelFillWorld(committed, { x: 0, y: 0 }, identity, 1)).toBe(true)
      expect(kernelFillWorld(committed, { x: 50, y: 0 }, identity, 1)).toBe(true)
      expect(kernelFillWorld(committed, { x: 100, y: 0 }, identity, 1)).toBe(true)

      // ...and MUST return false in the empty transparent gaps at x=25 and x=75!
      expect(kernelHitWorld(committed, { x: 25, y: 0 }, identity, 1)).toBe(false)
      expect(kernelHitWorld(committed, { x: 75, y: 0 }, identity, 1)).toBe(false)
      expect(kernelFillWorld(committed, { x: 25, y: 0 }, identity, 1)).toBe(false)
      expect(kernelFillWorld(committed, { x: 75, y: 0 }, identity, 1)).toBe(false)

      // Transparent gap at x=25 must NOT occlude selecting the layer underneath.
      expect(editor.hit({ x: 25, y: 0 }, true)).toBe(underneath.id)
      expect(editor.hit({ x: 50, y: 0 }, true)).toBe(scatterStroke.id)
    } finally {
      editor.dispose()
    }
  })
})
