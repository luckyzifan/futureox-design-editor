import { afterEach, describe, expect, test } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Editor } from './engine'
import { blank, identity, node, paint, stroke, uid, type Matrix } from './model'
import { interfacePreference } from './interface-preference'
import { ellipseHandlePoints, lineEndpointLocalPoints, linePatchAfterEndpointDrag } from './shape-control-handles'
import { deleteSketchInteriorAnchor } from './sketch-path-commands'
import { canDeleteAndHealSelection, deleteAndHealSelection } from './figma-vector-menu'
import { editablePointNetwork } from './editable-network'
import { interactionPatchedDocument } from './kernel/interaction-document-source'
import { interactionPatchTransforms } from './kernel/interaction-patch-transforms'
import { ResidentPoseReuse, samePoseTransforms } from './kernel/resident-pose-reuse'
import { capturePoseOrigins } from './kernel/gpu/resident-pose-origin'
import { FreehandWetInkOverlay } from './FreehandWetInkOverlay'
import { defaultBrush, freehandNode } from './freehand'
import type { GpuScene } from './kernel/gpu/types'

afterEach(() => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

describe('#3103 line & arrow 2-endpoint direct manipulation', () => {
  test('horizontal arrow endpoint drag aims freely in 360° without collapsing vertical delta or writing negative flip matrices', () => {
    const doc = blank()
    const arrow = node('line', 200, 220, 220, 1)
    arrow.strokes = [{ ...stroke('#111827', 2), endMarker: 'arrow' }]
    arrow.network = {
      vertices: [
        { id: `${arrow.id}:start`, x: 0, y: 0 },
        { id: `${arrow.id}:end`, x: 220, y: 0 },
      ],
      edges: [{ id: `${arrow.id}:edge`, from: `${arrow.id}:start`, to: `${arrow.id}:end` }],
      fillRule: 'evenodd',
    }
    doc.nodes[arrow.id] = arrow
    doc.pages[0].children.push(arrow.id)

    expect(lineEndpointLocalPoints(arrow)).toEqual([{ x: 0, y: 0 }, { x: 220, y: 0 }])

    // Drag right arrow tip from (420, 220) to (360, 340) (diagonal downward-left)
    const patch = linePatchAfterEndpointDrag(arrow, identity(), 1, { x: 360, y: 340 }, false, true)!
    expect(patch).not.toBeNull()
    expect(patch.transform).toEqual([1, 0, 0, 1, 200, 220])
    expect(patch.width).toBe(160)
    expect(patch.height).toBe(120)
    expect(patch.network!.vertices).toEqual([
      { id: `${arrow.id}:start`, x: 0, y: 0 },
      { id: `${arrow.id}:end`, x: 160, y: 120 },
    ])

    // Drag tip UP above start point to (360, 100): must keep positive identity linear transform (no y-flip!)
    const upwardPatch = linePatchAfterEndpointDrag(arrow, identity(), 1, { x: 360, y: 100 }, false, true)!
    expect(upwardPatch.transform).toEqual([1, 0, 0, 1, 200, 100])
    expect(upwardPatch.width).toBe(160)
    expect(upwardPatch.height).toBe(120)
    expect(upwardPatch.network!.vertices).toEqual([
      { id: `${arrow.id}:start`, x: 0, y: 120 },
      { id: `${arrow.id}:end`, x: 160, y: 0 },
    ])
  })

  test('Shift constrains endpoint drag to exact 15° increments', () => {
    const line = node('line', 100, 100, 100, 1)
    const patch = linePatchAfterEndpointDrag(line, identity(), 1, { x: 200, y: 196 }, true, false)!
    const [start, end] = patch.network!.vertices
    const angleDeg = Math.atan2(end.y - start.y, end.x - start.x) * (180 / Math.PI)
    expect(angleDeg).toBeCloseTo(45, 5)
  })
})

describe('#3104 closed ellipse arcSweep handle inset inside contour', () => {
  test('closed ellipse arcSweep stays strictly inside width and clear of the right resize edge', () => {
    const handles = ellipseHandlePoints(240, 240, undefined, true)
    expect(handles).toHaveLength(1)
    expect(handles[0].field).toBe('arcSweep')
    expect(handles[0].point.x).toBeCloseTo(210, 6)
    expect(handles[0].point.y).toBeCloseTo(120, 6)
    expect(240 - handles[0].point.x).toBeGreaterThanOrEqual(20)
  })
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

describe('#3080 multi-selection (25–64 nodes) resident GPU interaction pose admission', () => {
  test('25-node rotation poses pass interactionPatchedDocument, interactionPatchTransforms, ResidentPoseReuse, and capturePoseOrigins', () => {
    const doc = blank()
    const ids: string[] = []
    const patches: Record<string, { transform: Matrix }> = {}
    const transforms: Record<string, Matrix> = {}
    const sceneNodes: Record<string, { id: string; matrix: Matrix; children: string[] }> = {}
    const patchNodes: Record<string, ReturnType<typeof node>> = {}

    for (let i = 0; i < 25; i++) {
      const r = node('rectangle', i * 30, 0, 24, 20)
      doc.nodes[r.id] = r
      doc.pages[0].children.push(r.id)
      ids.push(r.id)
      const rot: Matrix = [0.866, 0.5, -0.5, 0.866, i * 30 + 10, 12]
      patches[r.id] = { transform: rot }
      transforms[r.id] = rot
      patchNodes[r.id] = { ...r, transform: rot }
      sceneNodes[r.id] = { id: r.id, matrix: [1, 0, 0, 1, i * 30, 0], children: [] }
    }

    const candidate = interactionPatchedDocument(doc, patches)
    expect(Object.isFrozen(candidate)).toBe(true)
    expect(interactionPatchTransforms(doc, { fields: {}, nodes: patchNodes }, ids)).toEqual(transforms)
    expect(samePoseTransforms(transforms, transforms)).toBe(true)

    const reuse = new ResidentPoseReuse()
    const entry = { scene: {}, driver: {}, texture: {}, window: { x: 0, y: 0, w: 400, h: 400 }, transforms }
    reuse.record(entry)
    expect(reuse.matches(entry)).toBe(true)

    const gpuScene = { nodes: sceneNodes, roots: ids } as unknown as GpuScene
    const origins = capturePoseOrigins(gpuScene, ids)
    expect(origins?.size).toBe(25)
  })
})

describe('#3079 FreehandWetInkOverlay renders standalone wet ink without cloning the document', () => {
  test('renders SVG wet-ink paths for plain and vectorBrush freehand strokes', () => {
    const strokeNode = freehandNode(
      uid(),
      [
        { x: 10, y: 20, pressure: 0.5 },
        { x: 60, y: 35, pressure: 0.6 },
        { x: 120, y: 25, pressure: 0.5 },
      ],
      { ...defaultBrush(), color: '#e11d48', width: 12, pressure: false },
      1,
      'brush',
      'figma',
    )
    const html = renderToStaticMarkup(<svg><FreehandWetInkOverlay node={strokeNode} /></svg>)
    expect(html).toContain('data-testid="freehand-wet-ink"')
    expect(html).toContain('<path')
    expect(html).toContain('#e11d48')

    const heistNode = freehandNode(
      uid(),
      [
        { x: 10, y: 20, pressure: 0.5 },
        { x: 80, y: 40, pressure: 0.6 },
        { x: 160, y: 20, pressure: 0.5 },
      ],
      { ...defaultBrush(), color: '#7c3aed', width: 14, pressure: true, style: 'heist' },
      1,
      'brush',
      'figma',
    )
    const heistHtml = renderToStaticMarkup(<svg><FreehandWetInkOverlay node={heistNode} /></svg>)
    expect(heistHtml).toContain('data-testid="freehand-wet-ink"')
    expect(heistHtml).toContain('stroke="#7c3aed"')
    expect(heistHtml).toContain('stroke-width="14"')
  })
})
