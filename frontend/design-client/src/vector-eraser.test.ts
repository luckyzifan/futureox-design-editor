import { expect, test } from 'vitest'
import { blank, node, paint, uid, validateDocument, defaultLayout, defaultSizing } from './model'
import { pointInContours } from './geometry'
import { applyEraserEdits, createEraserPlanCache, downsampleEraserPoints, eraseStrokeNetwork, planVectorEraser } from './vector-eraser'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { defaultBrush, freehandNode } from './freehand'
import type { Network } from './model'

test('a brush across an open stroke removes only the covered span and keeps both ends', () => {
  const network: Network = {
    fillRule: 'evenodd',
    curveModes: { a: 'asymmetric', b: 'independent' },
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  const cut = eraseStrokeNetwork(network, [{ c: { x: 50, y: 0 }, r: 10 }])
  expect(cut).not.toBe('unchanged')
  expect(cut).not.toBeNull()
  if (cut === 'unchanged' || !cut) return
  expect(cut.edges).toHaveLength(2)
  expect(cut.vertices.map(v => cut.curveModes?.[v.id]).filter(Boolean).sort()).toEqual(['asymmetric','independent'])
  const points = cut.vertices.map(vertex => ({ x: vertex.x, y: vertex.y }))
  expect(points).toContainEqual({ x: 0, y: 0 })
  expect(points).toContainEqual({ x: 100, y: 0 })
  const xs = points.map(point => point.x).sort((a, b) => a - b)
  expect(xs[1]).toBeGreaterThan(39)
  expect(xs[1]).toBeLessThan(42)
  expect(xs[2]).toBeGreaterThan(58)
  expect(xs[2]).toBeLessThan(61)
})

test('covering a whole stroke deletes it, and a miss leaves the network untouched', () => {
  const network: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 8, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  expect(eraseStrokeNetwork(network, [{ c: { x: 4, y: 0 }, r: 12 }])).toBeNull()
  expect(eraseStrokeNetwork(network, [{ c: { x: 80, y: 80 }, r: 4 }])).toBe('unchanged')
})

test('a filled rectangle loses a hole under the brush and stays one layer', () => {
  const doc = blank('eraser')
  const shape = node('rectangle', 0, 0, 160, 120)
  shape.fills = [paint('#ff0000')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 40, y: 40 }], 12)
  expect(plan.rejected).toBe(0)
  expect(plan.edits).toHaveLength(1)
  expect(plan.edits[0].kind).toBe('update')
  if (plan.edits[0].kind !== 'update') return
  const network = plan.edits[0].node.network!
  expect(plan.edits[0].node.kind).toBe('vector')
  expect(plan.edits[0].node.fills[0].color).toBe('#ff0000')
  expect(network.vertices.length).toBeGreaterThan(4)
  const contours = walks(network)
  expect(contours.length).toBeGreaterThan(1)
  expect(pointInContours({ x: 40, y: 40 }, contours, 'evenodd')).toBe(false)
  expect(pointInContours({ x: 10, y: 10 }, contours, 'evenodd')).toBe(true)
  applyEraserEdits(doc, plan.edits)
  expect(doc.nodes[shape.id].kind).toBe('vector')
})

test('locked geometry is rejected and a stroked line is cut in document space', () => {
  const doc = blank('eraser')
  const line = node('line', 10, 10, 100, 100)
  line.fills = []
  const locked = node('line', 200, 10, 40, 0)
  locked.fills = []
  locked.locked = true
  doc.nodes[line.id] = line
  doc.nodes[locked.id] = locked
  doc.pages[0].children = [line.id, locked.id]
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 40, y: 40 }, { x: 220, y: 10 }], 12)
  expect(plan.rejected).toBe(1)
  expect(plan.edits.map(edit => edit.id)).toEqual([line.id])
  expect(plan.edits[0].kind).toBe('update')
})

test('#3073 a Figma Draw vector brush stroke splits under the eraser and stays valid', () => {
  const samples = [
    { x: 40, y: 100, pressure: 0.5 },
    { x: 120, y: 100, pressure: 0.5 },
    { x: 200, y: 100, pressure: 0.5 },
  ]
  const doc = blank('draw eraser')
  doc.schemaVersion = 15
  const stroke = freehandNode(uid(), samples, { ...defaultBrush(), style: 'heist', width: 16, color: '#2b59c3' }, 1, 'brush', 'figma')
  doc.nodes[stroke.id] = stroke
  doc.pages[0].children = [stroke.id]
  expect(stroke.fills.length).toBe(1)

  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 120, y: 100 }], 12)
  expect(plan.rejected).toBe(0)
  expect(plan.edits).toHaveLength(1)
  expect(plan.edits[0]).toMatchObject({ id: stroke.id, kind: 'update' })
  const edited = plan.edits[0].kind === 'update' ? plan.edits[0].node : undefined
  expect(edited).toBeDefined()
  // The brush body is painted by vectorBrush; erasing cuts its guide path
  // instead of subtracting the open guide from the brush fill.
  expect(edited!.vectorBrush?.mode).toBe('stretch')
  expect(edited!.strokes[0].visible).toBe(false)
  expect(edited!.network!.edges.length).toBeGreaterThan(1)
  const xs = edited!.network!.vertices.map(vertex => vertex.x).sort((a, b) => a - b)
  expect(xs[0]).toBe(0)
  expect(xs.at(-1)).toBe(160)
  expect(xs.some(x => x >= 55 && x <= 70)).toBe(true)
  expect(xs.some(x => x >= 90 && x <= 110)).toBe(true)

  const before = structuredClone(doc)
  const editor = new Editor(before)
  const result = editor.change('橡皮擦除', draft => applyEraserEdits(draft, plan.edits), [stroke.id])
  expect(result.status).toBe('committed')
  const committed = editor.state.doc.nodes[stroke.id]
  expect(committed.network!.edges.length).toBeGreaterThan(1)
  expect(committed.vectorBrush?.mode).toBe('stretch')
  expect(() => validate_document_json(JSON.stringify(editor.state.doc))).not.toThrow()
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  editor.dispose()
})

test('#3073 covering a whole Figma Draw brush stroke deletes it in one edit', () => {
  const samples = [
    { x: 40, y: 160, pressure: 0.5 },
    { x: 120, y: 160, pressure: 0.5 },
    { x: 200, y: 160, pressure: 0.5 },
  ]
  const doc = blank('draw eraser whole')
  doc.schemaVersion = 15
  const stroke = freehandNode(uid(), samples, { ...defaultBrush(), style: 'bubblegum', width: 16, color: '#2b59c3' }, 1, 'brush', 'figma')
  doc.nodes[stroke.id] = stroke
  doc.pages[0].children = [stroke.id]
  const plan = planVectorEraser(doc, doc.pages[0].id, samples.map(({ x, y }) => ({ x, y })), 24)
  expect(plan.rejected).toBe(0)
  expect(plan.edits).toEqual([{ id: stroke.id, kind: 'delete' }])
  applyEraserEdits(doc, plan.edits)
  expect(doc.nodes[stroke.id]).toBeUndefined()
  expect(doc.pages[0].children).toEqual([])
})

function walks(network: Network) {
  const vertices = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
  const used = new Set<string>()
  const contours: { x: number; y: number }[][] = []
  for (const start of network.edges) {
    if (used.has(start.id)) continue
    const points = []
    let edge = start
    let guard = 0
    while (edge && !used.has(edge.id) && guard++ < network.edges.length + 1) {
      used.add(edge.id)
      const from = vertices.get(edge.from)
      if (from) points.push({ x: from.x, y: from.y })
      edge = network.edges.find(item => item.from === edge.to && !used.has(item.id))!
    }
    if (points.length >= 3) contours.push(points)
  }
  return contours
}

/** Edits must match a from-scratch plan on every frame of a growing gesture. */
test('cached eraser plans match a full recompute as samples accumulate', () => {
  const doc = blank('eraser cache')
  const rect = node('rectangle', 0, 0, 160, 120)
  rect.fills = [paint('#ff0000')]
  const ellipse = node('ellipse', 120, 70, 120, 80)
  ellipse.fills = [paint('#00ff00')]
  const star = node('star', 240, 10, 90, 90)
  const line = node('line', 0, 96, 260, 0)
  line.fills = []
  const far = node('line', 900, 900, 120, 0)
  far.fills = []
  const locked = node('rectangle', 40, 30, 40, 40)
  locked.locked = true
  for (const shape of [rect, ellipse, star, line, far, locked]) doc.nodes[shape.id] = shape
  doc.pages[0].children = [rect.id, ellipse.id, star.id, line.id, far.id, locked.id]

  const path = Array.from({ length: 40 }, (_, index) => ({ x: 10 + index * 6, y: 20 + (index % 7) * 14 }))
  const radius = 9
  const cache = createEraserPlanCache(doc, doc.pages[0].id, radius)
  const touched = new Set<string>()
  let sawRejection = false
  for (let count = 1; count <= path.length; count++) {
    const samples = path.slice(0, count)
    const full = planVectorEraser(doc, doc.pages[0].id, samples, radius)
    const cached = planVectorEraser(doc, doc.pages[0].id, samples, radius, cache)
    expect(cached.rejected).toBe(full.rejected)
    expect(cached.edits.map(shape)).toEqual(full.edits.map(shape))
    for (const edit of full.edits) touched.add(edit.id)
    sawRejection ||= full.rejected > 0
  }
  // The gesture must really cross both shapes and the locked layer, and keep
  // all spaced samples without collapsing down to 24.
  expect([...touched]).toContain(rect.id)
  expect([...touched]).toContain(ellipse.id)
  expect([...touched]).toContain(line.id)
  expect(sawRejection).toBe(true)
  expect(cache.prev.length).toBe(40)
})

test('a single long 620px or 660px swipe erases an entire 600px/640px stroke without gaps (#2292)', () => {
  const doc = blank('long-swipe-eraser')
  const stroke600 = node('vector', 40, 200, 600, 1)
  stroke600.fills = []
  stroke600.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 600, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  const stroke640 = node('vector', 40, 300, 640, 1)
  stroke640.fills = []
  stroke640.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'c', x: 0, y: 0 }, { id: 'd', x: 640, y: 0 }],
    edges: [{ id: 'cd', from: 'c', to: 'd' }],
  }
  doc.nodes[stroke600.id] = stroke600
  doc.nodes[stroke640.id] = stroke640
  doc.pages[0].children = [stroke600.id, stroke640.id]

  // Dense 620px swipe (~1px apart) must not decimate to 24 points and leave 11 fragments.
  const dense620 = Array.from({ length: 621 }, (_, i) => ({ x: 30 + i, y: 200 }))
  const sampled = downsampleEraserPoints(dense620, 12)
  expect(sampled.length).toBeGreaterThan(100)
  const plan600 = planVectorEraser(doc, doc.pages[0].id, dense620, 12)
  expect(plan600.edits).toEqual([{ id: stroke600.id, kind: 'delete' }])

  // Sparse fast-drag 660px swipe (only 12 mousemove samples, 60px apart) also erases smoothly with zero gaps.
  const sparse660 = Array.from({ length: 12 }, (_, i) => ({ x: 30 + i * 60, y: 300 }))
  const plan640 = planVectorEraser(doc, doc.pages[0].id, sparse660, 12)
  expect(plan640.edits).toEqual([{ id: stroke640.id, kind: 'delete' }])
})

test('high-zoom small-radius and long filled-shape swipes stay continuous without gaps (#2292)', () => {
  // High zoom (radius = 0.25 world px): spacing scales with radius instead of clamping at 0.5px.
  const tinySwipe = Array.from({ length: 81 }, (_, i) => ({ x: i * 0.1, y: 0 }))
  const tinySamples = downsampleEraserPoints(tinySwipe, 0.25)
  expect(tinySamples.length).toBeGreaterThan(40)

  // Long 620px swipe across a filled 600x100 rectangle cleanly carves one continuous slot.
  const doc = blank('filled-long-swipe')
  const rect = node('rectangle', 40, 150, 600, 100)
  rect.fills = [paint('#3b82f6')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const swipe = Array.from({ length: 125 }, (_, i) => ({ x: 30 + i * 5, y: 200 }))
  const plan = planVectorEraser(doc, doc.pages[0].id, swipe, 12)
  expect(plan.edits).toHaveLength(1)
  expect(plan.edits[0].kind).toBe('update')
  if (plan.edits[0].kind !== 'update') return
  const contours = walks(plan.edits[0].node.network!)
  // Splitting horizontally leaves top and bottom strips in local node space (0..600 x 0..100),
  // with no leftover islands along the cut line y = 50.
  expect(contours.length).toBe(2)
  for (let x = 10; x <= 590; x += 25) {
    expect(pointInContours({ x, y: 50 }, contours, 'evenodd')).toBe(false)
  }
  expect(pointInContours({ x: 300, y: 15 }, contours, 'evenodd')).toBe(true)
  expect(pointInContours({ x: 300, y: 85 }, contours, 'evenodd')).toBe(true)
})

function shape(edit: { id: string; kind: 'delete' } | { id: string; kind: 'update'; node: { network?: Network; kind: string; name: string } }) {
  if (edit.kind === 'delete') return { id: edit.id, kind: 'delete' }
  const network = edit.node.network
  const vertices = network?.vertices.map(vertex => `${Number(vertex.x.toFixed(6))},${Number(vertex.y.toFixed(6))}`) ?? []
  const points = new Map(network?.vertices.map(vertex => [vertex.id, `${Number(vertex.x.toFixed(6))},${Number(vertex.y.toFixed(6))}`]) ?? [])
  return {
    id: edit.id,
    kind: 'update',
    node: { kind: edit.node.kind, name: edit.node.name },
    vertices,
    edges: network?.edges.map(edge => `${points.get(edge.from)}->${points.get(edge.to)}`) ?? [],
  }
}

test('#2618 the eraser skips hidden subtrees, instance internals and boolean operands', () => {
  const doc = blank('eraser hidden')
  const group = node('group', 0, 0, 100, 100)
  const hidden = node('rectangle', 0, 0, 80, 80)
  group.visible = false
  group.children = [hidden.id]
  hidden.fills = [paint('#ff0000')]
  const instance = node('frame', 200, 0, 100, 100)
  instance.instance = { componentId: 'component', overrides: {}, propertyValues: {} }
  const instanceChild = node('rectangle', 210, 10, 60, 60)
  instance.children = [instanceChild.id]
  instanceChild.fills = [paint('#00ff00')]
  const boolean = node('vector', 400, 0, 100, 100)
  boolean.booleanOperation = 'subtract'
  const operand = node('rectangle', 410, 10, 60, 60)
  boolean.children = [operand.id]
  operand.fills = [paint('#0000ff')]
  for (const item of [group, hidden, instance, instanceChild, boolean, operand]) doc.nodes[item.id] = item
  doc.pages[0].children = [group.id, instance.id, boolean.id]
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 40, y: 40 }], 20)
  expect(plan.edits).toEqual([])
  expect(plan.rejected).toBe(0)
})

test('#2618 eraser bounds include cubic controls so a bulge outside the anchors is reachable', () => {
  const doc = blank('eraser curve bounds')
  const curve = node('vector', 0, 0, 100, 1)
  curve.fills = []
  curve.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b', c1: { x: 0, y: 100 }, c2: { x: 100, y: 100 } }],
  }
  doc.nodes[curve.id] = curve
  doc.pages[0].children = [curve.id]
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 50, y: 75 }], 8)
  expect(plan.edits).toHaveLength(1)
  expect(plan.edits[0].kind).toBe('update')
})

test('#2702 a broken paint-bucket face is dropped instead of painting an open cycle', () => {
  const network: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }, { id: 'c', x: 100, y: 100 }, { id: 'd', x: 0, y: 100 }],
    edges: [
      { id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' },
      { id: 'cd', from: 'c', to: 'd' }, { id: 'da', from: 'd', to: 'a' },
    ],
    filledFaces: [['ab', 'bc', 'cd', 'da']],
  }
  const cut = eraseStrokeNetwork(network, [{ c: { x: 50, y: 0 }, r: 10 }])
  expect(cut).not.toBe('unchanged')
  expect(cut).not.toBeNull()
  if (cut === 'unchanged' || !cut) return
  // The cut opens the boundary: drop the broken face while keeping explicit
  // `filledFaces: []` so any other closed or re-closed loops stay hollow (#7239).
  expect(cut.filledFaces).toEqual([])
  expect(cut.edges.length).toBeGreaterThan(3)
})

function strokeDoc(strokeWidth = 40) {
  const doc = blank('eraser ink')
  doc.schemaVersion = 38
  const line = node('vector', 0, 0, 100, strokeWidth)
  line.fills = []
  line.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: strokeWidth / 2 }, { id: 'b', x: 100, y: strokeWidth / 2 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }],
  }
  line.strokes = [{ id: 'stroke', width: strokeWidth, align: 'center', cap: 'round', join: 'round', dash: '', paint: paint('#000000'), visible: true }]
  doc.nodes[line.id] = line
  doc.pages[0].children = [line.id]
  return { doc, line }
}

test('#2702 the eraser hit area includes the stroke width, not only the centerline', () => {
  const { doc, line } = strokeDoc(40)
  // 24px from the centerline: outside a 12px centerline brush, inside the
  // visible 20px-half-width ink band plus the brush.
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 50, y: 44 }], 12)
  expect(plan.edits).toHaveLength(1)
  expect(plan.edits[0].id).toBe(line.id)
})

test('#2702 splitting a stroke remaps width-profile and tilt samples onto the kept pieces', () => {
  const { doc, line } = strokeDoc(10)
  line.strokes[0].widthProfile = [
    { position: 0, left: 1, right: 1 },
    { position: 0.5, left: 4, right: 2 },
    { position: 1, left: 1, right: 1 },
  ]
  line.vectorBrush = {
    source: { fillRule: 'evenodd', vertices: [{ id: 's1', x: 0, y: 0 }, { id: 's2', x: 10, y: 0 }], edges: [{ id: 'se', from: 's1', to: 's2' }] },
    mode: 'stretch',
    width: 10,
    spacing: 4,
    seed: 1,
    rotation: 0,
    rotationVariance: 0,
    scaleVariance: 0,
    scatter: 0,
    followTangent: true,
    tiltSamples: [
      { position: 0, tiltX: 0, tiltY: 0 },
      { position: 0.5, tiltX: 20, tiltY: -10 },
      { position: 1, tiltX: 0, tiltY: 0 },
    ],
  }
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 50, y: 5 }], 10)
  expect(plan.edits).toHaveLength(1)
  const edited = plan.edits[0].kind === 'update' ? plan.edits[0].node : undefined
  expect(edited).toBeDefined()
  const profile = edited!.strokes[0].widthProfile!
  expect(profile.length).toBeGreaterThan(3)
  expect(profile[0].position).toBe(0)
  expect(profile.at(-1)!.position).toBe(1)
  for (let i = 1; i < profile.length; i++) expect(profile[i].position).toBeGreaterThan(profile[i - 1].position)
  // The erased 0.5 sample no longer survives as an isolated midpoint.
  const tilts = edited!.vectorBrush!.tiltSamples!
  expect(tilts.length).toBeGreaterThan(2)
  expect(tilts[0].position).toBe(0)
  expect(tilts.at(-1)!.position).toBe(1)
  for (let i = 1; i < tilts.length; i++) expect(tilts[i].position).toBeGreaterThan(tilts[i - 1].position)
})

test('#2702 a nonuniformly scaled stroke uses the exact world-space brush footprint', () => {
  const { doc, line } = strokeDoc(40)
  line.transform = [10, 0, 0, 1, 0, 0]
  // In world space the ink is 400px wide; 10px from the centerline is inside
  // it. The old averaged local radius treated this as a 2.4px footprint.
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 500, y: 30 }], 12)
  expect(plan.edits).toHaveLength(1)
  expect(plan.edits[0].id).toBe(line.id)
})

test('#2702 erasing a notch in a filled ellipse keeps the untouched cubic arcs', () => {
  const doc = blank('eraser curves')
  doc.schemaVersion = 38
  const ellipse = node('ellipse', 0, 0, 200, 120)
  ellipse.fills = [paint('#22aa66')]
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [ellipse.id]
  const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 200, y: 60 }], 16)
  expect(plan.edits).toHaveLength(1)
  const edited = plan.edits[0].kind === 'update' ? plan.edits[0].node : undefined
  expect(edited).toBeDefined()
  const cubics = edited!.network!.edges.filter(edge => edge.c1 || edge.c2)
  expect(cubics.length).toBeGreaterThan(0)
  // The opposite arc was not touched by the brush and keeps its curvature.
  const opposite = edited!.network!.vertices.filter(vertex => vertex.x < 90)
  expect(opposite.length).toBeGreaterThan(0)
})

test.each([false,true])('#7616 a collapsed transform is rejected without aborting adjacent cuts, cached=%s', cached => {
  const doc=blank(), page=doc.pages[0]
  const collapsed=node('rectangle',0,0,120,100), editable=node('rectangle',0,0,120,100)
  collapsed.transform=[0,0,0,1,50,0]
  for (const n of [collapsed,editable]) {
    n.fills=[paint('#ff0000')]
    doc.nodes[n.id]=n
    page.children.push(n.id)
  }
  const plan=planVectorEraser(doc,page.id,[{x:50,y:50}],12,cached ? createEraserPlanCache(doc,page.id,12) : undefined)
  expect(plan.rejected).toBe(1)
  expect(plan.edits.map(edit=>edit.id)).toEqual([editable.id])
})

test('#7616 cutting shared paint preserves the fill reference and surviving curve modes',async()=>{
  const {emptySystem}=await import('./design-system')
  const doc=blank(), page=doc.pages[0]
  doc.schemaVersion=38
  doc.designSystem=emptySystem()
  doc.designSystem.styles.red={kind:'paint',name:'Red',value:[paint('#ff0000')]}
  const target=node('vector',0,0,120,100)
  target.fills=[]
  target.styleRefs={fills:'red'}
  target.network={
    vertices:[{id:'a',x:0,y:0},{id:'b',x:120,y:0},{id:'c',x:120,y:100},{id:'d',x:0,y:100}],
    edges:['ab','bc','cd','da'].map(id=>({id,from:id[0],to:id[1]})),
    fillRule:'nonzero',curveModes:{a:'independent',b:'straight'},
  }
  doc.nodes[target.id]=target
  page.children.push(target.id)
  const plan=planVectorEraser(doc,page.id,[{x:50,y:50}],10)
  expect(plan.edits).toHaveLength(1)
  applyEraserEdits(doc,plan.edits)
  const result=doc.nodes[target.id], network=result.network!
  expect(result.styleRefs?.fills).toBe('red')
  expect(network.vertices.length).toBeGreaterThan(4)
  expect(Object.values(network.curveModes ?? {}).sort()).toEqual(['independent','straight'])
  expect(pointInContours({x:50,y:50},walks(network),'evenodd')).toBe(false)
  validateDocument(doc)
  expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
})

test('#7616 trimming a stretched grid child omits cleared optional sizing keys',()=>{
  const doc=blank(), page=doc.pages[0]
  doc.schemaVersion=38
  const frame=node('frame',0,0,200,200), target=node('rectangle',0,0,100,100)
  frame.layout={...defaultLayout(),mode:'grid',columns:1}
  target.sizing={...defaultSizing(),alignSelf:'stretch',justifySelf:'stretch'}
  target.fills=[paint('#ff0000')]
  frame.children=[target.id]
  doc.nodes={[frame.id]:frame,[target.id]:target}
  page.children=[frame.id]
  const plan=planVectorEraser(doc,page.id,[{x:96,y:-12},{x:96,y:112}],15)
  expect(plan.edits).toHaveLength(1)
  applyEraserEdits(doc,plan.edits)
  const sizing=doc.nodes[target.id].sizing!
  expect(Object.hasOwn(sizing,'alignSelf')).toBe(false)
  expect(Object.hasOwn(sizing,'justifySelf')).toBe(false)
  validateDocument(doc)
  expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
})
