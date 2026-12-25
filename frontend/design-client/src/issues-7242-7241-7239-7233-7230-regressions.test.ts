// Real Editor / Rust WASM regression suite for #7242, #7241, #7239, #7233, and #7230.
// Verifies animation rebase, Figma vector menu split/guards, shape builder layout/bindings/guards,
// vector eraser guards/filledFaces/paint UV/layout/animation rebase, and Lottie/SMIL export fidelity.
import { afterEach, describe, expect, test } from 'vitest'
import {
  createClip,
  decomposeTransform2d,
  pose,
  recordPropertyKeyframe,
  sampleTrackPose,
  syncTrackCompositeKeyframes,
  type AnimationClip,
} from './animation'
import {
  encodePngFromRgba,
  exportAnimationLottieJson,
  exportAnimationSvgSmil,
} from './animation-export'
import { rebaseRotationDeg } from './animation-rebase'
import { nativeEditorMenuAvailability } from './canvas-menu-model'
import { apply, inverse, multiply } from './commands/affine'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  figmaVectorOperationTarget,
  previewFigmaVectorOperation,
  splitVectorSelection,
} from './figma-vector-menu'
import { strokeWalks } from './geometry'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultSizing,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type Matrix,
  type Network,
} from './model'
import { applyShapeBuilder, previewShapeBuilder } from './shape-builder'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'
import { setSketchNodeBinding } from './sketch-node-bindings'
import {
  applyEraserEdits,
  createEraserPlanCache,
  planVectorEraser,
} from './vector-eraser'
import { isFigmaVectorOperationNode } from './vector-split-paths'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach((ed) => ed.dispose())
  interfacePreference.set({ uiMode: 'figma' })
})

function makeEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function make4x4LeftRedRightBluePngDataUrl(): string {
  const rgba = new Uint8Array(4 * 4 * 4)
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const i = (y * 4 + x) * 4
      if (x < 2) {
        rgba[i] = 255
        rgba[i + 1] = 0
        rgba[i + 2] = 0
        rgba[i + 3] = 255
      } else {
        rgba[i] = 0
        rgba[i + 1] = 0
        rgba[i + 2] = 255
        rgba[i + 3] = 255
      }
    }
  }
  const png = encodePngFromRgba(rgba, 4, 4)
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`
}

function normAngleDeg(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180
  if (Math.abs(a + 180) <= 1e-6) a = 180
  return a
}

function twoContourVector(x: number, y: number): ReturnType<typeof node> {
  const v = node('vector', x, y, 80, 40)
  v.fills = [paint('#3b82f6')]
  v.network = {
    fillRule: 'evenodd',
    vertices: [
      { id: 'a0', x: 50, y: 20 },
      { id: 'a1', x: 80, y: 20 },
      { id: 'a2', x: 80, y: 40 },
      { id: 'a3', x: 50, y: 40 },
      { id: 'b0', x: 0, y: 0 },
      { id: 'b1', x: 20, y: 0 },
      { id: 'b2', x: 20, y: 20 },
      { id: 'b3', x: 0, y: 20 },
    ],
    edges: [
      { id: 'ea0', from: 'a0', to: 'a1' },
      { id: 'ea1', from: 'a1', to: 'a2' },
      { id: 'ea2', from: 'a2', to: 'a3' },
      { id: 'ea3', from: 'a3', to: 'a0' },
      { id: 'eb0', from: 'b0', to: 'b1' },
      { id: 'eb1', from: 'b1', to: 'b2' },
      { id: 'eb2', from: 'b2', to: 'b3' },
      { id: 'eb3', from: 'b3', to: 'b0' },
    ],
  }
  return v
}

function makeConnector(doc: DesignDocument, x0: number, y0: number, x1: number, y1: number) {
  const wire = node('vector', x0, y0, Math.max(1, Math.abs(x1 - x0)), Math.max(1, Math.abs(y1 - y0)))
  wire.fills = []
  wire.strokes = [stroke('#111827', 2)]
  wire.network = {
    fillRule: 'nonzero',
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'c1', x: x1 - x0, y: y1 - y0 },
    ],
    edges: [{ id: 'ce0', from: 'c0', to: 'c1' }],
  }
  wire.connector = {
    from: { point: { x: x0, y: y0 } },
    to: { point: { x: x1, y: y1 } },
    style: 'straight',
  }
  if (doc.schemaVersion < 10) doc.schemaVersion = 10
  return wire
}

function makeVariableSystem(doc: DesignDocument) {
  const sys = emptySystem()
  sys.collections = { col1: { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' } }
  sys.activeModes = { col1: 'Default' }
  sys.variables = {
    vColor1: { name: 'primary', collection: 'col1', kind: 'color', values: { Default: '#ef4444' } },
    vColor2: { name: 'strokeCol', collection: 'col1', kind: 'color', values: { Default: '#1d4ed8' } },
    vColor3: { name: 'shadowCol', collection: 'col1', kind: 'color', values: { Default: '#000000' } },
    vOpacity: { name: 'alpha', collection: 'col1', kind: 'number', values: { Default: 0.8 } },
    vWidth: { name: 'w', collection: 'col1', kind: 'number', values: { Default: 60 } },
    vHeight: { name: 'h', collection: 'col1', kind: 'number', values: { Default: 60 } },
    vRadius: { name: 'r', collection: 'col1', kind: 'number', values: { Default: 8 } },
  }
  doc.designSystem = sys
  if (doc.schemaVersion < 12) doc.schemaVersion = 12
}

function expectValidDoc(doc: DesignDocument) {
  expect(() => validateDocument(doc)).not.toThrow()
}

describe('#7242 animation-rebase flipped containers & figma-vector-menu split/hotspot guards', () => {
  test('reparenting into and out of horizontal & vertical flipped frames mirrors rotation channel without 60deg jump', () => {
    const doc = blank('7242 flipped rebase')
    const hFlip = node('frame', 0, 0, 300, 300)
    hFlip.transform = [-1, 0, 0, 1, 300, 0]
    const vFlip = node('frame', 0, 0, 300, 300)
    vFlip.transform = [1, 0, 0, -1, 0, 300]
    const box = node('rectangle', 50, 40, 80, 50)
    const rad30 = (30 * Math.PI) / 180
    box.transform = [Math.cos(rad30), Math.sin(rad30), -Math.sin(rad30), Math.cos(rad30), 50, 40]
    doc.nodes[hFlip.id] = hFlip
    doc.nodes[vFlip.id] = vFlip
    doc.nodes[box.id] = box
    doc.pages[0].children = [hFlip.id, vFlip.id, box.id]

    const clip = createClip(doc, doc.pages[0].id, [box.id], false)
    clip.durationMs = 500
    recordPropertyKeyframe(doc, clip, [box.id], 'rotation', 0, { kind: 'linear' })
    const rad60 = (60 * Math.PI) / 180
    box.transform = [Math.cos(rad60), Math.sin(rad60), -Math.sin(rad60), Math.cos(rad60), 50, 40]
    recordPropertyKeyframe(doc, clip, [box.id], 'rotation', 500, { kind: 'linear' })
    box.transform = [Math.cos(rad30), Math.sin(rad30), -Math.sin(rad30), Math.cos(rad30), 50, 40]
    clip.tracks[0].rotationTurns = 1
    doc.animations = [clip]

    const ed = makeEditor(doc)
    // 1. Reparent into horizontally flipped frame.
    ed.reparent(box.id, hFlip.id)
    expectValidDoc(ed.state.doc)
    const trackInH = ed.state.doc.animations?.[0].tracks[0]
    expect(trackInH).toBeDefined()
    expect(trackInH?.properties?.rotation?.[0].value).toBeCloseTo(150, 4)
    expect(trackInH?.properties?.rotation?.[1].value).toBeCloseTo(120, 4)
    expect(trackInH?.rotationTurns).toBe(-1)

    const sampleWorldRot = (parentTransform: Matrix, timeMs: number) => {
      const t = ed.state.doc.animations?.[0].tracks[0]
      if (!t) throw new Error('missing track')
      const sampled = sampleTrackPose(t, timeMs)
      return normAngleDeg(decomposeTransform2d(multiply(parentTransform, sampled.transform)).rotationDeg)
    }
    expect(sampleWorldRot(hFlip.transform, 0)).toBeCloseTo(30, 4)
    expect(sampleWorldRot(hFlip.transform, 250)).toBeCloseTo(45, 4)
    expect(sampleWorldRot(hFlip.transform, 500)).toBeCloseTo(60, 4)

    // Subsequent composite sync (e.g. setTrackEasing) must keep exact +30/+45/+60 world rotation.
    const synced = structuredClone(trackInH)
    if (!synced) throw new Error('missing track')
    syncTrackCompositeKeyframes(synced, 500)
    expect(
      normAngleDeg(decomposeTransform2d(multiply(hFlip.transform, sampleTrackPose(synced, 0).transform)).rotationDeg),
    ).toBeCloseTo(30, 4)

    // 2. Reparent out of hFlip back to page: exact round-trip to +30 / +60.
    ed.reparent(box.id, doc.pages[0].id)
    const trackBack = ed.state.doc.animations?.[0].tracks[0]
    expect(trackBack?.properties?.rotation?.[0].value).toBeCloseTo(30, 4)
    expect(trackBack?.properties?.rotation?.[1].value).toBeCloseTo(60, 4)
    expect(trackBack?.rotationTurns).toBe(1)

    // 3. Reparent into vertically flipped frame: +30 -> -30 local -> +30 world.
    ed.reparent(box.id, vFlip.id)
    const trackInV = ed.state.doc.animations?.[0].tracks[0]
    expect(trackInV?.properties?.rotation?.[0].value).toBeCloseTo(-30, 4)
    expect(trackInV?.properties?.rotation?.[1].value).toBeCloseTo(-60, 4)
    expect(sampleWorldRot(vFlip.transform, 0)).toBeCloseTo(30, 4)
    expect(sampleWorldRot(vFlip.transform, 500)).toBeCloseTo(60, 4)

    // 4. Continuity across 0 deg, multi-turn spins, and non-uniform scaling.
    expect(rebaseRotationDeg(-30, [-1, 0, 0, 1, 300, 0])).toBeCloseTo(210, 6)
    expect(rebaseRotationDeg(30, [-1, 0, 0, 1, 300, 0])).toBeCloseTo(150, 6)
    expect(rebaseRotationDeg(0, [-1, 0, 0, 1, 300, 0])).toBeCloseTo(180, 6)
    expect(rebaseRotationDeg(360, [-1, 0, 0, 1, 300, 0])).toBeCloseTo(-180, 6)
    const nonUniformAngle = rebaseRotationDeg(45, [0.5, 0, 0, 1, 0, 0])
    expect(nonUniformAngle).toBeCloseTo((Math.atan2(1, 0.5) * 180) / Math.PI, 6)
  })

  test('Split Vector rebases animation tracks on both non-mask and masked multi-contour vectors (including rotation)', () => {
    // Non-mask multi-contour vector with position/size keyframes + properties
    const doc = blank('7242 split non-mask')
    const vec = twoContourVector(100, 100)
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    const clip = createClip(doc, doc.pages[0].id, [vec.id], false)
    clip.durationMs = 500
    const endPose = pose(vec)
    endPose.transform = [1, 0, 0, 1, 200, 100]
    clip.tracks[0].keyframes = [
      clip.tracks[0].keyframes[0],
      { timeMs: 500, value: endPose, easing: { kind: 'linear' } },
    ]
    recordPropertyKeyframe(doc, clip, [vec.id], 'position', 0, { kind: 'linear' })
    vec.transform = [1, 0, 0, 1, 200, 100]
    recordPropertyKeyframe(doc, clip, [vec.id], 'position', 500, { kind: 'linear' })
    vec.transform = [1, 0, 0, 1, 100, 100]
    recordPropertyKeyframe(doc, clip, [vec.id], 'size', 0, { kind: 'linear' })
    doc.animations = [clip]

    const ed = makeEditor(doc)
    ed.select([vec.id])
    expect(splitVectorSelection(ed)).toBe(true)
    expectValidDoc(ed.state.doc)

    const piece0 = ed.state.doc.nodes[vec.id]
    expect(piece0.transform[4]).toBeCloseTo(150, 4)
    expect(piece0.transform[5]).toBeCloseTo(120, 4)
    expect(piece0.width).toBeCloseTo(30, 4)
    expect(piece0.height).toBeCloseTo(20, 4)

    const track = ed.state.doc.animations?.[0].tracks[0]
    expect(track).toBeDefined()
    if (!track) throw new Error('missing track')
    const p0 = sampleTrackPose(track, 0)
    const p1 = sampleTrackPose(track, 500)
    expect(p0.transform[4]).toBeCloseTo(150, 4)
    expect(p0.transform[5]).toBeCloseTo(120, 4)
    expect(p1.transform[4]).toBeCloseTo(250, 4)
    expect(p1.transform[5]).toBeCloseTo(120, 4)
    expect(p0.width).toBeCloseTo(30, 4)
    expect(p0.height).toBeCloseTo(20, 4)
    expect(p0.network?.vertices).toHaveLength(4)

    // Rotated 90deg non-mask multi-contour vector: right-multiply (50, 20) -> (-20, +50)
    const docRot = blank('7242 split rotated')
    const rotVec = twoContourVector(100, 100)
    rotVec.transform = [0, 1, -1, 0, 100, 100]
    docRot.nodes[rotVec.id] = rotVec
    docRot.pages[0].children = [rotVec.id]
    docRot.animations = [createClip(docRot, docRot.pages[0].id, [rotVec.id], false)]
    const edRot = makeEditor(docRot)
    edRot.select([rotVec.id])
    expect(splitVectorSelection(edRot)).toBe(true)
    const rotPiece = edRot.state.doc.nodes[rotVec.id]
    const rotKf = edRot.state.doc.animations?.[0].tracks[0].keyframes[0]
    expect(rotPiece.transform[4]).toBeCloseTo(80, 4)
    expect(rotPiece.transform[5]).toBeCloseTo(150, 4)
    expect(rotKf?.value.transform[4]).toBeCloseTo(80, 4)
    expect(rotKf?.value.transform[5]).toBeCloseTo(150, 4)

    // Masked multi-contour vector: maskGroup(100,100) * piece0(50,20) == world(150,120)
    const docMask = blank('7242 split mask')
    const maskVec = twoContourVector(100, 100)
    maskVec.mask = true
    const maskedSibling = node('rectangle', 90, 90, 100, 100)
    docMask.nodes[maskVec.id] = maskVec
    docMask.nodes[maskedSibling.id] = maskedSibling
    docMask.pages[0].children = [maskVec.id, maskedSibling.id]
    docMask.animations = [createClip(docMask, docMask.pages[0].id, [maskVec.id], false)]
    const edMask = makeEditor(docMask)
    edMask.select([maskVec.id])
    expect(splitVectorSelection(edMask)).toBe(true)
    const groupId = edMask.state.doc.pages[0].children[0]
    const groupNode = edMask.state.doc.nodes[groupId]
    const maskTrack = edMask.state.doc.animations?.[0].tracks[0]
    expect(maskTrack).toBeDefined()
    if (!maskTrack) throw new Error('missing mask track')
    const maskWorld = multiply(groupNode.transform, sampleTrackPose(maskTrack, 0).transform)
    expect(maskWorld[4]).toBeCloseTo(150, 4)
    expect(maskWorld[5]).toBeCloseTo(120, 4)
  })

  test('figmaVectorOperationTarget & menu reject Sketch hotspots for both simplify and offset', () => {
    const doc = blank('7242 hotspot guard')
    const hs1 = node('rectangle', 20, 20, 120, 60)
    const hs2 = node('rectangle', 160, 20, 120, 60)
    doc.nodes[hs1.id] = hs1
    doc.nodes[hs2.id] = hs2
    doc.pages[0].children = [hs1.id, hs2.id]
    authorSketchHotspot(doc, hs1)
    setSketchNodeBinding(doc, hs2, 'sketchSourceHotspot', 'true')

    const ed = makeEditor(doc)
    for (const id of [hs1.id, hs2.id]) {
      ed.select([id])
      expect(isSketchHotspot(ed.state.doc, ed.state.doc.nodes[id])).toBe(true)
      expect(isFigmaVectorOperationNode(ed.state.doc.nodes[id], ed.state.doc)).toBe(false)
      expect(figmaVectorOperationTarget(ed, 'simplify')).toBeNull()
      expect(figmaVectorOperationTarget(ed, 'offset')).toBeNull()
      expect(nativeEditorMenuAvailability(ed, 'figma', true)['simplify-vector']).toBe(false)
      expect(
        previewFigmaVectorOperation(
          {
            document: ed.state.doc,
            revision: ed.state.version,
            session: ed.sessionGeneration,
            page: ed.state.page,
            selection: [id],
            id,
            kind: 'offset',
            defaultValue: 5,
            offsetJoins: true,
          },
          5,
          'round',
        ),
      ).toBeUndefined()
    }
  })
})

describe('#7241 shape-builder auto-layout/grid sizing.absolute, constraints, bindings & semantic guards', () => {
  test('merging absolute shapes inside horizontal Auto Layout preserves sizing.absolute, constraints, position, and style bindings', () => {
    const doc = blank('7241 auto-layout')
    makeVariableSystem(doc)
    const frame = node('frame', 0, 0, 400, 300)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [16, 16, 16, 16], gap: 12 }
    const flow = node('rectangle', 0, 0, 60, 40)
    const a = node('rectangle', 200, 150, 60, 60)
    a.fills = [paint('#ef4444')]
    a.strokes = []
    a.effects = [effect('shadow')]
    a.opacity = 0.8
    a.sizing = { ...defaultSizing(), absolute: true }
    a.constraints = { horizontal: 'end', vertical: 'end' }
    a.bindings = {
      'fills.0.color': 'vColor1',
      'effects.0.color': 'vColor3',
      opacity: 'vOpacity',
      width: 'vWidth',
      height: 'vHeight',
      'radii.0': 'vRadius',
      cornerRadius: 'vRadius',
    }
    const b = node('rectangle', 240, 150, 60, 60)
    b.fills = [paint('#3b82f6')]
    b.sizing = { ...defaultSizing(), absolute: true }

    doc.nodes[frame.id] = frame
    doc.nodes[flow.id] = flow
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    // Place `a` above `b` so `a` is the merge styleSource.
    frame.children = [flow.id, b.id, a.id]
    doc.pages[0].children = [frame.id]

    const ed = makeEditor(doc)
    const preview = previewShapeBuilder(ed.state.doc, [b.id, a.id])
    const created: string[] = []
    const res = ed.change(
      'Shape Builder Merge',
      (draft) => {
        created.push(...applyShapeBuilder(draft, preview, preview.regions.map((r) => r.id), 'merge'))
      },
      created,
    )
    expect(res.status).toBe('committed')
    expectValidDoc(ed.state.doc)
    expect(created).toHaveLength(1)

    const merged = ed.state.doc.nodes[created[0]]
    expect(merged.sizing?.absolute).toBe(true)
    expect(merged.sizing?.width).toBe('fixed')
    expect(merged.sizing?.height).toBe('fixed')
    // Must stay at (200, 150) — NOT reflowed to (88, 16)!
    expect(merged.transform[4]).toBeCloseTo(200, 2)
    expect(merged.transform[5]).toBeCloseTo(150, 2)
    expect(merged.constraints).toMatchObject({ horizontal: 'end', vertical: 'end' })
    expect(merged.bindings).toEqual({
      'fills.0.color': 'vColor1',
      'effects.0.color': 'vColor3',
      opacity: 'vOpacity',
    })
  })

  test('merging absolute shapes inside CSS Grid inherits constraints even when topmost peer omits constraints, and maps expanded stroke bindings', () => {
    const doc = blank('7241 css-grid')
    makeVariableSystem(doc)
    const grid = node('frame', 0, 0, 400, 300)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      padding: [16, 16, 16, 16],
      gap: 12,
    }
    const a = node('rectangle', 200, 150, 60, 60)
    a.fills = [paint('#ef4444')]
    a.strokes = [stroke('#1d4ed8', 6)]
    a.sizing = { ...defaultSizing(), absolute: true }
    a.constraints = { horizontal: 'end', vertical: 'end' }
    a.bindings = { 'strokes.0.paint.color': 'vColor2' }
    const b = node('rectangle', 240, 150, 60, 60)
    b.fills = [paint('#3b82f6')]
    b.sizing = { ...defaultSizing(), absolute: true }

    doc.nodes[grid.id] = grid
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    // Place `b` (no constraints) above `a` (has constraints).
    grid.children = [a.id, b.id]
    doc.pages[0].children = [grid.id]

    const ed = makeEditor(doc)
    const preview = previewShapeBuilder(ed.state.doc, [a.id, b.id])
    const interiorIds = preview.regions.filter((r) => r.styleSource?.stroke === undefined).map((r) => r.id)
    const created: string[] = []
    const res = ed.change(
      'Grid Merge',
      (draft) => {
        created.push(...applyShapeBuilder(draft, preview, interiorIds, 'merge'))
      },
      created,
    )
    expect(res.status).toBe('committed')
    expectValidDoc(ed.state.doc)
    const merged = ed.state.doc.nodes[created[created.length - 1]]
    expect(merged.sizing?.absolute).toBe(true)
    // `a` has a 6px centered stroke expanded into its own stroke-band region, so the
    // merged interior starts at x=203 (half stroke inset) — NOT reflowed to grid cell (16, 16)!
    expect(merged.transform[4]).toBeCloseTo(203, 1)
    expect(merged.transform[5]).toBeCloseTo(150, 1)
    expect(merged.constraints).toMatchObject({ horizontal: 'end', vertical: 'end' })

    // Unmerged expanded stroke-band regions from `a` must remap `strokes.0.paint.color` -> `fills.0.color`.
    const strokeRegions = created
      .slice(0, -1)
      .map((id) => ed.state.doc.nodes[id])
      .filter((item) => item.bindings?.['fills.0.color'] === 'vColor2')
    expect(strokeRegions.length).toBeGreaterThan(0)
  })

  test('shape builder fails closed on whiteboard connectors, board objects, and Sketch hotspots', () => {
    const doc = blank('7241 semantic guards')
    const box = node('rectangle', 0, 0, 100, 100)
    const wire = makeConnector(doc, 20, 50, 140, 50)
    const hotspot = node('rectangle', 30, 30, 80, 80)
    const sticky = node('rectangle', 40, 40, 80, 80)
    sticky.board = { kind: 'sticky' }
    doc.nodes[box.id] = box
    doc.nodes[wire.id] = wire
    doc.nodes[hotspot.id] = hotspot
    doc.nodes[sticky.id] = sticky
    doc.pages[0].children = [box.id, wire.id, hotspot.id, sticky.id]
    authorSketchHotspot(doc, hotspot)

    expect(() => previewShapeBuilder(doc, [box.id, wire.id])).toThrow(/连接线|热点/)
    expect(() => previewShapeBuilder(doc, [box.id, hotspot.id])).toThrow(/连接线|热点/)
    expect(() => previewShapeBuilder(doc, [box.id, sticky.id])).toThrow(/连接线|热点/)
    expect(doc.nodes[wire.id].connector).toBeDefined()
    expect(isSketchHotspot(doc, doc.nodes[hotspot.id])).toBe(true)

    // Negative control: merging two ordinary flow shapes inside Auto Layout does NOT promote them to absolute.
    const flowDoc = blank('7241 flow negative control')
    const flowFrame = node('frame', 0, 0, 300, 200)
    flowFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [16, 16, 16, 16], gap: -20 }
    const f1 = node('rectangle', 0, 0, 60, 60)
    const f2 = node('rectangle', 0, 0, 60, 60)
    flowDoc.nodes[flowFrame.id] = flowFrame
    flowDoc.nodes[f1.id] = f1
    flowDoc.nodes[f2.id] = f2
    flowFrame.children = [f1.id, f2.id]
    flowDoc.pages[0].children = [flowFrame.id]
    const edFlow = makeEditor(flowDoc)
    const flowPreview = previewShapeBuilder(edFlow.state.doc, [f1.id, f2.id])
    const flowOut: string[] = []
    const flowRes = edFlow.change('Merge Flow', (draft) => {
      flowOut.push(...applyShapeBuilder(draft, flowPreview, flowPreview.regions.map((r) => r.id), 'merge'))
    }, flowOut)
    expect(flowRes.status).toBe('committed')
    expectValidDoc(edFlow.state.doc)
    expect(edFlow.state.doc.nodes[flowOut[0]].sizing?.absolute).toBeFalsy()
  })
})

describe('#7239 & #7233 vector-eraser guards, fill/filledFaces semantics, paint UV, layout sizing & animation rebase', () => {
  test('vector eraser skips connectors, board objects, and Sketch hotspots in both uncached and cached plans', () => {
    const doc = blank('7239 guards')
    const wire = makeConnector(doc, 0, 50, 100, 50)
    const hotspot = node('rectangle', 0, 0, 100, 100)
    const boardObj = node('rectangle', 0, 0, 100, 100)
    boardObj.board = { kind: 'sticky' }
    doc.nodes[wire.id] = wire
    doc.nodes[hotspot.id] = hotspot
    doc.nodes[boardObj.id] = boardObj
    doc.pages[0].children = [wire.id, hotspot.id, boardObj.id]
    authorSketchHotspot(doc, hotspot)

    const swipe = [{ x: 10, y: 50 }, { x: 90, y: 50 }]
    const direct = planVectorEraser(doc, doc.pages[0].id, swipe, 12)
    expect(direct.edits).toHaveLength(0)

    const cache = createEraserPlanCache(doc, doc.pages[0].id, 12)
    const cached = planVectorEraser(doc, doc.pages[0].id, swipe, 12, cache)
    expect(cached.edits).toHaveLength(0)
  })

  test('fill.opacity === 0 and filledFaces: [] take open stroke cuts without creating ghost solid fills', () => {
    // 1. Visible fill with opacity === 0 + 6px black stroke
    const docZero = blank('7239 zero opacity fill')
    const rectZero = node('rectangle', 0, 0, 100, 100)
    rectZero.fills = [{ ...paint('#ff0000'), visible: true, opacity: 0 }]
    rectZero.strokes = [stroke('#000000', 6)]
    docZero.nodes[rectZero.id] = rectZero
    docZero.pages[0].children = [rectZero.id]

    const zeroPlan = planVectorEraser(docZero, docZero.pages[0].id, [{ x: 50, y: 0 }], 10)
    expect(zeroPlan.edits).toHaveLength(1)
    expect(zeroPlan.edits[0].kind).toBe('update')
    if (zeroPlan.edits[0].kind === 'update' && zeroPlan.edits[0].node.network) {
      const walks = strokeWalks(zeroPlan.edits[0].node.network)
      expect(walks.every((w) => !w.closed)).toBe(true)
    }

    // 2. Hollow closed loop (`filledFaces: []`) with red fill + 4px black stroke
    const docHollow = blank('7239 hollow loop')
    docHollow.schemaVersion = 10
    const ring = node('vector', 0, 0, 100, 100)
    ring.fills = [paint('#ff0000')]
    ring.strokes = [stroke('#000000', 4)]
    ring.network = {
      fillRule: 'evenodd',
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
      filledFaces: [],
    }
    docHollow.nodes[ring.id] = ring
    docHollow.pages[0].children = [ring.id]

    const hollowPlan = planVectorEraser(docHollow, docHollow.pages[0].id, [{ x: 50, y: 0 }], 10)
    expect(hollowPlan.edits).toHaveLength(1)
    expect(hollowPlan.edits[0].kind).toBe('update')
    if (hollowPlan.edits[0].kind === 'update') {
      expect(hollowPlan.edits[0].node.network?.filledFaces).toEqual([])
      const walks = hollowPlan.edits[0].node.network ? strokeWalks(hollowPlan.edits[0].node.network) : []
      expect(walks.every((w) => !w.closed)).toBe(true)
    }
  })

  test('selective multi-face filledFaces erases only filled faces while keeping adjacent hollow square unfilled', () => {
    const makeTwoSquaresDoc = () => {
      const doc = blank('7239 selective faces')
      doc.schemaVersion = 10
      const netNode = node('vector', 0, 0, 100, 100)
      netNode.fills = [paint('#ff0000')]
      netNode.strokes = [stroke('#000000', 2)]
      const network: Network = {
        fillRule: 'evenodd',
        vertices: [
          { id: 'v0', x: 0, y: 0 },
          { id: 'v1', x: 50, y: 0 },
          { id: 'v2', x: 50, y: 100 },
          { id: 'v3', x: 0, y: 100 },
          { id: 'v4', x: 100, y: 0 },
          { id: 'v5', x: 100, y: 100 },
        ],
        edges: [
          { id: 'eTopL', from: 'v0', to: 'v1' },
          { id: 'eMid', from: 'v1', to: 'v2' },
          { id: 'eBotL', from: 'v2', to: 'v3' },
          { id: 'eLeft', from: 'v3', to: 'v0' },
          { id: 'eTopR', from: 'v1', to: 'v4' },
          { id: 'eRight', from: 'v4', to: 'v5' },
          { id: 'eBotR', from: 'v5', to: 'v2' },
        ],
        filledFaces: [['eTopL', 'eMid', 'eBotL', 'eLeft']],
      }
      netNode.network = network
      doc.nodes[netNode.id] = netNode
      doc.pages[0].children = [netNode.id]
      return { doc, netNode }
    }

    // 1. Erase left edge of filled left square -> left square notched & in filledFaces, right square stays hollow.
    {
      const { doc, netNode } = makeTwoSquaresDoc()
      const ed = makeEditor(doc)
      const plan = planVectorEraser(ed.state.doc, ed.state.page, [{ x: 0, y: 50 }], 10)
      expect(plan.edits).toHaveLength(1)
      const res = ed.change('Erase Left', (draft) => applyEraserEdits(draft, plan.edits))
      expect(res.status).toBe('committed')
      expectValidDoc(ed.state.doc)
      const after = ed.state.doc.nodes[netNode.id]
      expect(after.network?.filledFaces).toBeDefined()
      expect(after.network?.filledFaces).toHaveLength(1)
      // Right-square vertices at x=100 must NOT belong to any edge in filledFaces[0].
      const filledEdgeIds = new Set(after.network?.filledFaces?.[0] ?? [])
      const byId = new Map((after.network?.vertices ?? []).map((v) => [v.id, v]))
      const maxFilledX = Math.max(
        ...(after.network?.edges ?? [])
          .filter((e) => filledEdgeIds.has(e.id))
          .flatMap((e) => [byId.get(e.from)?.x ?? 0, byId.get(e.to)?.x ?? 0]),
      )
      expect(maxFilledX).toBeLessThanOrEqual(50.1)
      const maxAllX = Math.max(...(after.network?.vertices ?? []).map((v) => v.x))
      expect(maxAllX).toBeCloseTo(100, 1)
    }

    // 2. Erase right edge of hollow right square -> left square stays intact & filled, right square opened.
    {
      const { doc, netNode } = makeTwoSquaresDoc()
      const ed = makeEditor(doc)
      const plan = planVectorEraser(ed.state.doc, ed.state.page, [{ x: 100, y: 50 }], 10)
      expect(plan.edits).toHaveLength(1)
      const res = ed.change('Erase Right', (draft) => applyEraserEdits(draft, plan.edits))
      expect(res.status).toBe('committed')
      expectValidDoc(ed.state.doc)
      const after = ed.state.doc.nodes[netNode.id]
      expect(after.network?.filledFaces).toHaveLength(1)
      expect(after.network?.filledFaces?.[0]).toHaveLength(4)
    }

    // 3. Erase entire left square while right square survives -> filledFaces stays [] (never undefined).
    {
      const { doc, netNode } = makeTwoSquaresDoc()
      const ed = makeEditor(doc)
      const plan = planVectorEraser(ed.state.doc, ed.state.page, [{ x: 20, y: 0 }, { x: 20, y: 100 }], 42)
      expect(plan.edits).toHaveLength(1)
      const res = ed.change('Erase All Left', (draft) => applyEraserEdits(draft, plan.edits))
      expect(res.status).toBe('committed')
      expectValidDoc(ed.state.doc)
      const after = ed.state.doc.nodes[netNode.id]
      expect(after.network?.filledFaces).toEqual([])
    }
  })

  test('compactNetworkBounds remaps linear/radial gradient & image UV transforms and unbinds auto-layout fill/relative sizing', () => {
    const pngUrl = make4x4LeftRedRightBluePngDataUrl()

    // 1. Linear gradient fill & linear gradient stroke on 200x100 rectangle erased on left half.
    const docGrad = blank('7233 gradient uv')
    const gradRect = node('rectangle', 0, 0, 200, 100)
    gradRect.fills = [
      {
        ...paint('#ff0000', 'linear'),
        angle: 0,
        stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      },
    ]
    gradRect.strokes = [
      {
        ...stroke('#ff0000', 4),
        paint: {
          ...paint('#ff0000', 'linear'),
          angle: 0,
          stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
        },
      },
    ]
    docGrad.nodes[gradRect.id] = gradRect
    docGrad.pages[0].children = [gradRect.id]

    const edGrad = makeEditor(docGrad)
    const gradPlan = planVectorEraser(
      edGrad.state.doc,
      edGrad.state.page,
      [{ x: 50, y: -10 }, { x: 50, y: 110 }],
      62,
    )
    expect(gradPlan.edits).toHaveLength(1)
    const gradRes = edGrad.change('Erase Grad Left', (draft) => applyEraserEdits(draft, gradPlan.edits))
    expect(gradRes.status).toBe('committed')
    expectValidDoc(edGrad.state.doc)
    expect(edGrad.state.doc.schemaVersion).toBeGreaterThanOrEqual(4)
    const afterGrad = edGrad.state.doc.nodes[gradRect.id]
    expect(afterGrad.transform[4]).toBeGreaterThan(100)
    expect(afterGrad.width).toBeLessThan(100)
    expect(afterGrad.fills[0].transform).toBeDefined()
    expect(afterGrad.strokes[0].paint.transform).toBeDefined()
    if (afterGrad.fills[0].transform) {
      const inv = inverse(afterGrad.fills[0].transform)
      // Target UV x=0 (left cut edge) must map to source gradient t = minX / 200, and x=1 to 1.0!
      expect(apply(inv, { x: 0, y: 0.5 }).x).toBeCloseTo(afterGrad.transform[4] / 200, 3)
      expect(apply(inv, { x: 1, y: 0.5 }).x).toBeCloseTo(1, 3)
    }

    // 2. Image fills (`fit: 'stretch'` and `fit: 'cover'`) + radial gradient erased on left half keep UV in place.
    for (const fit of ['stretch', 'cover'] as const) {
      const docImg = blank(`7233 image uv ${fit}`)
      const imgRect = node('rectangle', 0, 0, 200, 100)
      imgRect.fills = [{ ...paint('#ffffff', 'image'), image: pngUrl, fit }]
      docImg.nodes[imgRect.id] = imgRect
      docImg.pages[0].children = [imgRect.id]

      const edImg = makeEditor(docImg)
      const imgPlan = planVectorEraser(
        edImg.state.doc,
        edImg.state.page,
        [{ x: 50, y: -10 }, { x: 50, y: 110 }],
        62,
      )
      const imgRes = edImg.change('Erase Img Left', (draft) => applyEraserEdits(draft, imgPlan.edits))
      expect(imgRes.status).toBe('committed')
      expectValidDoc(edImg.state.doc)
      const afterImg = edImg.state.doc.nodes[imgRect.id]
      expect(afterImg.fills[0].transform).toBeDefined()
      if (fit === 'stretch' && afterImg.fills[0].transform) {
        const inv = inverse(afterImg.fills[0].transform)
        expect(apply(inv, { x: 0, y: 0.5 }).x).toBeCloseTo(afterImg.transform[4] / 200, 3)
        expect(apply(inv, { x: 1, y: 0.5 }).x).toBeCloseTo(1, 3)
      }
    }

    const docRad = blank('7233 radial uv')
    const radRect = node('rectangle', 0, 0, 200, 100)
    radRect.fills = [{
      ...paint('#ff0000', 'radial'),
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    docRad.nodes[radRect.id] = radRect
    docRad.pages[0].children = [radRect.id]
    const edRad = makeEditor(docRad)
    const radPlan = planVectorEraser(edRad.state.doc, edRad.state.page, [{ x: 50, y: -10 }, { x: 50, y: 110 }], 62)
    expect(edRad.change('Erase Radial Left', (draft) => applyEraserEdits(draft, radPlan.edits)).status).toBe('committed')
    expectValidDoc(edRad.state.doc)
    expect(edRad.state.doc.nodes[radRect.id].fills[0].transform).toBeDefined()

    // 3. Auto-layout child with `sizing.width = 'fill'` (and `height = 'fill'`) erased on left half
    // unbinds width to `'fixed'` so layout does NOT snap width back to 200px, while height stays `'fill'`.
    const docLayout = blank('7233 layout fill unbind')
    const frame = node('frame', 0, 0, 200, 100)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0], gap: 0 }
    const child = node('rectangle', 0, 0, 200, 100)
    child.fills = [paint('#3b82f6')]
    child.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    docLayout.nodes[frame.id] = frame
    docLayout.nodes[child.id] = child
    frame.children = [child.id]
    docLayout.pages[0].children = [frame.id]

    const edLayout = makeEditor(docLayout)
    const layoutPlan = planVectorEraser(
      edLayout.state.doc,
      edLayout.state.page,
      [{ x: 50, y: -10 }, { x: 50, y: 110 }],
      62,
    )
    const layoutRes = edLayout.change('Erase Auto Layout Child', (draft) => applyEraserEdits(draft, layoutPlan.edits))
    expect(layoutRes.status).toBe('committed')
    expectValidDoc(edLayout.state.doc)
    const afterChild = edLayout.state.doc.nodes[child.id]
    expect(afterChild.sizing?.width).toBe('fixed')
    expect(afterChild.sizing?.height).toBe('fill')
    expect(afterChild.width).toBeLessThan(100)

    // 4. Relative sizing child unbinds `relative` + deletes `widthRatio` on erased axis.
    const docRel = blank('7233 relative unbind')
    docRel.schemaVersion = 29
    const relFrame = node('frame', 0, 0, 200, 100)
    relFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0], gap: 0 }
    const relChild = node('rectangle', 0, 0, 100, 100)
    relChild.fills = [paint('#10b981')]
    relChild.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'fixed' }
    docRel.nodes[relFrame.id] = relFrame
    docRel.nodes[relChild.id] = relChild
    relFrame.children = [relChild.id]
    docRel.pages[0].children = [relFrame.id]

    const edRel = makeEditor(docRel)
    const relPlan = planVectorEraser(
      edRel.state.doc,
      edRel.state.page,
      [{ x: 10, y: -10 }, { x: 10, y: 110 }],
      35,
    )
    const relRes = edRel.change('Erase Relative Child', (draft) => applyEraserEdits(draft, relPlan.edits))
    expect(relRes.status).toBe('committed')
    expectValidDoc(edRel.state.doc)
    const afterRel = edRel.state.doc.nodes[relChild.id]
    expect(afterRel.sizing?.width).toBe('fixed')
    expect(afterRel.sizing?.widthRatio).toBeUndefined()
    expect(afterRel.width).toBeLessThan(70)
  })

  test('applyEraserEdits rebases animations on both vectors and primitives converted to vector without pruning tracks', () => {
    // 1. Animated vector erased on left ~25px
    const doc = blank('7239 animated vector & rect')
    const vec = node('vector', 100, 50, 100, 60)
    vec.fills = [
      {
        ...paint('#ef4444', 'linear'),
        angle: 0,
        stops: [{ offset: 0, color: '#ef4444' }, { offset: 1, color: '#1d4ed8' }],
      },
    ]
    vec.network = {
      fillRule: 'evenodd',
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
        { id: 'v2', x: 100, y: 60 },
        { id: 'v3', x: 0, y: 60 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
    }
    const rect = node('rectangle', 100, 160, 100, 60)
    rect.fills = [paint('#10b981')]
    doc.nodes[vec.id] = vec
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [vec.id, rect.id]

    const clip = createClip(doc, doc.pages[0].id, [vec.id, rect.id], false)
    clip.durationMs = 500
    const initVecTrack = clip.tracks.find((t) => t.nodeId === vec.id)
    const initRectTrack = clip.tracks.find((t) => t.nodeId === rect.id)
    if (!initVecTrack || !initRectTrack) throw new Error('missing initial tracks')
    const vecEnd = pose(vec)
    vecEnd.transform = [1, 0, 0, 1, 200, 50]
    initVecTrack.keyframes = [
      initVecTrack.keyframes[0],
      { timeMs: 500, value: vecEnd, easing: { kind: 'linear' } },
    ]
    recordPropertyKeyframe(doc, clip, [vec.id], 'position', 0, { kind: 'linear' })
    vec.transform = [1, 0, 0, 1, 200, 50]
    recordPropertyKeyframe(doc, clip, [vec.id], 'position', 500, { kind: 'linear' })
    vec.transform = [1, 0, 0, 1, 100, 50]

    const rectEnd = pose(rect)
    rectEnd.transform = [1, 0, 0, 1, 200, 160]
    initRectTrack.keyframes = [
      initRectTrack.keyframes[0],
      { timeMs: 500, value: rectEnd, easing: { kind: 'linear' } },
    ]
    doc.animations = [clip]

    const ed = makeEditor(doc)
    const swipe = [{ x: 105, y: 40 }, { x: 105, y: 230 }]
    const plan = planVectorEraser(ed.state.doc, ed.state.page, swipe, 20)
    expect(plan.edits).toHaveLength(2)
    const res = ed.change('Erase Animated Nodes', (draft) => applyEraserEdits(draft, plan.edits))
    expect(res.status).toBe('committed')
    expectValidDoc(ed.state.doc)

    const afterClip = ed.state.doc.animations?.[0]
    expect(afterClip?.tracks).toHaveLength(2)

    const afterVec = ed.state.doc.nodes[vec.id]
    const vecTrack = afterClip?.tracks.find((t) => t.nodeId === vec.id)
    expect(vecTrack).toBeDefined()
    if (!vecTrack) throw new Error('missing vec track')
    const deltaX = afterVec.transform[4] - 100
    expect(deltaX).toBeGreaterThan(20)
    expect(sampleTrackPose(vecTrack, 0).transform[4]).toBeCloseTo(100 + deltaX, 3)
    expect(sampleTrackPose(vecTrack, 500).transform[4]).toBeCloseTo(200 + deltaX, 3)
    expect(sampleTrackPose(vecTrack, 0).width).toBeCloseTo(afterVec.width, 3)
    expect(vecTrack.keyframes[0].value.fills[0].transform).toBeDefined()

    // Primitive rectangle converted to vector must keep its track instead of being pruned.
    const afterRect = ed.state.doc.nodes[rect.id]
    expect(afterRect.kind).toBe('vector')
    const rectTrack = afterClip?.tracks.find((t) => t.nodeId === rect.id)
    expect(rectTrack).toBeDefined()
    if (!rectTrack) throw new Error('missing rect track')
    expect(rectTrack.keyframes.every((k) => k.value.kind === 'vector')).toBe(true)
    const rectDeltaX = afterRect.transform[4] - 100
    expect(sampleTrackPose(rectTrack, 0).transform[4]).toBeCloseTo(100 + rectDeltaX, 3)
    expect(sampleTrackPose(rectTrack, 500).transform[4]).toBeCloseTo(200 + rectDeltaX, 3)
    expect(sampleTrackPose(rectTrack, 0).width).toBeCloseTo(afterRect.width, 3)
  })
})

describe('#7230 animation-export Lottie & SMIL geometric fidelity and multi-paint stacks/warnings', () => {
  test('Lottie & SMIL accurately export polygons, stars, arc ellipses, full donuts, uneven corners, and multi-fill/stroke stacks', () => {
    const doc = blank('7230 animation export fidelity')
    doc.schemaVersion = 7

    const hex = node('polygon', 0, 0, 100, 100)
    hex.name = 'Hexagon'
    hex.points = 6
    hex.fills = [paint('#3b82f6')]

    const star = node('star', 120, 0, 100, 100)
    star.name = 'Star5'
    star.points = 5
    star.innerRadius = 0.4
    star.fills = [paint('#f59e0b')]

    const donutArc = node('ellipse', 240, 0, 100, 100)
    donutArc.name = 'DonutArc'
    donutArc.arc = { startAngle: 0, sweepAngle: 1.5 * Math.PI, innerRadius: 0.5 }
    donutArc.fills = [paint('#10b981')]

    const fullDonut = node('ellipse', 360, 0, 100, 100)
    fullDonut.name = 'FullDonut'
    fullDonut.arc = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0.5 }
    fullDonut.fills = [paint('#8b5cf6')]

    const asym = node('rectangle', 480, 0, 100, 100)
    asym.name = 'AsymCorners'
    asym.radii = [24, 0, 24, 0]
    asym.fills = [paint('#ef4444'), { ...paint('#1d4ed8'), opacity: 0.5 }]
    asym.strokes = [stroke('#22c55e', 2), stroke('#eab308', 6)]

    const plainRect = node('rectangle', 0, 140, 80, 80)
    plainRect.name = 'UniformRect'
    plainRect.radii = [12, 12, 12, 12]
    plainRect.fills = [paint('#0ea5e9')]

    const plainEllipse = node('ellipse', 120, 140, 80, 80)
    plainEllipse.name = 'PlainEllipse'
    plainEllipse.fills = [paint('#ec4899')]

    const allNodes = [hex, star, donutArc, fullDonut, asym, plainRect, plainEllipse]
    for (const item of allNodes) doc.nodes[item.id] = item
    doc.pages[0].children = allNodes.map((item) => item.id)
    expectValidDoc(doc)

    const clip: AnimationClip = createClip(
      doc,
      doc.pages[0].id,
      allNodes.map((item) => item.id),
      false,
    )

    // --- Lottie JSON verification ---
    const lottieExport = exportAnimationLottieJson(doc, clip, { fps: 60 })
    const layerItems = (layerName: string) => {
      const layer = lottieExport.lottie.layers.find((l) => l.nm === layerName)
      expect(layer?.ty).toBe(4)
      if (!layer || layer.ty !== 4) throw new Error(`missing shape layer ${layerName}`)
      return (layer.shapes[0] as { it: Array<Record<string, unknown>> }).it
    }

    // 1. Hexagon -> closed 6-vertex path (`ty: 'sh'`), NOT `ty: 'rc'`
    const hexItems = layerItems('Hexagon')
    expect(hexItems.some((it) => it.ty === 'rc')).toBe(false)
    const hexPath = hexItems.find((it) => it.ty === 'sh') as { ks: { k: { c: boolean; v: number[][] } } }
    expect(hexPath).toBeDefined()
    expect(hexPath.ks.k.c).toBe(true)
    expect(hexPath.ks.k.v).toHaveLength(6)

    // 2. Star5 -> closed 10-vertex alternating star path (`ty: 'sh'`), NOT `ty: 'rc'`
    const starItems = layerItems('Star5')
    expect(starItems.some((it) => it.ty === 'rc')).toBe(false)
    const starPath = starItems.find((it) => it.ty === 'sh') as { ks: { k: { c: boolean; v: number[][] } } }
    expect(starPath).toBeDefined()
    expect(starPath.ks.k.c).toBe(true)
    expect(starPath.ks.k.v).toHaveLength(10)
    const outerRadius = Math.hypot(starPath.ks.k.v[0][0], starPath.ks.k.v[0][1])
    const innerRadius = Math.hypot(starPath.ks.k.v[1][0], starPath.ks.k.v[1][1])
    expect(innerRadius / outerRadius).toBeCloseTo(0.4, 2)

    // 3. DonutArc (270deg, innerRadius 0.5) -> cubic Bezier `ty: 'sh'`, NOT `ty: 'el'`
    const arcItems = layerItems('DonutArc')
    expect(arcItems.some((it) => it.ty === 'el')).toBe(false)
    const arcPath = arcItems.find((it) => it.ty === 'sh') as {
      ks: { k: { c: boolean; v: number[][]; o: number[][] } }
    }
    expect(arcPath).toBeDefined()
    expect(arcPath.ks.k.c).toBe(true)
    expect(arcPath.ks.k.o.some((t) => Math.hypot(t[0], t[1]) > 1)).toBe(true)

    // 4. FullDonut (360deg, innerRadius 0.5) -> 2 closed `ty: 'sh'` contours + evenodd fill rule `r: 2`
    const fullDonutItems = layerItems('FullDonut')
    expect(fullDonutItems.some((it) => it.ty === 'el')).toBe(false)
    const fullDonutPaths = fullDonutItems.filter((it) => it.ty === 'sh')
    expect(fullDonutPaths).toHaveLength(2)
    const fullDonutFill = fullDonutItems.find((it) => it.ty === 'fl') as { r: number }
    expect(fullDonutFill.r).toBe(2)

    // 5. AsymCorners ([24, 0, 24, 0] + 2 fills + 2 strokes) -> `ty: 'sh'` + BOTH fills & BOTH strokes top-to-bottom
    const asymItems = layerItems('AsymCorners')
    expect(asymItems.some((it) => it.ty === 'rc')).toBe(false)
    const asymPath = asymItems.find((it) => it.ty === 'sh') as {
      ks: { k: { c: boolean; v: number[][]; i: number[][]; o: number[][] } }
    }
    expect(asymPath).toBeDefined()
    expect(asymPath.ks.k.c).toBe(true)
    // Sharp TR corner (50, -50) and sharp BL corner (-50, 50) must be exact vertices!
    expect(asymPath.ks.k.v.some(([vx, vy]) => Math.abs(vx - 50) < 0.01 && Math.abs(vy + 50) < 0.01)).toBe(true)
    expect(asymPath.ks.k.v.some(([vx, vy]) => Math.abs(vx + 50) < 0.01 && Math.abs(vy - 50) < 0.01)).toBe(true)
    // Rounded TL/BR corners must have non-zero cubic tangents.
    expect(asymPath.ks.k.o.some((t) => Math.hypot(t[0], t[1]) > 5)).toBe(true)
    const asymFills = asymItems.filter((it) => it.ty === 'fl') as Array<{ c: { k: number[] }; o: { k: number } }>
    expect(asymFills).toHaveLength(2)
    // Top fill (#1d4ed8 @ 50%) emitted first, bottom fill (#ef4444 @ 100%) emitted second.
    expect(asymFills[0].o.k).toBeCloseTo(50, 1)
    expect(asymFills[1].o.k).toBeCloseTo(100, 1)
    expect(asymFills[0].c.k[2]).toBeGreaterThan(0.8) // blue
    expect(asymFills[1].c.k[0]).toBeGreaterThan(0.9) // red
    const asymStrokes = asymItems.filter((it) => it.ty === 'st') as Array<{ w: { k: number } }>
    expect(asymStrokes).toHaveLength(2)
    expect(asymStrokes[0].w.k).toBe(6)
    expect(asymStrokes[1].w.k).toBe(2)

    // 6. Plain uniform rect & plain ellipse keep native `ty: 'rc'` and `ty: 'el'`
    expect(layerItems('UniformRect').some((it) => it.ty === 'rc')).toBe(true)
    expect(layerItems('PlainEllipse').some((it) => it.ty === 'el')).toBe(true)

    // --- SVG SMIL verification ---
    const smilExport = exportAnimationSvgSmil(doc, clip)
    const groupMarkup = (id: string) => {
      const m = smilExport.svg.match(new RegExp(`<g id="${id}"[\\s\\S]*?</g>`))
      expect(m).not.toBeNull()
      return m?.[0] ?? ''
    }

    // DonutArc -> `<path d="M ... C ... Z" />` (NOT `<ellipse>`)
    const smilArc = groupMarkup('donutarc')
    expect(smilArc).not.toContain('<ellipse')
    expect(smilArc).toContain('<path d="M ')
    expect(smilArc).toContain(' C ')

    // FullDonut -> `<path ... fill-rule="evenodd" />` with 2 `M ` subpaths
    const smilFullDonut = groupMarkup('fulldonut')
    expect(smilFullDonut).not.toContain('<ellipse')
    expect(smilFullDonut).toContain('fill-rule="evenodd"')
    expect(smilFullDonut.match(/\bM /g)?.length).toBe(2)

    // AsymCorners -> `<path d="..." />` (NOT `<rect ... rx="24">`) AND explicit multi-fill / multi-stroke warnings!
    const smilAsym = groupMarkup('asymcorners')
    expect(smilAsym).not.toContain('<rect')
    expect(smilAsym).toContain('<path d="M 0 24 C ')
    expect(smilAsym).toContain('L 100 0')
    expect(smilAsym).toContain('L 0 100')
    expect(smilExport.warnings.some((w) => /Multiple visible fills.*AsymCorners/i.test(w))).toBe(true)
    expect(smilExport.warnings.some((w) => /Multiple visible strokes.*AsymCorners/i.test(w))).toBe(true)

    // Plain uniform rect & plain ellipse keep `<rect rx="12">` and `<ellipse>`
    expect(groupMarkup('uniformrect')).toContain('<rect x="0" y="0" width="80" height="80" rx="12"')
    expect(groupMarkup('plainellipse')).toContain('<ellipse cx="40" cy="40" rx="40" ry="40"')
  })

  test('Lottie & SMIL handle pie wedges, rounded stars, angular-fill warnings, and multi-fill text warnings', () => {
    const doc = blank('7230 extra shapes & warnings')
    doc.schemaVersion = 7

    const pie = node('ellipse', 0, 0, 100, 100)
    pie.name = 'PieWedge'
    pie.arc = { startAngle: 0, sweepAngle: 1.5 * Math.PI, innerRadius: 0 }
    pie.fills = [paint('#06b6d4')]

    const roundedStar = node('star', 120, 0, 100, 100)
    roundedStar.name = 'RoundedStar'
    roundedStar.points = 5
    roundedStar.innerRadius = 0.4
    roundedStar.cornerRadius = 8
    roundedStar.fills = [
      {
        ...paint('#f59e0b', 'angular'),
        stops: [{ offset: 0, color: '#f59e0b' }, { offset: 1, color: '#ef4444' }],
      },
    ]

    const label = node('text', 240, 0, 120, 40)
    label.name = 'MultiFillText'
    label.text = 'Hello'
    label.fills = [paint('#111827'), paint('#3b82f6')]

    doc.nodes[pie.id] = pie
    doc.nodes[roundedStar.id] = roundedStar
    doc.nodes[label.id] = label
    doc.pages[0].children = [pie.id, roundedStar.id, label.id]
    expectValidDoc(doc)

    const clip = createClip(doc, doc.pages[0].id, [pie.id, roundedStar.id, label.id], false)

    const lottieRes = exportAnimationLottieJson(doc, clip, { fps: 60 })
    const pieLayer = lottieRes.lottie.layers.find((l) => l.nm === 'PieWedge')
    expect(pieLayer?.ty).toBe(4)
    if (pieLayer?.ty === 4) {
      const pieSh = (pieLayer.shapes[0] as { it: Array<Record<string, unknown>> }).it.find((i) => i.ty === 'sh') as {
        ks: { k: { v: number[][] } }
      }
      // Pie wedge closes through ellipse center (0, 0) in centered Lottie coordinates.
      expect(pieSh.ks.k.v.some(([x, y]) => Math.abs(x) < 0.01 && Math.abs(y) < 0.01)).toBe(true)
    }
    const rStarLayer = lottieRes.lottie.layers.find((l) => l.nm === 'RoundedStar')
    expect(rStarLayer?.ty).toBe(4)
    if (rStarLayer?.ty === 4) {
      const rStarSh = (rStarLayer.shapes[0] as { it: Array<Record<string, unknown>> }).it.find((i) => i.ty === 'sh') as {
        ks: { k: { o: number[][] } }
      }
      expect(rStarSh.ks.k.o.some((t) => Math.hypot(t[0], t[1]) > 0.5)).toBe(true)
    }
    expect(lottieRes.warnings.some((w) => /Non-solid fill \(angular\).*RoundedStar/i.test(w))).toBe(true)
    expect(lottieRes.warnings.some((w) => /Multiple visible fills.*MultiFillText/i.test(w))).toBe(true)

    const smilRes = exportAnimationSvgSmil(doc, clip)
    expect(smilRes.svg).toContain('L 50 50')
    expect(smilRes.svg).toContain('<g id="roundedstar"')
    const roundedStarGroup = smilRes.svg.match(/<g id="roundedstar"[\s\S]*?<\/g>/)?.[0] ?? ''
    expect(roundedStarGroup).toContain('<path d="')
    expect(roundedStarGroup).toContain(' C ')
    expect(smilRes.warnings.some((w) => /Non-solid fill \(angular\).*RoundedStar/i.test(w))).toBe(true)
  })
})
