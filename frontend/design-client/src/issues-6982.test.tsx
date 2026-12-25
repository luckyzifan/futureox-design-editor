import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { kernelSvgPaths } from './kernel/picking'
import { emptySystem } from './design-system'
import { blank, node, paint, stroke, type DesignDocument, type Network } from './model'
import { pathNetwork } from './path-network'
import {
  linkedTextPathSourceId,
  linkTextPathToSource,
  produceTextPathSyncedDraft,
  syncLinkedTextPaths,
} from './text-path-link'
import {
  defaultVectorBrush,
  extractBrushFillColor,
  extractBrushSourcePayload,
  isCompoundBrushCandidate,
  validateVectorBrush,
} from './vector-brush'
import { prepareCanvasWidthStrokePick, startCanvasWidthToolDrag } from './width-tool-hit'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
})

function track(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

describe('#6982 Arm 1: Figma Draw Width tool (Shift+W) layer switching & thick aligned stroke hit testing', () => {
  test('clicking another stroked layer while a stroked layer is selected switches to and edits the clicked layer', () => {
    const doc = blank('width-switch')
    const layerA = node('rectangle', 0, 0, 100, 60)
    layerA.fills = []
    layerA.strokes = [stroke('#111111', 8)]
    const layerB = node('rectangle', 300, 0, 120, 80)
    layerB.fills = []
    const outerStroke = stroke('#e11d48', 40)
    outerStroke.align = 'outside'
    layerB.strokes = [outerStroke]
    doc.nodes = { [layerA.id]: layerA, [layerB.id]: layerB }
    doc.pages[0].children = [layerA.id, layerB.id]

    const editor = track(doc)
    editor.select([layerA.id])

    // Click near the outer edge of layerB's 40px outside stroke (38px above top edge).
    const clickWorld = { x: 360, y: -38 }
    const drag = startCanvasWidthToolDrag({
      editor,
      p: clickWorld,
      screen: clickWorld,
      pointerId: 1,
      capturedView: { x: 0, y: 0, zoom: 1 },
      selectionBox: { x: 0, y: 0, width: 100, height: 60 },
      hitId: layerB.id,
    })

    expect(drag).not.toBeNull()
    expect(drag?.ids).toEqual([layerB.id])
    expect(editor.state.selection).toEqual([layerB.id])
    expect(editor.state.doc.nodes[layerB.id].strokes[0].widthProfile?.length).toBeGreaterThanOrEqual(3)
    expect(editor.state.doc.nodes[layerA.id].strokes[0].widthProfile).toBeUndefined()
    editor.commit()
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.state.doc.nodes[layerB.id].strokes[0].widthProfile).toBeUndefined()
  })

  test('falls back to selected stroked layer when hitId is an unstroked background or null, and does not steal selection on empty click', () => {
    const doc = blank('width-fallback')
    const bg = node('frame', 0, 0, 400, 300)
    bg.fills = [paint('#f8fafc')]
    const layerA = node('rectangle', 40, 40, 100, 60)
    layerA.fills = []
    layerA.strokes = [stroke('#2563eb', 10)]
    bg.children = [layerA.id]
    doc.nodes = { [bg.id]: bg, [layerA.id]: layerA }
    doc.pages[0].children = [bg.id]

    const editor = track(doc)
    editor.select([layerA.id])

    // Click on layerA's top edge while hovered hit reports unstroked background frame.
    const onEdge = { x: 90, y: 42 }
    const hit = startCanvasWidthToolDrag({
      editor,
      p: onEdge,
      screen: onEdge,
      pointerId: 2,
      capturedView: { x: 0, y: 0, zoom: 1 },
      selectionBox: { x: 40, y: 40, width: 100, height: 60 },
      hitId: bg.id,
    })
    expect(hit).not.toBeNull()
    expect(hit?.ids).toEqual([layerA.id])
    editor.cancel()

    // Clicking far away on unstroked background must return null without mutating selection.
    const miss = startCanvasWidthToolDrag({
      editor,
      p: { x: 350, y: 260 },
      screen: { x: 350, y: 260 },
      pointerId: 3,
      capturedView: { x: 0, y: 0, zoom: 1 },
      selectionBox: { x: 40, y: 40, width: 100, height: 60 },
      hitId: bg.id,
    })
    expect(miss).toBeNull()
    expect(editor.state.selection).toEqual([layerA.id])
    expect(editor.canUndo).toBe(false)
  })

  test('prepareCanvasWidthStrokePick expands one-sided envelope for outside/inside strokes and converts node local scale', () => {
    const rectOutside = node('rectangle', 0, 0, 120, 120)
    rectOutside.fills = []
    const sOut = stroke('#000000', 40)
    sOut.align = 'outside'
    rectOutside.strokes = [sOut]

    // 38px outside top edge (within 40px outside stroke) hits even with tiny tolerance.
    expect(prepareCanvasWidthStrokePick(rectOutside, { x: 60, y: -38 }, 0, 2)).not.toBeNull()
    // 35px inside the rectangle (non-aligned side of outside stroke) misses with 14px tolerance.
    expect(prepareCanvasWidthStrokePick(rectOutside, { x: 60, y: 35 }, 0, 14)).toBeNull()

    const rectInside = node('rectangle', 0, 0, 200, 200)
    rectInside.fills = []
    const sIn = stroke('#000000', 40)
    sIn.align = 'inside'
    rectInside.strokes = [sIn]

    // 38px inside top edge (within 40px inside stroke) hits even with tiny tolerance.
    expect(prepareCanvasWidthStrokePick(rectInside, { x: 100, y: 38 }, 0, 2)).not.toBeNull()
    // 30px outside top edge (non-aligned side of inside stroke) misses with 14px tolerance.
    expect(prepareCanvasWidthStrokePick(rectInside, { x: 100, y: -30 }, 0, 14)).toBeNull()

    // Local scale conversion: a 4x scaled layer with 4px center stroke (2 local px half-width = 8 screen px)
    // accepts a click 10 screen px outside the visual edge (4.5 local px) and rejects 20 screen px outside (7 local px).
    const scaled = node('rectangle', 0, 0, 100, 100)
    scaled.fills = []
    scaled.strokes = [stroke('#000000', 4)]
    const mat4x: [number, number, number, number, number, number] = [4, 0, 0, 4, 0, 0]
    expect(prepareCanvasWidthStrokePick(scaled, { x: 50, y: -4.5 }, 0, 14, mat4x)).not.toBeNull()
    expect(prepareCanvasWidthStrokePick(scaled, { x: 50, y: -7 }, 0, 14, mat4x)).toBeNull()

    // A 0.25x scaled layer still accepts 10 screen px outside the stroke edge (40 local px beyond half-width).
    const matQuarter: [number, number, number, number, number, number] = [0.25, 0, 0, 0.25, 0, 0]
    expect(prepareCanvasWidthStrokePick(scaled, { x: 50, y: -42 }, 0, 14, matQuarter)).not.toBeNull()
    expect(prepareCanvasWidthStrokePick(scaled, { x: 50, y: -82 }, 0, 14, matQuarter)).toBeNull()
  })
})

describe('#6982 Arm 2: Vector brush source extraction supports standalone primitives and gradient fills', () => {
  test('accepts standalone star, ellipse, rectangle, and polygon primitives as brush sources with valid closed networks', () => {
    const doc = blank('brush-primitives')
    const target = node('vector', 0, 0, 200, 40)
    target.network = pathNetwork('M0 20L200 20')
    target.fills = [paint('#111827')]

    const star = node('star', 0, 0, 32, 32)
    const ellipse = node('ellipse', 40, 0, 24, 16)
    const rect = node('rectangle', 80, 0, 20, 12)
    const polygon = node('polygon', 110, 0, 28, 28)
    polygon.points = 6

    const hiddenStar = node('star', 150, 0, 20, 20)
    hiddenStar.visible = false
    const unfilledStar = node('star', 180, 0, 20, 20)
    unfilledStar.fills = []

    for (const item of [target, star, ellipse, rect, polygon, hiddenStar, unfilledStar]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [target.id, star.id, ellipse.id, rect.id, polygon.id, hiddenStar.id, unfilledStar.id]

    expect(isCompoundBrushCandidate(doc, hiddenStar, target.id)).toBe(false)
    expect(isCompoundBrushCandidate(doc, unfilledStar, target.id)).toBe(false)

    for (const prim of [star, ellipse, rect, polygon]) {
      expect(isCompoundBrushCandidate(doc, prim, target.id)).toBe(true)
      // Works both without and with kernelSvgPaths.
      for (const svgPaths of [undefined, kernelSvgPaths]) {
        const payload = extractBrushSourcePayload(doc, prim.id, svgPaths)
        expect(payload.source.vertices.length).toBeGreaterThanOrEqual(3)
        expect(payload.source.edges.length).toBeGreaterThanOrEqual(3)
        const probe = structuredClone(target)
        probe.vectorBrush = defaultVectorBrush(payload.source)
        expect(() => validateVectorBrush(probe)).not.toThrow()
      }
    }

    // Applying a standalone star brush commits cleanly through the real Rust WASM Editor.
    const editor = track(doc)
    const starPayload = extractBrushSourcePayload(editor.state.doc, star.id, kernelSvgPaths)
    const res = editor.updateProperties(
      [target.id],
      n => {
        n.vectorBrush = defaultVectorBrush(starPayload.source)
      },
      '应用星形笔刷',
    )
    expect(res.status).toBe('committed')
    expect(editor.state.doc.nodes[target.id].vectorBrush?.source.vertices.length).toBeGreaterThanOrEqual(10)
  })

  test('extracts primary gradient stop colors instead of stale #ffffff for compound brush child layers', () => {
    const doc = blank('brush-gradient')
    const target = node('vector', 0, 0, 200, 40)
    target.network = pathNetwork('M0 20L200 20')

    const linearRect = node('rectangle', 0, 0, 24, 16)
    linearRect.fills = [{
      ...paint('#ffffff'),
      kind: 'linear',
      stops: [
        { offset: 0, color: '#ec4899' },
        { offset: 1, color: '#6366f1' },
      ],
    }]

    const radialStar = node('star', 10, 0, 20, 20)
    radialStar.fills = [{
      ...paint('#ffffff'),
      kind: 'radial',
      stops: [
        { offset: 0, color: 'rgba(0,0,0,0)' },
        { offset: 0.5, color: '#10b981' },
        { offset: 1, color: '#059669' },
      ],
    }]

    const group = node('group', 0, 0, 40, 20)
    group.children = [linearRect.id, radialStar.id]
    doc.nodes = {
      [target.id]: target,
      [linearRect.id]: linearRect,
      [radialStar.id]: radialStar,
      [group.id]: group,
    }
    doc.pages[0].children = [target.id, group.id]

    expect(isCompoundBrushCandidate(doc, group, target.id)).toBe(true)
    const payload = extractBrushSourcePayload(doc, group.id)
    expect(payload.layers).toHaveLength(2)
    expect(payload.layers?.[0]?.color).toBe('#ec4899')
    expect(payload.layers?.[1]?.color).toBe('#10b981')

    // Unordered stops still select the lowest-offset non-transparent stop.
    expect(extractBrushFillColor({
      ...paint('#ffffff'),
      kind: 'linear',
      stops: [
        { offset: 1, color: '#6366f1' },
        { offset: 0.2, color: '#f59e0b' },
      ],
    })).toBe('#f59e0b')

    // Validated through the real Rust WASM Editor.
    const editor = track(doc)
    const res = editor.updateProperties(
      [target.id],
      n => {
        n.vectorBrush = {
          ...defaultVectorBrush(payload.source),
          layers: payload.layers,
          sourceBounds: payload.sourceBounds,
        }
      },
      '应用渐变复合笔刷',
    )
    expect(res.status).toBe('committed')
    expect(editor.state.doc.nodes[target.id].vectorBrush?.layers?.map(l => l.color)).toEqual([
      '#ec4899',
      '#10b981',
    ])
  })
})

describe('#6982 Arm 3: Linked textPath handles flipped sources upright, unbinds width/height variables, and reacts to smoothing/pathOffset', () => {
  test('flipped source shape keeps linked textPath positive-determinant and bakes reflection into network with matching world geometry', () => {
    const doc = blank('flipped-textpath')
    doc.schemaVersion = 38
    // Asymmetric open curve so flip orientation is unambiguous.
    const curve = node('vector', 100, 40, 200, 60)
    const initialNet: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 60 },
        { id: 'v1', x: 200, y: 60 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1', c1: { x: 40, y: 0 }, c2: { x: 100, y: 0 } }],
      fillRule: 'nonzero',
    }
    curve.network = structuredClone(initialNet)
    const label = node('text', 100, 40, 200, 60)
    label.text = 'Hello Draw'
    label.textPath = { network: structuredClone(initialNet), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(label, curve.id)

    doc.nodes = { [curve.id]: curve, [label.id]: label }
    doc.pages[0].children = [curve.id, label.id]

    const editor = track(doc)
    // Flip source horizontally and widen to 240px.
    const res = editor.change('flip source horizontally', draft => {
      const s = draft.nodes[curve.id]
      s.width = 240
      s.transform = [-1, 0, 0, 1, 340, 40]
    })
    expect(res.status).toBe('committed')

    const synced = editor.state.doc.nodes[label.id]
    const det = synced.transform[0] * synced.transform[3] - synced.transform[1] * synced.transform[2]
    expect(det).toBeGreaterThan(0)
    expect(synced.width).toBe(240)

    // Baked path vertices must match the flipped source's world positions,
    // and open horizontal flip must run left-to-right (vStart.x < vEnd.x).
    const syncedNet = synced.textPath?.network
    expect(syncedNet?.vertices).toHaveLength(2)
    const firstVert = syncedNet?.vertices[0]
    const lastVert = syncedNet?.vertices[1]
    expect(firstVert).toBeDefined()
    expect(lastVert).toBeDefined()
    if (firstVert && lastVert) {
      const w0 = apply(worldMatrix(editor.state.doc, label.id), firstVert)
      const w1 = apply(worldMatrix(editor.state.doc, label.id), lastVert)
      expect(w0.x).toBeCloseTo(140, 6)
      expect(w1.x).toBeCloseTo(340, 6)
      expect(w0.x).toBeLessThan(w1.x)
    }

    // Vertical flip on a closed rectangle also stays positive-determinant.
    const rectDoc = blank('vflip-rect')
    rectDoc.schemaVersion = 38
    const rect = node('rectangle', 50, 20, 160, 80)
    const rectText = node('text', 50, 20, 160, 80)
    rectText.text = 'Vertical Flip'
    rectText.textPath = { network: pathNetwork('M0 0L160 0L160 80L0 80Z'), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(rectText, rect.id)
    rectDoc.nodes = { [rect.id]: rect, [rectText.id]: rectText }
    rectDoc.pages[0].children = [rect.id, rectText.id]
    const rectEditor = track(rectDoc)
    rectEditor.change('flip rect vertically', draft => {
      draft.nodes[rect.id].transform = [1, 0, 0, -1, 50, 100]
    })
    const vSynced = rectEditor.state.doc.nodes[rectText.id]
    const vDet = vSynced.transform[0] * vSynced.transform[3] - vSynced.transform[1] * vSynced.transform[2]
    expect(vDet).toBeGreaterThan(0)
    expect(vSynced.transform).toEqual([1, 0, 0, 1, 50, 20])
  })

  test('attaching text to an already-flipped shape via attach-text-path keeps glyphs upright and unbinds width/height variables', () => {
    const doc = blank('attach-flipped')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Sizes', defaultMode: 'Default', modes: ['Default'] }
    sys.variables.vw = { name: 'W', kind: 'number', collection: 'c1', values: { Default: 90 } }
    sys.variables.vh = { name: 'H', kind: 'number', collection: 'c1', values: { Default: 50 } }

    const rect = node('rectangle', 0, 0, 240, 80)
    rect.transform = [-1, 0, 0, 1, 240, 20]
    const text = node('text', 0, 0, 90, 50)
    text.text = 'Attached'
    text.bindings = { width: 'vw', height: 'vh' }
    doc.nodes = { [rect.id]: rect, [text.id]: text }
    doc.pages[0].children = [rect.id, text.id]

    const editor = track(doc)
    editor.select([rect.id, text.id])
    dispatchEditorCommand(editor, 'sketch-text-on-path')

    const attached = editor.state.doc.nodes[text.id]
    const det = attached.transform[0] * attached.transform[3] - attached.transform[1] * attached.transform[2]
    expect(det).toBeGreaterThan(0)
    expect(attached.width).toBe(240)
    expect(attached.height).toBe(80)
    expect(attached.bindings?.width).toBeUndefined()
    expect(attached.bindings?.height).toBeUndefined()
    expect(linkedTextPathSourceId(attached)).toBe(rect.id)
  })

  test('syncLinkedTextPaths unbinds width and height variables so kernel resolution does not snap bounds back', () => {
    const doc = blank('unbind-vars')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Sizes', defaultMode: 'Default', modes: ['Default'] }
    sys.variables.vw = { name: 'Width', kind: 'number', collection: 'c1', values: { Default: 100 } }
    sys.variables.vh = { name: 'Height', kind: 'number', collection: 'c1', values: { Default: 45 } }

    const shape = node('rectangle', 10, 20, 100, 45)
    const text = node('text', 10, 20, 100, 45)
    text.text = 'Bound'
    text.textPath = { network: pathNetwork('M0 0L100 0L100 45L0 45Z'), offset: 0, normal: 0, reverse: false }
    // Simulate a legacy document that already had width/height bindings alongside sketchTextPathSource.
    text.bindings = { width: 'vw', height: 'vh', sketchTextPathSource: shape.id }
    doc.nodes = { [shape.id]: shape, [text.id]: text }
    doc.pages[0].children = [shape.id, text.id]

    const editor = track(doc)
    const res = editor.change('resize source', draft => {
      draft.nodes[shape.id].width = 240
      draft.nodes[shape.id].height = 90
    })
    expect(res.status).toBe('committed')

    const synced = editor.state.doc.nodes[text.id]
    expect(synced.width).toBe(240)
    expect(synced.height).toBe(90)
    expect(synced.bindings?.width).toBeUndefined()
    expect(synced.bindings?.height).toBeUndefined()
    expect(linkedTextPathSourceId(synced)).toBe(shape.id)

    // Subsequent unrelated transaction still keeps 240x90 (not snapped back to 100x45 by vw/vh).
    editor.change('unrelated edit', draft => {
      draft.nodes[shape.id].name = 'Renamed'
    })
    expect(editor.state.doc.nodes[text.id].width).toBe(240)
    expect(editor.state.doc.nodes[text.id].height).toBe(90)
  })

  test('syncLinkedTextPaths reacts to source smoothing and pathOffset updates', () => {
    const doc = blank('smoothing-and-offset')
    doc.schemaVersion = 38
    const rect = node('rectangle', 20, 20, 160, 80)
    rect.radii = [20, 20, 20, 20]
    rect.smoothing = 0
    const text = node('text', 20, 20, 160, 80)
    text.text = 'Smooth & Offset'
    text.textPath = { network: pathNetwork('M0 0L160 0L160 80L0 80Z'), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(text, rect.id)
    doc.nodes = { [rect.id]: rect, [text.id]: text }
    doc.pages[0].children = [rect.id, text.id]

    const editor = track(doc)
    // Seed initial rounded network with smoothing = 0.
    editor.change('seed rounded', draft => {
      draft.nodes[rect.id].radii = [24, 24, 24, 24]
    })
    const beforeSmoothJson = JSON.stringify(editor.state.doc.nodes[text.id].textPath?.network)

    // Changing smoothing from 0 -> 0.8 must update textPath.network.
    editor.change('increase smoothing', draft => {
      draft.nodes[rect.id].smoothing = 0.8
    })
    const afterSmoothJson = JSON.stringify(editor.state.doc.nodes[text.id].textPath?.network)
    expect(afterSmoothJson).not.toBe(beforeSmoothJson)

    // Changing pathOffset from 0 -> 12 must also update textPath.network to the offset contour.
    editor.change('apply pathOffset', draft => {
      draft.nodes[rect.id].pathOffset = 12
    })
    const afterOffsetNet = editor.state.doc.nodes[text.id].textPath?.network
    expect(JSON.stringify(afterOffsetNet)).not.toBe(afterSmoothJson)
    const minX = Math.min(...(afterOffsetNet?.vertices.map(v => v.x) ?? [0]))
    expect(minX).toBeLessThan(-5)

    // Direct produceTextPathSyncedDraft / syncLinkedTextPaths also triggers on smoothing alone.
    const nextDraft = produceTextPathSyncedDraft(editor.state.doc, draft => {
      draft.nodes[rect.id].pathOffset = 0
      draft.nodes[rect.id].smoothing = 0.2
    })
    expect(JSON.stringify(nextDraft.nodes[text.id].textPath?.network)).not.toBe(JSON.stringify(afterOffsetNet))
    const manual = structuredClone(nextDraft)
    manual.nodes[rect.id].smoothing = 0.9
    syncLinkedTextPaths(nextDraft, manual)
    expect(JSON.stringify(manual.nodes[text.id].textPath?.network)).not.toBe(
      JSON.stringify(nextDraft.nodes[text.id].textPath?.network),
    )
  })
})
